/*
 * This file must be imported dynamically via import().
 * Only this file is allowed to be imported from outside of this directory.
 * This is needed to reduce the app size when Ledger is not used.
 *
 * Ledger wallets of Bitcoin are addresses of the device's first account of each address type,
 * `m/<purpose>'/<coin type>'/0'/0/<index>`, so a Ledger wallet with index N holds the same address as a recovery
 * phrase wallet of that address type with derivation index N. The apps of other UTXO chains speak an older protocol,
 * in `legacy.ts`.
 */

import { HDKey } from '@scure/bip32';
import { RawTx, type Transaction } from '@scure/btc-signer';

import type { ApiNetwork, ApiUTXOWallet, UTXOChain } from '../../../types';
import type { UtxoAddressType } from '../constants';
import type { DefaultWalletPolicy, PsbtV2Maps } from './bitcoinApp';
import { ApiHardwareError } from '../../../types';

import { handleLedgerAppError, isLedgerAppOpen } from '../../../common/ledger';
import { bytesToHex } from '../../../common/utils';
import { getUtxoAddress, resolveAddressType } from '../payment';
import { getExtendedPubkey, getMasterFingerprint, getWalletAddress, signPsbt } from './bitcoinApp';
import {
  getLedgerLegacyWallets,
  isLedgerLegacyAppOpen,
  signLegacyTransactionWithLedger,
  verifyLedgerLegacyAddress,
} from './legacy';
import { encodeVarint } from './merkle';

const HARDENED = 0x80000000;
const ACCOUNT_INDEX = 0;
const RECEIVE_BRANCH = 0;
const PURPOSES: Record<UtxoAddressType, number> = {
  legacy: 44,
  'wrapped-segwit': 49,
  segwit: 84,
  taproot: 86,
};
/** The descriptors of the wallet policies that the Bitcoin app knows without registration */
const POLICY_TEMPLATES: Record<UtxoAddressType, string> = {
  legacy: 'pkh(@0/**)',
  'wrapped-segwit': 'sh(wpkh(@0/**))',
  segwit: 'wpkh(@0/**)',
  taproot: 'tr(@0/**)',
};
/** The order of the wallets that a Ledger index has, from the newest address type to the oldest */
const ADDRESS_TYPES: UtxoAddressType[] = ['taproot', 'segwit', 'wrapped-segwit', 'legacy'];
/** The app for testnet accepts only the testnet coin type in standard paths */
const COIN_TYPE: Record<ApiNetwork, number> = { mainnet: 0, testnet: 1 };
const TESTNET_XPUB_VERSIONS = { private: 0x04358394, public: 0x043587cf };
const BITCOIN_APP_NAMES = ['Bitcoin', 'Bitcoin Test'];

const PSBT_GLOBAL_TX_VERSION = '02';
const PSBT_GLOBAL_FALLBACK_LOCKTIME = '03';
const PSBT_GLOBAL_INPUT_COUNT = '04';
const PSBT_GLOBAL_OUTPUT_COUNT = '05';
const PSBT_GLOBAL_VERSION = 'fb';
const PSBT_IN_NON_WITNESS_UTXO = '00';
const PSBT_IN_WITNESS_UTXO = '01';
const PSBT_IN_REDEEM_SCRIPT = '04';
const PSBT_IN_BIP32_DERIVATION = '06';
const PSBT_IN_PREVIOUS_TXID = '0e';
const PSBT_IN_OUTPUT_INDEX = '0f';
const PSBT_IN_SEQUENCE = '10';
const PSBT_IN_TAP_BIP32_DERIVATION = '16';
const PSBT_OUT_AMOUNT = '03';
const PSBT_OUT_SCRIPT = '04';

/** Returns the wallets of every address type that the chain's app supports for each index, by index */
export function getLedgerUtxoWallets(chain: UTXOChain, network: ApiNetwork, indices: number[]) {
  return chain === 'bitcoin'
    ? getLedgerBitcoinWallets(network, indices)
    : getLedgerLegacyWallets(chain, network, indices);
}

export function verifyLedgerUtxoAddress(chain: UTXOChain, network: ApiNetwork, wallet: ApiUTXOWallet) {
  return chain === 'bitcoin'
    ? verifyLedgerBitcoinAddress(network, wallet)
    : verifyLedgerLegacyAddress(chain, network, wallet);
}

export function isLedgerUtxoAppOpen(chain: UTXOChain) {
  return chain === 'bitcoin' ? isLedgerBitcoinAppOpen() : isLedgerLegacyAppOpen(chain);
}

/**
 * Shows the transaction on the device and adds the device's signature to every input. All the inputs must spend the
 * given wallet's address. The change returning to that address is shown on the device as one more recipient, because
 * the apps hide only outputs of the change branch.
 *
 * `fetchTransaction` returns the raw transaction with the given display-order txid.
 */
export function signUtxoTransactionWithLedger(
  chain: UTXOChain,
  network: ApiNetwork,
  wallet: ApiUTXOWallet,
  tx: Transaction,
  fetchTransaction: (txid: string) => Promise<Uint8Array>,
) {
  return chain === 'bitcoin'
    ? signBitcoinTransactionWithLedger(network, wallet, tx, fetchTransaction)
    : signLegacyTransactionWithLedger(chain, network, wallet, tx, fetchTransaction);
}

