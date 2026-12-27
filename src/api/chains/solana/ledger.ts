/*
 * This file must be imported dynamically via import().
 * This is needed to reduce the app size when Ledger is not used.
 *
 * Ledger wallets of Solana are the addresses of Ledger Live's accounts, `m/44'/501'/<index>'`.
 *
 * The protocol of the app: https://github.com/LedgerHQ/app-solana/blob/develop/doc/api.md
 */

import type { Address, SignatureBytes, TransactionPartialSigner } from '@solana/kit';

import type { ApiDerivation, ApiSolanaWallet } from '../../types';
import { ApiHardwareError } from '../../types';

import { handleLedgerAppError, isLedgerAppOpen, ledgerTransport, serializeLedgerPath } from '../../common/ledger';
import { buildWalletFromPublicKey } from './derivation';

const CLA = 0xe0;
const INS_GET_APP_CONFIGURATION = 0x04;
const INS_GET_PUBKEY = 0x05;
const INS_SIGN_MESSAGE = 0x06;
const P1_SILENT = 0x00;
const P1_CONFIRM = 0x01;
/** The APDU continues a payload that previous APDUs have started */
const P2_EXTEND = 0x01;
/** More APDUs of the payload follow */
const P2_MORE = 0x02;
const MAX_PAYLOAD_LENGTH = 255;

const PATH_TEMPLATE = `m/44'/501'/{index}'`;
const APP_NAMES = ['Solana'];
/** The app answers it to a transaction that it can't show while blind signing is off */
const SW_BLIND_SIGNING_DISABLED = 0x6808;

export async function getLedgerSolanaWallets(
  indices: number[],
): Promise<ApiSolanaWallet[] | { error: ApiHardwareError }> {
  try {
    const wallets: ApiSolanaWallet[] = [];

    // The device answers one command at a time, so the commands go one by one
    for (const index of indices) {
      const derivation = { path: PATH_TEMPLATE, index };
      const publicKey = await getDevicePublicKey(getPath(derivation));
      wallets.push({ ...buildWalletFromPublicKey(publicKey, derivation), index });
    }

    return wallets;
  } catch (err) {
    return handleLedgerAppError(err);
  }
}

export async function verifyLedgerSolanaAddress(
  wallet: ApiSolanaWallet,
): Promise<string | { error: ApiHardwareError }> {
  try {
    const path = getWalletPath(wallet);

    if (!await isDeviceWallet(path, wallet)) {
      return { error: ApiHardwareError.WrongDevice };
    }

    await getDevicePublicKey(path, true);
    return wallet.address;
  } catch (err) {
    return handleLedgerAppError(err);
  }
}

export function isLedgerSolanaAppOpen() {
  return isLedgerAppOpen(APP_NAMES, () => ledgerTransport.send(CLA, INS_GET_APP_CONFIGURATION, 0x00, 0x00));
}

/**
 * Lets `sign` sign transactions of the wallet with the device: each transaction that the signer gets is shown on the
 * device. Returns what `sign` returns.
 */
export async function signWithLedger<T>(
  wallet: ApiSolanaWallet,
  sign: (signer: TransactionPartialSigner) => Promise<T>,
): Promise<T | { error: ApiHardwareError }> {
  try {
    const path = getWalletPath(wallet);

    if (!await isDeviceWallet(path, wallet)) {
      return { error: ApiHardwareError.WrongDevice };
    }

    const address = wallet.address as Address;
    const signer: TransactionPartialSigner = {
      address,
      async signTransactions(transactions) {
        const signatures = [];

        for (const { messageBytes } of transactions) {
          signatures.push({ [address]: await signMessage(path, messageBytes) });
        }

        return signatures;
      },
    };

    return await sign(signer);
  } catch (err) {
    return handleLedgerAppError(err, [SW_BLIND_SIGNING_DISABLED]);
  }
}

/** Shows the transactions on the device, one after another, and returns the signatures of their messages */
export async function signLedgerSolanaTransactionMessages(
  wallet: ApiSolanaWallet,
  messages: ArrayLike<number>[],
): Promise<SignatureBytes[] | { error: ApiHardwareError }> {
  try {
    const path = getWalletPath(wallet);

    if (!await isDeviceWallet(path, wallet)) {
      return { error: ApiHardwareError.WrongDevice };
    }

    const signatures: SignatureBytes[] = [];

    for (const message of messages) {
      signatures.push(await signMessage(path, message));
    }

    return signatures;
  } catch (err) {
    return handleLedgerAppError(err, [SW_BLIND_SIGNING_DISABLED]);
  }
}

function getPath({ path, index }: ApiDerivation) {
  return path.replace('{index}', String(index));
}

function getWalletPath(wallet: ApiSolanaWallet) {
  return getPath(wallet.derivation ?? { path: PATH_TEMPLATE, index: wallet.index });
}

async function isDeviceWallet(path: string, wallet: ApiSolanaWallet) {
  const publicKey = await getDevicePublicKey(path);
  return buildWalletFromPublicKey(publicKey, { path, index: 0 }).address === wallet.address;
}

async function getDevicePublicKey(path: string, shouldConfirm = false) {
  const response = await send(INS_GET_PUBKEY, shouldConfirm ? P1_CONFIRM : P1_SILENT, serializeLedgerPath(path));
  return Uint8Array.from(response.subarray(0, 32));
}

async function signMessage(path: string, message: ArrayLike<number>) {
  const signerCount = Buffer.from([1]);
  const response = await send(
    INS_SIGN_MESSAGE,
    P1_CONFIRM,
    Buffer.concat([signerCount, serializeLedgerPath(path), Buffer.from(message)]),
  );
  return Uint8Array.from(response.subarray(0, 64)) as SignatureBytes;
}

/** Sends a payload longer than one APDU takes in several APDUs, and returns the response without the status word */
async function send(ins: number, p1: number, payload: Buffer) {
  let p2 = 0;
  let offset = 0;

  for (; payload.length - offset > MAX_PAYLOAD_LENGTH; offset += MAX_PAYLOAD_LENGTH) {
    await ledgerTransport.send(CLA, ins, p1, p2 | P2_MORE, payload.subarray(offset, offset + MAX_PAYLOAD_LENGTH));
    p2 |= P2_EXTEND;
  }

  const response = await ledgerTransport.send(CLA, ins, p1, p2, payload.subarray(offset));
  return response.subarray(0, response.length - 2);
}
