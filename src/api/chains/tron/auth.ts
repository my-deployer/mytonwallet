import type { ApiAccountWithMnemonic, ApiAnyDisplayError, ApiDerivation, ApiNetwork, ApiTronWallet } from '../../types';
import { ApiCommonError } from '../../types';

import { parseAccountId } from '../../../util/account';
import isMnemonicPrivateKey from '../../../util/isMnemonicPrivateKey';
import { logDebugError } from '../../../util/logs';
import { getTronClient } from './util/tronweb';
import { fetchStoredAccount } from '../../common/accounts';
import { getKnownAddressInfo } from '../../common/addresses';
import { getMnemonic, mnemonicToBip39Seed } from '../../common/mnemonic';
import { bytesToHex, hexToBytes } from '../../common/utils';
import { isValidAddress } from './address';
import { TRON_BIP39_PATH } from './constants';

// TronWeb's `fromMnemonic` refuses a path of another coin type, and so does the derivation from the seed
const TRON_PATH_PATTERN = /^m\/44'\/195'/;

export async function fetchPrivateKeyString(accountId: string, enclaveToken: string, account?: ApiAccountWithMnemonic) {
  try {
    const mnemonic = await getMnemonic(accountId, enclaveToken);
    if (!mnemonic) {
      return undefined;
    }

    if (isMnemonicPrivateKey(mnemonic)) {
      return mnemonic[0];
    } else {
      const { network } = parseAccountId(accountId);
      account = account ?? await fetchStoredAccount<ApiAccountWithMnemonic>(accountId);
      const derivation = account.byChain.tron?.derivation;
      const raw = getRawWalletFromBip39Seed(network, mnemonicToBip39Seed(mnemonic), derivation);

      return raw.privateKey.replace(/^0x/i, '');
    }
  } catch (err) {
    logDebugError('fetchPrivateKeyString', err);

    return undefined;
  }
}

export function getWalletFromBip39Seed(
  network: ApiNetwork,
  seed: Uint8Array,
  derivation?: ApiDerivation,
  shouldSkipDiscovery?: boolean,
): ApiTronWallet[] {
  const raw = getRawWalletFromBip39Seed(network, seed, derivation);

  const pathTemplate = derivation?.path ?? TRON_BIP39_PATH;
  const index = derivation?.index ?? 0;

  const publicKey = raw.publicKey.replace(/^0x/i, '');

  return [{
    address: raw.address,
    publicKey,
    index: 0,
    derivation: {
      path: pathTemplate,
      index,
      ...(derivation?.label !== undefined && { label: derivation.label }),
    },
  }];
}

export function getWalletFromPrivateKey(
  network: ApiNetwork,
  privateKey: string,
): ApiTronWallet {
  const tronClient = getTronClient(network);
  const publicKey = tronClient.utils.crypto.getPubKeyFromPriKey(hexToBytes(privateKey));
  const address = tronClient.utils.crypto.computeAddress(publicKey);

  return {
    address: tronClient.utils.crypto.getBase58CheckAddress(address),
    publicKey: bytesToHex(publicKey),
    index: 0,
  };
}

export function getWalletFromAddress(
  network: ApiNetwork,
  addressOrDomain: string,
): { title?: string; wallet: ApiTronWallet } | { error: ApiAnyDisplayError } {
  if (!isValidAddress(network, addressOrDomain)) {
    return { error: ApiCommonError.InvalidAddress };
  }

  return {
    title: getKnownAddressInfo(addressOrDomain)?.name,
    wallet: {
      address: addressOrDomain,
      index: 0,
    },
  };
}

function buildResolvedTronPath(derivation?: ApiDerivation) {
  const pathTemplate = derivation?.path ?? TRON_BIP39_PATH;
  const index = derivation?.index ?? 0;

  return pathTemplate.replace('{index}', String(index));
}

/** Derives the account as TronWeb's `fromMnemonic` does, from the seed of the words instead of the words */
function getRawWalletFromBip39Seed(
  network: ApiNetwork,
  seed: Uint8Array,
  derivation?: ApiDerivation,
) {
  const path = buildResolvedTronPath(derivation);
  if (!TRON_PATH_PATTERN.test(path)) {
    throw new Error('Invalid tron path provided');
  }

  const { utils } = getTronClient(network);
  const hdNode = utils.ethersUtils.ethersHDNodeWallet.fromSeed(seed).derivePath(path);

  return {
    address: utils.crypto.pkToAddress(hdNode.privateKey.replace(/^0x/, '')),
    publicKey: hdNode.signingKey.publicKey,
    privateKey: hdNode.privateKey,
  };
}
