/*
 * This file must be imported dynamically via import().
 * This is needed to reduce the app size when Ledger is not used.
 *
 * Ledger wallets of TRON are the addresses of Ledger Live's accounts, `m/44'/195'/<index>'/0/0`.
 *
 * The protocol of the app: https://github.com/LedgerHQ/app-tron/blob/develop/doc/APDU.md
 */

import type { ApiDerivation, ApiTronWallet } from '../../types';
import { ApiHardwareError } from '../../types';

import { handleLedgerAppError, isLedgerAppOpen, ledgerTransport, serializeLedgerPath } from '../../common/ledger';

const CLA = 0xe0;
const INS_GET_ADDRESS = 0x02;
const INS_SIGN = 0x04;
const INS_GET_APP_CONFIGURATION = 0x06;
const P1_SILENT = 0x00;
const P1_DISPLAY = 0x01;
const P1_SINGLE_CHUNK = 0x10;
const P1_FIRST_CHUNK = 0x00;
const P1_MIDDLE_CHUNK = 0x80;
const P1_LAST_CHUNK = 0x90;
/** The longest chunk of a transaction, including the path in the first chunk */
const CHUNK_LENGTH = 250;

const PATH_TEMPLATE = `m/44'/195'/{index}'/0/0`;
const APP_NAMES = ['Tron'];

export async function getLedgerTronWallets(indices: number[]): Promise<ApiTronWallet[] | { error: ApiHardwareError }> {
  try {
    const wallets: ApiTronWallet[] = [];

    // The device answers one command at a time, so the commands go one by one
    for (const index of indices) {
      const derivation = { path: PATH_TEMPLATE, index };
      const { address, publicKey } = await getDeviceKey(getPath(derivation));
      wallets.push({ address, publicKey, index, derivation });
    }

    return wallets;
  } catch (err) {
    return handleLedgerAppError(err);
  }
}

export async function verifyLedgerTronAddress(wallet: ApiTronWallet): Promise<string | { error: ApiHardwareError }> {
  try {
    const path = getWalletPath(wallet);

    if ((await getDeviceKey(path)).address !== wallet.address) {
      return { error: ApiHardwareError.WrongDevice };
    }

    return (await getDeviceKey(path, true)).address;
  } catch (err) {
    return handleLedgerAppError(err);
  }
}

export function isLedgerTronAppOpen() {
  return isLedgerAppOpen(APP_NAMES, () => ledgerTransport.send(CLA, INS_GET_APP_CONFIGURATION, 0x00, 0x00));
}

/** Shows the transaction on the device and returns the device's signature of it, in hex */
export async function signTronTransactionWithLedger(
  wallet: ApiTronWallet,
  rawDataHex: string,
): Promise<string | { error: ApiHardwareError }> {
  try {
    const path = getWalletPath(wallet);

    if ((await getDeviceKey(path)).address !== wallet.address) {
      return { error: ApiHardwareError.WrongDevice };
    }

    const chunks = splitTransaction(path, Buffer.from(rawDataHex, 'hex'));
    let response = Buffer.alloc(0);

    for (const [i, chunk] of chunks.entries()) {
      const p1 = chunks.length === 1
        ? P1_SINGLE_CHUNK
        : i === 0 ? P1_FIRST_CHUNK : i === chunks.length - 1 ? P1_LAST_CHUNK : P1_MIDDLE_CHUNK;

      response = await ledgerTransport.send(CLA, INS_SIGN, p1, 0x00, chunk);
    }

    return response.subarray(0, 65).toString('hex');
  } catch (err) {
    return handleLedgerAppError(err);
  }
}

function getPath({ path, index }: ApiDerivation) {
  return path.replace('{index}', String(index));
}

function getWalletPath(wallet: ApiTronWallet) {
  return getPath(wallet.derivation ?? { path: PATH_TEMPLATE, index: wallet.index });
}

async function getDeviceKey(path: string, shouldDisplay = false) {
  const response = await ledgerTransport.send(
    CLA,
    INS_GET_ADDRESS,
    shouldDisplay ? P1_DISPLAY : P1_SILENT,
    0x00,
    serializeLedgerPath(path),
  );
  const publicKeyLength = response[0];
  const addressLength = response[1 + publicKeyLength];
  const addressStart = 2 + publicKeyLength;

  return {
    publicKey: response.subarray(1, 1 + publicKeyLength).toString('hex'),
    address: response.subarray(addressStart, addressStart + addressLength).toString('ascii'),
  };
}

/** The first chunk starts with the path; then the transaction follows */
function splitTransaction(path: string, txBytes: Buffer) {
  const chunks: Buffer[] = [];
  let prefix = serializeLedgerPath(path);

  for (let offset = 0; offset < txBytes.length;) {
    const length = Math.min(CHUNK_LENGTH - prefix.length, txBytes.length - offset);
    chunks.push(Buffer.concat([prefix, txBytes.subarray(offset, offset + length)]));
    offset += length;
    prefix = Buffer.alloc(0);
  }

  return chunks;
}
