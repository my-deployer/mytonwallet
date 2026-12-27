/*
 * The Ledger apps of UTXO chains other than Bitcoin, which speak the protocol of the Bitcoin app before version 2.1.
 *
 * Their Ledger wallets are addresses of the device's first account of each address type that the app supports,
 * `m/<purpose>'/<coin type>'/0'/0/<index>`, like those of Bitcoin.
 */

import { HDKey } from '@scure/bip32';
import { p2pkh, RawTx, type Transaction } from '@scure/btc-signer';

import type { ApiDerivation, ApiNetwork, ApiUTXOWallet, UTXOChain } from '../../../types';
import type { UtxoAddressType } from '../constants';
import type { HashingMode, LegacyAppInput, LegacyAppTransaction } from './legacyApp';
import { ApiHardwareError } from '../../../types';

import { handleLedgerAppError, isLedgerAppOpen, serializeLedgerPath } from '../../../common/ledger';
import { bytesToHex } from '../../../common/utils';
import { UTXO_COIN_TYPES } from '../constants';
import { getUtxoAddress, resolveAddressType } from '../payment';
import {
  ADDRESS_FORMATS,
  getFirmwareVersion,
  getTrustedInput,
  getWalletPublicKey,
  HASHING_MODES,
  hashOutputFull,
  hashSign,
  startUntrustedHashTransactionInput,
} from './legacyApp';

type LegacyApp = {
  names: string[];
  /** The address types of the wallets that an index has, in their order */
  addressTypes: UtxoAddressType[];
  /** How every input is hashed. Without it, segwit inputs are hashed by BIP 143, and legacy inputs the legacy way. */
  hashingMode?: HashingMode;
  sigHashType: number;
  /** How the app shows a legacy address */
  legacyAddressFormat: number;
};

const SIGHASH_ALL = 0x01;
const SIGHASH_FORKID = 0x40;
const DEFAULT_SEQUENCE = 0xffffffff;
const ACCOUNT_INDEX = 0;
const RECEIVE_BRANCH = 0;
const PURPOSES: Record<UtxoAddressType, number> = {
  legacy: 44,
  'wrapped-segwit': 49,
  segwit: 84,
  taproot: 86,
};
/** The apps for testnets accept only the testnet coin type in standard paths */
const TESTNET_COIN_TYPE = 1;

const APPS: Partial<Record<UTXOChain, LegacyApp>> = {
  // The app has no taproot
  litecoin: {
    names: ['Litecoin', 'Litecoin Test'],
    addressTypes: ['segwit', 'wrapped-segwit', 'legacy'],
    sigHashType: SIGHASH_ALL,
    legacyAddressFormat: ADDRESS_FORMATS.legacy,
  },
  dogecoin: {
    names: ['Dogecoin', 'Dogecoin Test'],
    addressTypes: ['legacy'],
    sigHashType: SIGHASH_ALL,
    legacyAddressFormat: ADDRESS_FORMATS.legacy,
  },
  bitcoincash: {
    names: ['Bitcoin Cash', 'Bitcoin Cash Test'],
    addressTypes: ['legacy'],
    hashingMode: HASHING_MODES.bitcoinCash,
    sigHashType: SIGHASH_ALL | SIGHASH_FORKID,
    legacyAddressFormat: ADDRESS_FORMATS.cashaddr,
  },
};

