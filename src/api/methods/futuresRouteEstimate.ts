import type {
  ApiFuturesRouteEstimateRequest, ApiFuturesRouteEstimateResult, ApiFuturesRouteQuote, ApiSwapEstimateRequestErrors,
} from '../types';

import { SWAP_API_VERSION } from '../../config';
import { Big } from '../../lib/big.js';
import { findNativeToken, getChainByTokenId } from '../../util/tokens';
import { fetchStoredAccount } from '../common/accounts';
import { callBackendPost } from '../common/backend';
import { getBackendConfigCache } from '../common/cache';
import { canAccountTakeRoutes } from '../common/routeAccounts';
import {
  getAddresses, getLesserAmount, HOP_ROUTES, isRouteConnected, PAIR_NOT_FOUND, withFirstHopSendPath, withHopTotals,
} from './swapRoutes';

/** The most a swap deposit may credit under its quote, in percent, which the backend sets and no request changes */
const DEPOSIT_SLIPPAGE = 1;

/**
 * Quotes the swap of a token no swap deposit takes to the native coin of its chain, and what an order would spend of
 * it. The app asks only for a wallet that signs without the user, since the order is signed once the swap delivered.
 * `perpsPreviewOpen` and `perpsPrepareOrder` call it for a token that pays through a route, and quote the order for the
 * native coin it delivers.
 */
export async function futuresRouteOrderEstimate(
  accountId: string, request: ApiFuturesRouteEstimateRequest,
): Promise<ApiFuturesRouteEstimateResult> {
  const account = await fetchStoredAccount(accountId);
  const historyAddress = account.byChain.ton?.address;
  if (!canAccountTakeRoutes(account) || !historyAddress) return { error: PAIR_NOT_FOUND };

  const { swapVersion } = await getBackendConfigCache();
  const answer = await callBackendPost<ApiFuturesRouteQuote | { error: string } | ApiSwapEstimateRequestErrors>(
    '/perps/route/estimate',
    {
      from: request.from,
      fromAmount: request.fromAmount,
      slippage: request.slippage,
      historyAddress,
      addresses: getAddresses(account),
      nativeBalances: request.nativeBalances,
      swapVersion: swapVersion ?? SWAP_API_VERSION,
    },
    { isAllowBadRequest: true },
  );
  if ('errors' in answer) return { error: answer.errors.map(({ msg }) => msg).join(', ') };
  if ('error' in answer) return answer;
  // A swap through a venue the app cannot build for, or of other tokens than asked, is not offered
  const native = findNativeToken(getChainByTokenId(request.from));
  if (answer.hops.length !== 1 || !HOP_ROUTES.has(answer.hops[0].estimate.route)
    || !native || !isRouteConnected(answer, { ...request, to: native.tokenId })) {
    return { error: PAIR_NOT_FOUND };
  }
  const quote = withHopTotals({ ...await withFirstHopSendPath(accountId, answer), slippage: request.slippage });
  if (!quote) return { error: PAIR_NOT_FOUND };

  const reserve = quote.hops[0].gasReserve ?? 0;
  const spendAmount = getLesserAmount(quote.spendAmount, Big(quote.toAmount).minus(reserve).toFixed());
  // The gas reserve may take all the swap delivers, which leaves the order nothing to spend
  if (!Big(spendAmount).gt(0)) return { error: PAIR_NOT_FOUND };

  // The deposit always takes its part of the slippage the two share, so the swap gets the rest
  const spendMinAmount = Big(spendAmount).times(100 - request.slippage).div(100 - DEPOSIT_SLIPPAGE)
    .round(native.decimals, Big.roundUp);
  if (spendMinAmount.gte(spendAmount)) return { error: PAIR_NOT_FOUND };

  return {
    ...quote,
    toMinAmount: spendMinAmount.plus(reserve).toFixed(),
    spendAmount,
    spendMinAmount: spendMinAmount.toFixed(),
  };
}