/** Returns the wallets of every address type for each index, in the order of the indices */
async function getLedgerBitcoinWallets(
  network: ApiNetwork,
  indices: number[],
): Promise<ApiUTXOWallet[] | { error: ApiHardwareError }> {
  try {
    const walletsByIndex: ApiUTXOWallet[][] = indices.map(() => []);

    // The device answers one command at a time, so the commands go one by one
    for (const addressType of ADDRESS_TYPES) {
      const xpub = await getExtendedPubkey(getAccountPath(network, addressType));

      indices.forEach((index, i) => {
        walletsByIndex[i].push(buildWallet(network, addressType, xpub, index));
      });
    }

    return walletsByIndex.flat();
  } catch (err) {
    return handleLedgerAppError(err);
  }
}

async function verifyLedgerBitcoinAddress(
  network: ApiNetwork,
  wallet: ApiUTXOWallet,
): Promise<string | { error: ApiHardwareError }> {
  try {
    const addressType = resolveAddressType(wallet.address, wallet.derivation);
    const account = await getDeviceAccount(network, addressType);
    const addressIndex = getAddressIndex(wallet);

    if (bytesToHex(derivePublicKey(network, addressType, account.xpub, addressIndex)) !== wallet.publicKey) {
      return { error: ApiHardwareError.WrongDevice };
    }

    return await getWalletAddress(account.policy, false, addressIndex, true);
  } catch (err) {
    return handleLedgerAppError(err);
  }
}

function isLedgerBitcoinAppOpen() {
  return isLedgerAppOpen(BITCOIN_APP_NAMES, getMasterFingerprint);
}

/** Signs with the Bitcoin app, see `signUtxoTransactionWithLedger` */
async function signBitcoinTransactionWithLedger(
  network: ApiNetwork,
  wallet: ApiUTXOWallet,
  tx: Transaction,
  fetchTransaction: (txid: string) => Promise<Uint8Array>,
): Promise<{ error: ApiHardwareError } | undefined> {
  try {
    const addressType = resolveAddressType(wallet.address, wallet.derivation);
    // A signature before Taproot doesn't commit to the amounts it spends, so the app takes them from the transactions
    // that created the inputs. Without those, it refuses a legacy input and warns about a SegWit one.
    const previousTransactions = addressType === 'taproot'
      ? undefined
      : await fetchPreviousTransactions(tx, fetchTransaction);
    const account = await getDeviceAccount(network, addressType);
    const addressIndex = getAddressIndex(wallet);
    const publicKey = derivePublicKey(network, addressType, account.xpub, addressIndex);

    // Without this check, another device would refuse to sign with a warning about external inputs
    if (bytesToHex(publicKey) !== wallet.publicKey) {
      return { error: ApiHardwareError.WrongDevice };
    }

    const keyPath = [...getAccountPath(network, addressType), RECEIVE_BRANCH, addressIndex];
    const psbt = buildPsbt(tx, {
      addressType, publicKey, fingerprint: account.fingerprint, keyPath, previousTransactions,
    });
    const signatures = await signPsbt(psbt, account.policy);

    for (let i = 0; i < tx.inputsLength; i++) {
      const signature = signatures.get(i);
      if (!signature) throw new Error(`Ledger has not signed input ${i}`);

      tx.updateInput(
        i,
        addressType === 'taproot' ? { tapKeySig: signature } : { partialSig: [[publicKey, signature]] },
        true,
      );
    }

    return undefined;
  } catch (err) {
    return handleLedgerAppError(err);
  }
}

function getPathTemplate(network: ApiNetwork, addressType: UtxoAddressType) {
  return `m/${PURPOSES[addressType]}'/${COIN_TYPE[network]}'/${ACCOUNT_INDEX}'/${RECEIVE_BRANCH}/{index}`;
}

function getAccountPath(network: ApiNetwork, addressType: UtxoAddressType) {
  return [PURPOSES[addressType] + HARDENED, COIN_TYPE[network] + HARDENED, ACCOUNT_INDEX + HARDENED];
}

function getAddressIndex(wallet: ApiUTXOWallet) {
  return wallet.derivation?.index ?? wallet.index;
}

function buildWallet(network: ApiNetwork, addressType: UtxoAddressType, xpub: string, index: number): ApiUTXOWallet {
  const publicKey = bytesToHex(derivePublicKey(network, addressType, xpub, index));

  return {
    address: getUtxoAddress('bitcoin', network, publicKey, addressType),
    publicKey,
    index,
    derivation: { path: getPathTemplate(network, addressType), index, label: addressType },
  };
}

/** Returns the public key in the form that the wallet stores, the same as for a recovery phrase wallet */
function derivePublicKey(network: ApiNetwork, addressType: UtxoAddressType, xpub: string, addressIndex: number) {
  const accountKey = HDKey.fromExtendedKey(xpub, network === 'mainnet' ? undefined : TESTNET_XPUB_VERSIONS);
  const { publicKey } = accountKey.deriveChild(RECEIVE_BRANCH).deriveChild(addressIndex);

  // Taproot uses the x coordinate only
  return addressType === 'taproot' ? publicKey!.subarray(1) : publicKey!;
}

