import type { TronWeb, Types } from 'tronweb';

import type { ApiAddressInfo, ApiBalanceByTokenId, ApiNetwork } from '../../types';
import { ApiCommonError } from '../../types';

import { TRX } from '../../../config';
import { raceWithAbortSignal } from '../../../util/abortSignal';
import isEmptyObject from '../../../util/isEmptyObject';
import { logDebugError } from '../../../util/logs';
import { buildTokenId } from '../../../util/tokenId';
import { getTronClient } from './util/tronweb';
import { getKnownAddressInfo } from '../../common/addresses';
import { hexToBytes } from '../../common/utils';
import { isValidAddress, normalizeAddress } from './address';
import { NETWORK_CONFIG } from './constants';

type Permission = Types.Permission;
type Key = Permission['keys'][number];

/**
 * The contracts that can take the funds: transfers, contract calls, exchange orders and a change of the permissions.
 * Voting, staking and delegating are left out, because energy rental services hold keys for them.
 */
const SPENDING_CONTRACT_IDS = [1, 2, 9, 30, 31, 41, 42, 44, 46, 52];

/*
* We display unconfirmed balance and transactions to user.
* /wallet/* - endpoints with unconfirmed data
* /walletsolidity/* - endpoints with confirmed data
*/

export async function getWalletBalance(network: ApiNetwork, address: string) {
  const tronWeb = getTronClient(network);
  return BigInt(await tronWeb.trx.getUnconfirmedBalance(address));
}

export async function fetchTokenDecimals(network: ApiNetwork, address: string) {
  const [value] = await callContract(getTronClient(network), address, 'decimals()', [], address);
  if (!value) throw new Error('Missing TRC-20 decimals');
  return Number(BigInt(`0x${value}`));
}

export async function getTrc20Balance(network: ApiNetwork, tokenAddress: string, address: string) {
  const result = await callContract(getTronClient(network), tokenAddress, 'balanceOf(address)', [
    { type: 'address', value: address },
  ], address);

  if (!result.length) {
    return 0n;
  }

  return BigInt(`0x${result[0]}`);
}

export async function getWalletAssets(
  network: ApiNetwork,
  address: string,
  sendUpdateTokens: NoneToVoidFunction,
  options?: { signal?: AbortSignal },
): Promise<ApiBalanceByTokenId> {
  const { signal } = options ?? {};
  const { usdtAddress } = NETWORK_CONFIG[network];
  const usdtTokenId = buildTokenId('tron', usdtAddress);

  const [trxBalance, usdtBalance] = await Promise.all([
    raceWithAbortSignal(() => getWalletBalance(network, address), signal),
    raceWithAbortSignal(() => getTrc20Balance(network, usdtAddress, address), signal),
  ]);

  return {
    [TRX.tokenId]: trxBalance,
    [usdtTokenId]: usdtBalance,
  };
}

export async function callContract(
  tronWeb: TronWeb,
  address: string,
  functions: string,
  parameters: any[] = [],
  issuerAddress: string,
) {
  try {
    const result = await tronWeb.transactionBuilder.triggerSmartContract(
      address,
      functions,
      { _isConstant: true },
      parameters,
      issuerAddress,
    );
    return result && result.result ? result.constant_result : [];
  } catch (err: any) {
    logDebugError('callContract', err);
    throw err;
  }
}

/**
 * Tells whose keys can sign for the wallet: `isMultisig` when its own key is not enough for the owner permission, which
 * every transfer here is sent under, and `canOthersSpend` when the other keys can move the funds without it.
 */
export async function fetchTronSigners(network: ApiNetwork, address: string) {
  const tronWeb = getTronClient(network);
  const account = await tronWeb.trx.getAccount(address);
  // The node answers an error with the status 200, and an address the chain has not seen yet with an empty object
  if (typeof account !== 'object' || (!isEmptyObject(account) && !account.address)) {
    throw new Error('Unexpected TRON account response');
  }

  const owner: Permission | undefined = account.owner_permission;
  const actives: Permission[] = account.active_permission ?? [];
  // A view-only wallet may be stored by the hex form of its address
  const ownAddress = normalizeAddress(address);
  const isOwnKey = (key: Key) => tronWeb.address.fromHex(key.address) === ownAddress;
  const canOthersSign = (permission: Permission) => canSign(permission, (key) => !isOwnKey(key));

  return {
    // Without an owner permission the chain takes the wallet's own key
    isMultisig: Boolean(owner) && !canSign(owner, isOwnKey),
    canOthersSpend: (Boolean(owner) && canOthersSign(owner))
      || actives.some((permission) => canSpend(permission) && canOthersSign(permission)),
  };
}

/** Whether the keys that pass the filter reach the threshold of the permission together */
function canSign({ keys, threshold }: Permission, filter: (key: Key) => boolean) {
  return keys.filter(filter).reduce((sum, { weight }) => sum + weight, 0) >= threshold;
}

/** `operations` is a hex bit mask of contract ids, the least significant bit of each byte first */
function canSpend({ operations = '' }: Permission) {
  const mask = hexToBytes(operations);
  return SPENDING_CONTRACT_IDS.some((id) => mask[Math.floor(id / 8)] & (1 << (id % 8)));
}

export function getAddressInfo(
  network: ApiNetwork,
  addressOrDomain: string,
): ApiAddressInfo | { error: ApiCommonError } {
  if (!isValidAddress(network, addressOrDomain)) {
    return { error: ApiCommonError.InvalidAddress };
  }

  return {
    resolvedAddress: addressOrDomain,
    addressName: getKnownAddressInfo(addressOrDomain)?.name,
  };
}