/** Returns the wallets of every address type for each index, in the order of the indices */
export async function getLedgerLegacyWallets(
  chain: UTXOChain,
  network: ApiNetwork,
  indices: number[],
): Promise<ApiUTXOWallet[] | { error: ApiHardwareError }> {
  const app = getApp(chain);

  try {
    const walletsByIndex: ApiUTXOWallet[][] = indices.map(() => []);

    // The device answers one command at a time, so the commands go one by one
    for (const addressType of app.addressTypes) {
      const accountPath = `m/${PURPOSES[addressType]}'/${getCoinType(chain, network)}'/${ACCOUNT_INDEX}'`;
      const { publicKey, chainCode } = await getWalletPublicKey(
        serializeLedgerPath(accountPath),
        ADDRESS_FORMATS.legacy,
      );
      const receiveKey = new HDKey({ publicKey, chainCode }).deriveChild(RECEIVE_BRANCH);

      indices.forEach((index, i) => {
        const childPublicKey = bytesToHex(receiveKey.deriveChild(index).publicKey!);

        walletsByIndex[i].push({
          address: getUtxoAddress(chain, network, childPublicKey, addressType),
          publicKey: childPublicKey,
          index,
          derivation: {
            path: getPathTemplate(chain, network, addressType),
            index,
            // A chain with one address type doesn't name it, as with a recovery phrase wallet's single derivation
            ...(app.addressTypes.length > 1 && { label: addressType }),
          },
        });
      });
    }

    return walletsByIndex.flat();
  } catch (err) {
    return handleLedgerAppError(err);
  }
}

export async function verifyLedgerLegacyAddress(
  chain: UTXOChain,
  network: ApiNetwork,
  wallet: ApiUTXOWallet,
): Promise<string | { error: ApiHardwareError }> {
  const app = getApp(chain);

  try {
    const addressType = resolveAddressType(wallet.address, wallet.derivation);
    const path = serializeLedgerPath(getWalletPath(chain, network, wallet, addressType));

    if (bytesToHex(await getDevicePublicKey(path)) !== wallet.publicKey) {
      return { error: ApiHardwareError.WrongDevice };
    }

    const format = addressType === 'legacy' ? app.legacyAddressFormat : ADDRESS_FORMATS[addressType];
    await getWalletPublicKey(path, format, true);
    return wallet.address;
  } catch (err) {
    return handleLedgerAppError(err);
  }
}

export function isLedgerLegacyAppOpen(chain: UTXOChain) {
  return isLedgerAppOpen(getApp(chain).names, getFirmwareVersion);
}

/**
 * Shows the transaction on the device and adds the device's signature to every input. All the inputs must spend the
 * given wallet's address. The change returning to that address is shown on the device as one more recipient.
 *
 * `fetchTransaction` returns the raw transaction with the given display-order txid.
 */
export async function signLegacyTransactionWithLedger(
  chain: UTXOChain,
  network: ApiNetwork,
  wallet: ApiUTXOWallet,
  tx: Transaction,
  fetchTransaction: (txid: string) => Promise<Uint8Array>,
): Promise<{ error: ApiHardwareError } | undefined> {
  const app = getApp(chain);

  try {
    const addressType = resolveAddressType(wallet.address, wallet.derivation);
    const path = serializeLedgerPath(getWalletPath(chain, network, wallet, addressType));
    const publicKey = await getDevicePublicKey(path);

    if (bytesToHex(publicKey) !== wallet.publicKey) {
      return { error: ApiHardwareError.WrongDevice };
    }

    const txInputs = Array.from({ length: tx.inputsLength }, (_, i) => tx.getInput(i));
    const previousTransactions = await fetchPreviousTransactions(
      txInputs.map(({ txid }) => bytesToHex(txid!)),
      fetchTransaction,
    );
    const inputs: LegacyAppInput[] = [];

    // The device answers one command at a time, so the commands go one by one
    for (const { txid, index, sequence } of txInputs) {
      inputs.push({
        trustedInput: await getTrustedInput(index!, previousTransactions.get(bytesToHex(txid!))!),
        script: new Uint8Array(),
        sequence: sequence ?? DEFAULT_SEQUENCE,
      });
    }

    const signing = {
      version: tx.version,
      lockTime: tx.lockTime,
      inputs,
      outputs: Array.from({ length: tx.outputsLength }, (_, i) => {
        const { amount, script } = tx.getOutput(i);
        return { amount: amount!, script: script! };
      }),
      // What a signature covers of the spent output, which is the same for every address type that the apps have
      scriptCode: p2pkh(publicKey).script,
      path,
      sigHashType: app.sigHashType,
    };
    const hashingMode = app.hashingMode ?? (addressType === 'legacy' ? undefined : HASHING_MODES.segwit);
    const signatures = hashingMode === undefined
      ? await signLegacyInputs(signing)
      : await signBip143Inputs(signing, hashingMode);

    signatures.forEach((signature, i) => {
      tx.updateInput(i, { partialSig: [[publicKey, signature]] }, true);
    });

    return undefined;
  } catch (err) {
    return handleLedgerAppError(err);
  }
}