/** The device answers one command at a time, so the commands go one by one */
async function getDeviceAccount(network: ApiNetwork, addressType: UtxoAddressType) {
  const fingerprint = await getMasterFingerprint();
  const xpub = await getExtendedPubkey(getAccountPath(network, addressType));
  const keyOrigin = `${fingerprint.toString('hex')}/${PURPOSES[addressType]}'/${COIN_TYPE[network]}'/${ACCOUNT_INDEX}'`;
  const policy: DefaultWalletPolicy = {
    descriptorTemplate: POLICY_TEMPLATES[addressType],
    keys: [`[${keyOrigin}]${xpub}`],
  };

  return { fingerprint, xpub, policy };
}

/** Returns the transactions without their witnesses, by display-order txid */
async function fetchPreviousTransactions(
  tx: Transaction,
  fetchTransaction: (txid: string) => Promise<Uint8Array>,
) {
  const txids = new Set<string>();

  for (let i = 0; i < tx.inputsLength; i++) {
    txids.add(bytesToHex(tx.getInput(i).txid!));
  }

  return new Map(await Promise.all([...txids].map(async (txid) => {
    // The app hashes the transaction to check it against the txid, which leaves the witnesses out
    const rawTx = RawTx.decode(await fetchTransaction(txid));

    return [txid, RawTx.encode({ ...rawTx, segwitFlag: false, witnesses: undefined })] as const;
  })));
}

function buildPsbt(tx: Transaction, signer: {
  addressType: UtxoAddressType;
  publicKey: Uint8Array;
  fingerprint: Buffer;
  keyPath: number[];
  previousTransactions?: Map<string, Uint8Array>;
}): PsbtV2Maps {
  const { addressType, publicKey, fingerprint, keyPath, previousTransactions } = signer;
  const keyOrigin = Buffer.concat([fingerprint, ...keyPath.map(uint32LE)]);
  const inputs: PsbtV2Maps['inputs'] = [];
  const outputs: PsbtV2Maps['outputs'] = [];

  for (let i = 0; i < tx.inputsLength; i++) {
    const { txid, index, sequence, witnessUtxo, redeemScript } = tx.getInput(i);
    const input = new Map([
      // @scure/btc-signer keeps the txid in the display order, which is the reverse of the serialized one
      [PSBT_IN_PREVIOUS_TXID, Buffer.from(txid!).reverse()],
      [PSBT_IN_OUTPUT_INDEX, uint32LE(index!)],
      [PSBT_IN_SEQUENCE, uint32LE(sequence!)],
    ]);

    const previousTransaction = previousTransactions?.get(bytesToHex(txid!));
    if (previousTransaction) {
      input.set(PSBT_IN_NON_WITNESS_UTXO, Buffer.from(previousTransaction));
    }

    // A legacy input has no witness, though @scure/btc-signer keeps the output it spends in `witnessUtxo` all the same
    if (addressType !== 'legacy') {
      input.set(PSBT_IN_WITNESS_UTXO, Buffer.concat([
        uint64LE(witnessUtxo!.amount),
        encodeVarint(witnessUtxo!.script.length),
        witnessUtxo!.script,
      ]));
    }

    if (redeemScript) {
      input.set(PSBT_IN_REDEEM_SCRIPT, Buffer.from(redeemScript));
    }

    if (addressType === 'taproot') {
      // A key path spend has no leaf hashes
      input.set(`${PSBT_IN_TAP_BIP32_DERIVATION}${bytesToHex(publicKey)}`, Buffer.concat([encodeVarint(0), keyOrigin]));
    } else {
      input.set(`${PSBT_IN_BIP32_DERIVATION}${bytesToHex(publicKey)}`, keyOrigin);
    }

    inputs.push(input);
  }

  for (let i = 0; i < tx.outputsLength; i++) {
    const { amount, script } = tx.getOutput(i);

    outputs.push(new Map([
      [PSBT_OUT_AMOUNT, uint64LE(amount!)],
      [PSBT_OUT_SCRIPT, Buffer.from(script!)],
    ]));
  }

  return {
    global: new Map([
      [PSBT_GLOBAL_TX_VERSION, uint32LE(tx.version)],
      [PSBT_GLOBAL_FALLBACK_LOCKTIME, uint32LE(tx.lockTime)],
      [PSBT_GLOBAL_INPUT_COUNT, encodeVarint(inputs.length)],
      [PSBT_GLOBAL_OUTPUT_COUNT, encodeVarint(outputs.length)],
      [PSBT_GLOBAL_VERSION, uint32LE(2)],
    ]),
    inputs,
    outputs,
  };
}

function uint32LE(value: number) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value);
  return buffer;
}

function uint64LE(value: bigint) {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64LE(value);
  return buffer;
}

/** Throws unexpected errors (i.e. caused by mistakes in the app code), and returns expected */
