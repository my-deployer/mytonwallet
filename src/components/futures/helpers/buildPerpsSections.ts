import type {
  ApiPerpsAssetId, ApiPerpsLiveContext, ApiPerpsMarketAsset, ApiPerpsMarketSection, ApiToken,
} from '../../../api/types';
import type { PerpsCurrency } from '../../../global/types';
import type { LangFn } from '../../../util/langProvider';
import type { MarketSection, MarketToken } from '../../market/helpers/buildMarketSections';

import { areDeepEqual } from '../../../util/areDeepEqual';
import { formatPerpsPrice, getPerpsAssetName } from './formatPerps';

export const MOVERS_SECTION_ID = 'movers';
export const POSITIONS_SECTION_ID = 'positions';
export const POSITIONS_PREVIEW_LIMIT = 5;
export const ACTIVITY_SECTION_ID = 'activity';

const MOVERS_TITLE_KEY = 'Today\'s Movers';

/** A section of the catalogue, unlike the full lists of positions and of activity */
export function getIsMarketSection(sectionId: string) {
  return sectionId !== POSITIONS_SECTION_ID && sectionId !== ACTIVITY_SECTION_ID;
}

/**
 * Builds the Futures showcase from the sections the backend curates. Delisted markets drop out, and a section left
 * without markets is skipped.
 */
export function buildPerpsSections(
  lang: LangFn,
  marketSections: ApiPerpsMarketSection[],
  currency: PerpsCurrency,
  liveContextById?: Record<ApiPerpsAssetId, ApiPerpsLiveContext>,
  isPortrait?: boolean,
): MarketSection[] {
  return marketSections
    .map(({
      id, title, layout, limit, desktopLimit, mobileLimit, hasMore, assets: sectionAssets,
    }) => {
      const isLargeHorizontalLayout = layout === 'largeHorizontal';
      const tokens = sectionAssets
        .filter(isListedAsset)
        .map((asset) => buildPerpsMarketToken(
          asset, currency, isLargeHorizontalLayout, liveContextById?.[asset.id],
        ));
      // Zero or a negative limit means no limit, as on iOS
      const backendLimit = (isPortrait ? mobileLimit : desktopLimit) ?? limit;
      const visibleLimit = backendLimit !== undefined && backendLimit > 0 ? backendLimit : undefined;

      return {
        id,
        // The backend sends the Movers section without a title
        title: title || (id === MOVERS_SECTION_ID ? lang(MOVERS_TITLE_KEY) : ''),
        layout,
        visibleLimit,
        hasMore: hasMore || (visibleLimit !== undefined && tokens.length > visibleLimit),
        tokens,
      };
    })
    .filter(({ tokens }) => tokens.length);
}

// The same catalogue asset can appear both in Movers and in a list. Only Movers draw its sparkline.
type CachedCard = { currency: PerpsCurrency; markPx: string; card: MarketToken };
const moverCards = new WeakMap<ApiPerpsMarketAsset, CachedCard>();
const listCards = new WeakMap<ApiPerpsMarketAsset, CachedCard>();

function buildPerpsMarketToken(
  asset: ApiPerpsMarketAsset, currency: PerpsCurrency, withSparkline: boolean, live?: ApiPerpsLiveContext,
): MarketToken {
  const cache = withSparkline ? moverCards : listCards;
  const previous = cache.get(asset);
  const { markPx, percentChange24h } = live ?? asset.context;
  const sparkline = withSparkline ? live?.sparkline ?? asset.sparkline : undefined;
  if (previous && previous.currency === currency && previous.markPx === markPx
    && previous.card.change === percentChange24h && areDeepEqual(previous.card.sparkline, sparkline)) {
    return previous.card;
  }

  const token = previous?.card.token ?? buildPerpsToken(asset);
  const card = {
    tokenId: asset.id,
    token,
    name: token.name,
    priceText: formatPerpsPrice(markPx, currency, asset.szDecimals),
    change: percentChange24h,
    withChainIcon: false,
    sparkline,
    tintColor: asset.tintColor,
  };
  cache.set(asset, { currency, markPx, card });
  return card;
}

// `TokenIcon` needs an `ApiToken`. The screens never format coin amounts with it, so `decimals` stays zero.
export function buildPerpsToken(asset: Pick<ApiPerpsMarketAsset, 'id' | 'symbol' | 'chain'>
  & Partial<Pick<ApiPerpsMarketAsset, 'displayName' | 'label' | 'keywords' | 'image'>>): ApiToken {
  return {
    tokenId: asset.id,
    name: getPerpsAssetName(asset),
    symbol: asset.symbol,
    chain: asset.chain,
    image: asset.image ?? undefined,
    label: asset.label,
    keywords: asset.keywords,
    decimals: 0,
  };
}

export function isListedAsset(asset: ApiPerpsMarketAsset) {
  return !asset.isDelisted;
}
