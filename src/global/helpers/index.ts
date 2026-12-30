import type { ApiActivity, ApiSwapAsset, ApiTokenWithPrice, ApiTransaction } from '../../api/types';

import { TINY_TRANSFER_MAX_COST } from '../../config';
import {
  getActivityTokenIds, getIsActivityHiddenFromList, getIsHiddenNftActivity, isScamTransaction,
} from '../../util/activities';
import { toBig } from '../../util/decimals';
import { getIsTransactionWithPoisoning } from '../../util/poisoningHash';

export function getIsTinyOrScamTransaction(transaction: ApiTransaction, token?: ApiTokenWithPrice) {
  if (isScamTransaction(transaction)) return true;
  if (!token || transaction.nft) return false;

  const isOutgoingBouncedSpam = transaction.type === 'bounced' && !transaction.isIncoming;
  const isMint = transaction.type === 'mint';
  // A burn with no recipient takes the tokens at the wallet's own account, which a delegate of the token can do without
  // the wallet, as spam tokens do, so the wallet's own tiny burns of that kind hide too. A send to the burn address
  // keeps its recipient.
  const isBurnWithoutRecipient = transaction.type === 'burn' && !transaction.toAddress;
  // A plain outgoing transfer is one the user signed themselves. Hiding it by value would make their own
  // transaction disappear right after it confirms, so the cost threshold only applies to unsolicited activity.
  const isIncomingPlainTransfer = !transaction.type && transaction.isIncoming;

  if (!isIncomingPlainTransfer && !isOutgoingBouncedSpam && !isMint && !isBurnWithoutRecipient) return false;

  const cost = toBig(transaction.amount, token.decimals).abs().mul(token.priceUsd ?? 0);
  return cost.lt(TINY_TRANSFER_MAX_COST);
}

export function resolveSwapAsset(
  byTokenId: Record<string, ApiSwapAsset> | Record<string, ApiTokenWithPrice>,
  anyId: string,
) {
  return byTokenId[anyId] ?? Object.values(byTokenId).find(({ tokenAddress }) => (
    tokenAddress === anyId || getIsSameEvmAddress(tokenAddress, anyId)
  ));
}

function getIsSameEvmAddress(left: string | undefined, right: string) {
  return left !== undefined
    && left.startsWith('0x')
    && right.startsWith('0x')
    && left.toLowerCase() === right.toLowerCase();
}

export function filterActivityIds(
  allActivityIds: readonly string[],
  byId: Record<string, ApiActivity>,
  tokenId: string | undefined,
  tokensByTokenId: Record<string, ApiTokenWithPrice>,
  areTinyTransfersHidden?: boolean,
  alwaysShownItemIds?: string[],
  blacklistedNftAddresses?: string[],
  whitelistedNftAddresses?: string[],
  areUnverifiedNftsHidden?: boolean,
  isFuturesDisabled?: boolean,
) {
  return allActivityIds.filter((id) => {
    const activity = byId?.[id];
    if (!activity) return false;

    if (getIsActivityHiddenFromList(activity, isFuturesDisabled)) return false;

    if (activity?.kind === 'swap' || activity?.kind === 'perps') {
      // The history of a token lists every route that passes through it, and the perps operations that move it; an order
      // that brought the wallet nothing moves none
      return !tokenId || getActivityTokenIds(activity).includes(tokenId);
    } else {
      return activity?.tokenId
        && (!tokenId || activity.tokenId === tokenId)
        && (
          !areTinyTransfersHidden
          || (tokenId && tokensByTokenId[activity.tokenId]?.priceUsd === 0)
          || !getIsTinyOrScamTransaction(activity, tokensByTokenId[activity.tokenId])
          || alwaysShownItemIds?.includes(activity.tokenId)
        )
        && !getIsHiddenNftActivity(
          activity, blacklistedNftAddresses, whitelistedNftAddresses, areUnverifiedNftsHidden,
        )
        && !getIsTransactionWithPoisoning(activity);
    }
  });
}
