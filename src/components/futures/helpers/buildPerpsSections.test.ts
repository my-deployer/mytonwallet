import type { ApiPerpsMarketAsset, ApiPerpsMarketSection } from '../../../api/types';
import type { PerpsCurrency } from '../../../global/types';
import type { LangFn } from '../../../util/langProvider';

import { buildPerpsSections, MOVERS_SECTION_ID } from './buildPerpsSections';

const lang = ((key: string) => key) as LangFn;
const USD: PerpsCurrency = { code: 'USD', rate: '1' };

const BTC = buildAsset({ id: 'hyperliquid:hl:BTC', symbol: 'BTC', displayName: 'Bitcoin' });
const ETH = buildAsset({ id: 'hyperliquid:hl:ETH', symbol: 'ETH' });
const SOL = buildAsset({ id: 'hyperliquid:hl:SOL', symbol: 'SOL', isDelisted: true });
const TSLA = buildAsset({ id: 'hyperliquid:xyz:TSLA', symbol: 'TSLA', dex: 'xyz' });

describe('buildPerpsSections', () => {
  it('keeps the backend sections in their order without delisted markets and empty sections', () => {
    const sections = buildPerpsSections(lang, [
      buildSection({ id: 'popular', layout: 'grid', assets: [ETH, SOL] }),
      buildSection({ id: 'stocks', layout: 'rows', assets: [TSLA] }),
      buildSection({ id: 'gone', layout: 'rows', assets: [SOL] }),
    ], USD);

    expect(sections.map(({ id }) => id)).toEqual(['popular', 'stocks']);
    expect(sections[0].tokens.map(({ tokenId }) => tokenId)).toEqual([ETH.id]);
  });

  it('keeps mover cards until their sparkline changes and omits the chart from the grid', () => {
    const section = buildSection({ id: MOVERS_SECTION_ID, title: '', layout: 'largeHorizontal', assets: [BTC] });
    const [movers, popular] = buildPerpsSections(lang, [
      section,
      buildSection({ id: 'popular', layout: 'grid', assets: [BTC] }),
    ], USD);

    expect(movers.title).toBe('Today\'s Movers');
    expect(movers.tokens[0].sparkline).toBe(BTC.sparkline);
    expect(popular.tokens[0].sparkline).toBeUndefined();

    const [unchanged] = buildPerpsSections(lang, [section], USD, {
      [BTC.id]: { ...BTC.context, sparkline: [1, 2, 3] },
    });
    expect(unchanged.tokens[0]).toBe(movers.tokens[0]);

    const [updated] = buildPerpsSections(lang, [section], USD, {
      [BTC.id]: { ...BTC.context, sparkline: [2, 3, 4] },
    });
    expect(updated.tokens[0].sparkline).toEqual([2, 3, 4]);
  });

  it('takes the preview size of the layout and offers See All when markets do not fit', () => {
    const section = buildSection({
      id: 'popular', layout: 'grid', assets: [BTC, ETH], mobileLimit: 1, desktopLimit: 2,
    });

    const [portrait] = buildPerpsSections(lang, [section], USD, undefined, true);
    const [landscape] = buildPerpsSections(lang, [section], USD, undefined, false);

    expect(portrait).toMatchObject({ visibleLimit: 1, hasMore: true });
    expect(landscape).toMatchObject({ visibleLimit: 2, hasMore: false });
  });

  it('shows nothing for an empty list of sections', () => {
    expect(buildPerpsSections(lang, [], USD)).toEqual([]);
  });

  it('names the market after its curated name and shows the change from the catalogue', () => {
    const [section] = buildPerpsSections(lang, [
      buildSection({ id: 'all', layout: 'rows', assets: [BTC, ETH] }),
    ], USD);

    expect(section.tokens.map(({ name }) => name)).toEqual(['Bitcoin', 'ETH']);
    expect(section.tokens[0].change).toBe(-1.5);
  });

  it('keeps unchanged cards when another market ticks and updates prices when the currency changes', () => {
    const sections = [buildSection({ id: 'popular', layout: 'grid', assets: [BTC, ETH] })];
    const [before] = buildPerpsSections(lang, sections, USD);
    const [after] = buildPerpsSections(lang, sections, USD, {
      [ETH.id]: { ...ETH.context, markPx: '120', percentChange24h: 20 },
    });

    expect(after.tokens[0]).toBe(before.tokens[0]);
    expect(after.tokens[1].change).toBe(20);
    const [converted] = buildPerpsSections(lang, sections, { code: 'RUB', rate: '80' });
    expect(converted.tokens[0].priceText).toBe('7\u202F880 ₽');
  });
});

function buildAsset({
  id, symbol, displayName, dex = '', isDelisted,
}: {
  id: string;
  symbol: string;
  displayName?: string;
  dex?: string;
  isDelisted?: boolean;
}): ApiPerpsMarketAsset {
  return {
    id,
    index: 0,
    name: dex ? `${dex}:${symbol}` : symbol,
    chain: 'hyperliquid',
    provider: 'hyperliquid',
    dex,
    symbol,
    displayName,
    // eslint-disable-next-line no-null/no-null
    image: null,
    szDecimals: 5,
    maxLeverage: 40,
    isDelisted,
    sparkline: [1, 2, 3],
    context: {
      percentChange24h: -1.5,
      funding: '0.0000125',
      openInterest: '1',
      prevDayPx: '100',
      dayNtlVlm: '1',
      premium: '0',
      oraclePx: '98.5',
      markPx: '98.5',
      // eslint-disable-next-line no-null/no-null
      midPx: null,
      // eslint-disable-next-line no-null/no-null
      impactPxs: null,
      dayBaseVlm: '1',
    },
  };
}

function buildSection(section: Pick<ApiPerpsMarketSection, 'id' | 'layout' | 'assets'>
  & Partial<Pick<ApiPerpsMarketSection, 'title' | 'mobileLimit' | 'desktopLimit'>>): ApiPerpsMarketSection {
  return { title: section.id, hasMore: false, ...section };
}
