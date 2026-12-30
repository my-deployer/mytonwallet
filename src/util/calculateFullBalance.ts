import type { ApiBalanceByTokenId, ApiStakingState } from '../api/types';
import type { GlobalState, UserToken } from '../global/types';

import { STAKED_TOKEN_IDS } from '../config';
import { Big } from '../lib/big.js';
import { calcBigChangeValue } from './calcChangeValue';
import { toBig } from './decimals';
import { formatNumber } from './formatNumber';
import { buildArrayCollectionByKey } from './iteratees';
import { round } from './math';
import { getFullStakingBalance } from './staking';

type ChangePrefix = 'up' | 'down' | undefined;

/**
 * `perpsEquityUsd` is the equity of the wallet's open Futures positions. It adds no change, as the change follows
 * the prices of the tokens alone. Positions at a loss can leave the value of a day ago at zero or less, which gives
 * no percent.
 */
export function calculateFullBalance(
  tokens?: UserToken[],
  stakingStates?: ApiStakingState[],
  baseCurrencyRate: string = '1',
  perpsEquityUsd?: string,
) {
  const stakingStateByTokenId = buildArrayCollectionByKey(stakingStates ?? [], 'tokenId');

  let primaryValueUsd = Big(perpsEquityUsd ?? 0);
  let changeValueUsd = Big(0);

  for (const token of tokens ?? []) {
    if (STAKED_TOKEN_IDS.has(token.tokenId)) {
      // Cost of staked tokens is already taken into account
      continue;
    }

    const stakingStates = stakingStateByTokenId[token.tokenId] ?? [];
    let amount = token.amount;

    for (const stakingState of stakingStates) {
      amount += getFullStakingBalance(stakingState);
    }

    const valueUsd = toBig(amount, token.decimals).mul(token.priceUsd);
    primaryValueUsd = primaryValueUsd.plus(valueUsd);
    changeValueUsd = changeValueUsd.plus(calcBigChangeValue(valueUsd, token.change24h));
  }
  const primaryValue = primaryValueUsd.mul(baseCurrencyRate);

  const [primaryWholePart, primaryFractionPart] = formatNumber(primaryValue).split('.');
  const exactChangeValue = changeValueUsd.mul(baseCurrencyRate);
  const changeValue = exactChangeValue.round(4).toNumber();

  // The rounded change would leave a sliver of a day-ago value that is zero, and so an enormous percent
  const dayAgoValue = primaryValue.minus(exactChangeValue);
  const changePercent = dayAgoValue.gt(0)
    ? round(exactChangeValue.div(dayAgoValue).mul(100).toNumber(), 2)
    : undefined;
  const changePrefix: ChangePrefix = changeValue > 0 ? 'up' : changeValue < 0 ? 'down' : undefined;

  return {
    primaryValue: primaryValue.toString(),
    primaryValueUsd: primaryValueUsd.toString(),
    primaryWholePart,
    primaryFractionPart,
    changePrefix,
    changePercent,
    changeValue,
  };
}

export type FullBalance = ReturnType<typeof calculateFullBalance>;

// Gives the same `primaryValue` as `calculateFullBalance`, but straight from the raw balances. Multi-account
// lists need only the total of a wallet, and building a `UserToken` list for each of them is too expensive.
// The result must match `calculateFullBalance`: same token set, same staking handling, same
// `STAKED_TOKEN_IDS` exclusion, same Futures positions.
export function calculateTotalBalanceValue(
  balancesByTokenId: ApiBalanceByTokenId | undefined,
  tokenInfo: GlobalState['tokenInfo'],
  deletedTokenIds: string[] | undefined,
  stakingStates?: ApiStakingState[],
  baseCurrencyRate: string = '1',
  perpsEquityUsd?: string,
) {
  const stakingStateByTokenId = buildArrayCollectionByKey(stakingStates ?? [], 'tokenId');

  let primaryValueUsd = Big(perpsEquityUsd ?? 0);

  for (const tokenId in balancesByTokenId) {
    const info = tokenInfo.byTokenId[tokenId];
    // Cost of staked tokens is already taken into account via the underlying token's staking state
    if (!info || STAKED_TOKEN_IDS.has(tokenId) || deletedTokenIds?.includes(tokenId)) continue;

    const { decimals, priceUsd } = info;
    // Tokens without a price and empty balances add zero - skip the `Big.js` work
    if (!priceUsd) continue;

    for (const stakingState of stakingStateByTokenId[tokenId] ?? []) {
      const stakingAmount = toBig(getFullStakingBalance(stakingState), decimals);
      primaryValueUsd = primaryValueUsd.plus(stakingAmount.mul(priceUsd));
    }

    if (balancesByTokenId[tokenId] > 0n) {
      primaryValueUsd = primaryValueUsd.plus(toBig(balancesByTokenId[tokenId], decimals).mul(priceUsd));
    }
  }

  const primaryValue = primaryValueUsd.mul(baseCurrencyRate);
  const [primaryWholePart, primaryFractionPart] = formatNumber(primaryValue).split('.');

  return {
    primaryValue: primaryValue.toString(),
    primaryWholePart,
    primaryFractionPart,
  };
}
