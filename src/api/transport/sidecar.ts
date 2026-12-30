import type {
  ApiActivity,
  ApiChain,
  ApiNft,
  ApiTokenWithMaybePrice,
  ApiTransactionActivity,
  OnApiUpdate,
} from '../types';
import type { BackendTransportPushEventMap, TransportActivitySliceResult, TransportToken } from './types';

import { getSupportedChains } from '../../util/chain';
import { getIsPassedByRoute, getShownRoute } from '../../util/swap/route';
import { updateActivityMetadata } from '../common/helpers';
import { ARE_SWAP_ROUTES_SHOWN, dropUnknownSwapRoute, getIsSentByRouteAlone } from '../common/swap';
import { sendUpdateTokens, updateOffCatalogTokens } from '../common/tokens';

/**
 * Caches off-catalog token metadata from a transport sidecar (activity slice or wallet assets): the tokens missing from
 * the client cache, and the new price and image of those it holds (`updateOffCatalogTokens`)
 */
export async function ingestOffCatalogTokens(
  tokens: Record<string, TransportToken> | undefined,
  onUpdate?: OnApiUpdate,
) {
  if (!tokens) return;

  const walletTokens: ApiTokenWithMaybePrice[] = [];
  for (const token of Object.values(tokens)) {
    if (!isWalletChain(token.chain)) continue;
    walletTokens.push({
      name: token.name,
      symbol: token.symbol,
      tokenId: token.tokenId,
      decimals: token.decimals,
      chain: token.chain,
      ...(token.type !== undefined && { type: token.type }),
      ...(token.tokenAddress !== undefined && { tokenAddress: token.tokenAddress }),
      ...(token.image !== undefined && { image: token.image }),
      ...(token.codeHash !== undefined && { codeHash: token.codeHash }),
      priceUsd: token.priceUsd,
      percentChange24h: undefined,
    });
  }

  await updateOffCatalogTokens(walletTokens, onUpdate ? () => sendUpdateTokens(onUpdate) : undefined);
}

/**
 * A page that shows nothing although the history has more leaves no activity to ask for the next page before, so it
 * names where it ran out instead. The history goes on from there, for as long as each such page ran out further back.
 */
export async function readPastEmptyActivityPages(
  slice: TransportActivitySliceResult,
  toTimestamp: number | undefined,
  readPage: (toTimestamp: number) => Promise<TransportActivitySliceResult>,
) {
  let page = slice;
  let end = toTimestamp ?? Infinity;

  while (!page.activities.length && page.hasMore && page.nextToTimestamp !== undefined && page.nextToTimestamp < end) {
    end = page.nextToTimestamp;
    page = await readPage(end);
  }

  return page;
}

/**
 * Transport activities keep `nftAddress` and put NFT payloads in `nfts`. Classic still expects
 * `activity.nft` inline — restore it from the sidecar before the slice reaches the UI.
 * `tokenId` is the token whose history the slice is of, none for the main one.
 */
export function applyActivitySidecars(
  slice: TransportActivitySliceResult,
  tokenId?: string,
): Pick<TransportActivitySliceResult, 'activities' | 'hasMore'> {
  const activities = ARE_SWAP_ROUTES_SHOWN ? slice.activities : omitRowsBroughtByRoutes(slice, tokenId);

  return {
    activities: restoreActivities(activities, slice.nfts),
    hasMore: slice.hasMore,
  };
}

/**
 * The page as it is without swap routes, for an app that does not know them. The backend puts the row of a route on the
 * page of every token the route passes through, and on any page with a later hop, though the row may be hours older than
 * the page. That app lists a page as it comes and asks for the next one from the last row, so it would skip whatever lies
 * between the page and such a row. The page of the row's own time brings it, except after the last page, which has it.
 */
function omitRowsBroughtByRoutes({ activities, hasMore }: TransportActivitySliceResult, tokenId?: string) {
  const pageActivities = tokenId
    ? activities.filter((activity) => activity.kind !== 'swap' || !getIsPassedByRoute(activity, tokenId))
    : activities;
  if (!hasMore) return pageActivities;

  const pageRows = pageActivities.filter((activity) => !getMayComeWithHop(activity));
  // A later hop is a row of the page too, so with no such row every route is here by its own time
  if (!pageRows.length) return pageActivities;

  const pageStart = Math.min(...pageRows.map(({ timestamp }) => timestamp));

  return pageActivities.filter((activity) => !getMayComeWithHop(activity) || activity.timestamp >= pageStart);
}

/** Whether a later hop may be all that brings the row of a route to a page: it hides no activity of the page itself */
function getMayComeWithHop(activity: ApiActivity) {
  return activity.kind === 'swap' && Boolean(getShownRoute(activity))
    && !((activity.extra?.reconciliation?.sourceActionIds.length ?? 0) > 1);
}

/**
 * Gives the activities what the wallet adds to those it reads from the chains itself: the NFT inline, then the
 * metadata, which tells a scam by the NFT, the comment, the counterparty and the `isScam` of the backend
 */
function restoreActivities(
  activities: readonly ApiActivity[],
  nfts: Record<string, ApiNft> | undefined,
): ApiActivity[] {
  return activities
    .filter((activity) => ARE_SWAP_ROUTES_SHOWN || activity.kind !== 'swap' || !getIsSentByRouteAlone(activity))
    .map((activity) => updateActivityMetadata(restoreActivityNft(dropUnknownSwapRoute(activity), nfts)));
}

function restoreActivityNft(activity: ApiActivity, nfts: Record<string, ApiNft> | undefined): ApiActivity {
  if (activity.kind !== 'transaction' || activity.nft) return activity;
  const address = activity.nftAddress;
  if (!address) return activity;
  const nft = nfts?.[address];
  if (!nft) return activity;
  return { ...activity, nft } satisfies ApiTransactionActivity;
}

function isWalletChain(chain: string): chain is ApiChain {
  return getSupportedChains().includes(chain as ApiChain);
}

/**
 * Applies a `balances` push: its off-catalog tokens are cached first, so the balances never reference a token the
 * app has no metadata for. The app update takes its type from here and only the balances from the push. The tokens are
 * the whole app's, and the balances are not applied once `getIsStopped` tells the subscription is gone.
 */
export async function applyBalancesPush(
  { accountId, chain, balances, tokens }: BackendTransportPushEventMap['balances'],
  onUpdate: OnApiUpdate,
  getIsStopped: () => boolean,
) {
  await ingestOffCatalogTokens(tokens, onUpdate);
  if (getIsStopped()) return;

  onUpdate({ type: 'updateBalances', accountId, chain, balances });
}

/** Applies an `activities` push the way a slice is applied: tokens cached, activities restored */
export async function applyActivitiesPush(
  { accountId, chain, activities, pendingActivities, tokens, nfts }: BackendTransportPushEventMap['activities'],
  onUpdate: OnApiUpdate,
  getIsStopped: () => boolean,
) {
  await ingestOffCatalogTokens(tokens, onUpdate);
  if (getIsStopped()) return;

  onUpdate({
    type: 'newActivities',
    accountId,
    ...(chain && { chain }),
    activities: restoreActivities(activities, nfts),
    ...(pendingActivities && {
      pendingActivities: restoreActivities(pendingActivities, nfts),
    }),
  });
}
