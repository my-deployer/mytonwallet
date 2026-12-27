import type { LangCode } from '../../global/types';
import type {
  ApiAssetCorrelation,
  ApiChain,
  ApiMarketAsset,
  ApiMarketAssetsResponse,
  ApiMarketAssetsResponseWithTokenId,
} from '../types';

import { getIsSupportedChain } from '../../util/chain';
import { parseTokenId } from '../../util/tokenId';
import { getNativeToken } from '../../util/tokens';
import { correlateDailyReturns, getDailyReturns, MIN_MATCHED_DAYS } from '../common/assetCorrelations';
import { callBackendGet } from '../common/backend';
import { getSwapItemTokenId } from '../common/swap';
import { getBackendTransportSdk, isBackendTransportEnabled } from '../transport';
import { getWalletCardEffects } from './polling';
import { fetchPriceHistory } from './prices';

const MAX_CORRELATION_CANDIDATES = 10;

/** Compare only the requested market shortlist, using each token's own history. No wallet address is sent. */
export async function fetchCardAssetCorrelations(
  accountId: string, tokenId: string, candidateTokenIds: string[],
): Promise<ApiAssetCorrelation[]> {
  const canCompare = () => getWalletCardEffects(accountId).some(({ type }) => type === 'assetCorrelations');
  if (!canCompare()) return [];
  const ids = [...new Set(candidateTokenIds)].filter((id) => id !== tokenId).slice(0, MAX_CORRELATION_CANDIDATES);
  if (!ids.length) return [];

  const now = Date.now();
  async function loadReturns(id: string) {
    // A market listing can precede its cache entry. Only native charts use the symbol.
    const identity = parseTokenId(id);
    const fallback = identity && getIsSupportedChain(identity.chain)
      ? identity.address
        ? { chain: identity.chain, tokenAddress: identity.address, symbol: '' }
        : getNativeToken(identity.chain)
      : undefined;
    // A one-month chart can omit the baseline for the first of 30 completed days.
    const history = await fetchPriceHistory(id, '3M', 'USD', fallback);
    return getDailyReturns(history?.points ?? [], now);
  }

  const reference = await loadReturns(tokenId);
  if (reference.size < MIN_MATCHED_DAYS || !canCompare()) return [];
  const matches = await Promise.all(ids.map(async (id) => {
    try {
      const result = correlateDailyReturns(reference, await loadReturns(id));
      return result && result.correlation > 0 ? { tokenId: id, ...result } : undefined;
    } catch {
      // One unavailable chart does not invalidate the other comparisons.
      return undefined;
    }
  }));
  if (!canCompare()) return [];
  return matches.filter((match): match is ApiAssetCorrelation => Boolean(match))
    .sort((a, b) => b.correlation - a.correlation);
}

/**
 * The catalogue also covers chains only swaps and the CEX providers use, and a card for one of them
 * opens a token screen that cannot resolve. Dropping them here is what narrows `chain` to
 * `ApiChain`, and it covers every platform, since all three read the market through this method.
 */
function enrichMarketResponse(response: ApiMarketAssetsResponse): ApiMarketAssetsResponseWithTokenId {
  return {
    sections: response.sections
      .map((section) => ({
        ...section,
        assets: section.assets
          .filter((e): e is ApiMarketAsset & { chain: ApiChain } => getIsSupportedChain(e.chain))
          .map((e) => ({
            ...e,
            tokenId: getSwapItemTokenId(e.tokenId, e.chain),
          })),
      }))
      .filter((section) => section.assets.length > 0),
  };
}

export async function fetchMarketAssets(langCode?: LangCode): Promise<ApiMarketAssetsResponseWithTokenId | undefined> {
  const params = langCode ? { langCode } : undefined;
  const response = isBackendTransportEnabled()
    ? await getBackendTransportSdk('mainnet').getMarketData(params)
    : await callBackendGet<ApiMarketAssetsResponse>('/market/assets', params);

  return enrichMarketResponse(response);
}