type Signing = {
  version: number;
  lockTime: number;
  inputs: LegacyAppInput[];
  outputs: LegacyAppTransaction['outputs'];
  scriptCode: Uint8Array;
  path: Buffer;
  sigHashType: number;
};

/** Hashes the whole transaction for each input, with the script of that input only */
async function signLegacyInputs({ version, lockTime, inputs, outputs, scriptCode, path, sigHashType }: Signing) {
  const signatures: Uint8Array[] = [];

  for (let i = 0; i < inputs.length; i++) {
    await startUntrustedHashTransactionInput(
      version,
      inputs.map((input, j) => (j === i ? { ...input, script: scriptCode } : input)),
      i === 0 ? HASHING_MODES.legacy : undefined,
    );
    await hashOutputFull(outputs);
    signatures.push(await hashSign(path, lockTime, sigHashType));
  }

  return signatures;
}

/** Hashes the transaction once, then each input with its script */
async function signBip143Inputs(
  { version, lockTime, inputs, outputs, scriptCode, path, sigHashType }: Signing,
  hashingMode: HashingMode,
) {
  const signatures: Uint8Array[] = [];

  await startUntrustedHashTransactionInput(version, inputs, hashingMode);
  await hashOutputFull(outputs);

  for (const input of inputs) {
    await startUntrustedHashTransactionInput(version, [{ ...input, script: scriptCode }]);
    signatures.push(await hashSign(path, lockTime, sigHashType));
  }

  return signatures;
}

function getApp(chain: UTXOChain) {
  const app = APPS[chain];
  if (!app) throw new Error(`${chain} has no Ledger app`);

  return app;
}

function getCoinType(chain: UTXOChain, network: ApiNetwork) {
  return network === 'mainnet' ? UTXO_COIN_TYPES[chain] : TESTNET_COIN_TYPE;
}

function getPathTemplate(chain: UTXOChain, network: ApiNetwork, addressType: UtxoAddressType) {
  return `m/${PURPOSES[addressType]}'/${getCoinType(chain, network)}'/${ACCOUNT_INDEX}'/${RECEIVE_BRANCH}/{index}`;
}

function getWalletPath(chain: UTXOChain, network: ApiNetwork, wallet: ApiUTXOWallet, addressType: UtxoAddressType) {
  const { path, index }: ApiDerivation = wallet.derivation
    ?? { path: getPathTemplate(chain, network, addressType), index: wallet.index };

  return path.replace('{index}', String(index));
}

/** Returns the compressed public key of the path, which the wallets store */
async function getDevicePublicKey(path: Buffer) {
  const { publicKey } = await getWalletPublicKey(path, ADDRESS_FORMATS.legacy);
  const isYOdd = publicKey[publicKey.length - 1] % 2 === 1;

  return Uint8Array.from([isYOdd ? 0x03 : 0x02, ...publicKey.subarray(1, 33)]);
}

/** Returns the transactions in the form that the app reads, by display-order txid */
async function fetchPreviousTransactions(
  txids: string[],
  fetchTransaction: (txid: string) => Promise<Uint8Array>,
) {
  const uniqueTxids = [...new Set(txids)];
  const transactions = await Promise.all(uniqueTxids.map(async (txid): Promise<LegacyAppTransaction> => {
    const { version, inputs, outputs, lockTime } = RawTx.decode(await fetchTransaction(txid));

    return {
      version,
      inputs: inputs.map(({ txid: inputTxid, index, finalScriptSig, sequence }) => ({
        txid: inputTxid,
        index,
        script: finalScriptSig,
        sequence,
      })),
      outputs,
      lockTime,
    };
  }));

  return new Map(uniqueTxids.map((txid, i) => [txid, transactions[i]]));
}
