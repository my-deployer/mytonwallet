import type { ApiTokenWithPrice, ApiYearRecap } from '../../../api/types';
import type { GlassTypesetter } from '../glass/typesetter';

import { getTranslation } from '../../../util/langProvider';
import { createSwapsArtwork } from '../artwork/swaps';
import { buildRecapPages } from './pages';

// jsdom has no canvas to draw it on
jest.mock('../artwork/swaps', () => ({ createSwapsArtwork: jest.fn() }));

const EMPTY_RECAP: ApiYearRecap = {
  year: 2026,
  swapCount: 0,
  topSwapTokenIds: [],
  sentCount: 0,
  receivedCount: 0,
  boughtStarCount: 0,
  giftCount: 0,
  balanceHistory: [],
};
const FULL_RECAP: ApiYearRecap = {
  year: 2026,
  swapCount: 142,
  topSwapTokenIds: ['ton:native'],
  sentCount: 35,
  receivedCount: 52,
  favoriteChain: 'ton',
  boughtStarCount: 2500,
  giftCount: 24,
  stakingProfit: '12.43',
  // August 17, 2026 in UTC
  peakBalance: { timestamp: 1786924800000, value: 7993.4 },
  balanceHistory: [[1767225600, 2900], [1786924800, 7993.4]],
};
const lang = Object.assign(getTranslation, { code: 'en' as const });

describe('buildRecapPages', () => {
  it('draws the swaps with the tokens that have loaded since the pages were built', () => {
    let tokensById: Record<string, ApiTokenWithPrice> = {};
    const [, swaps] = buildPages(FULL_RECAP, false, () => tokensById);
    tokensById = { 'ton:native': { name: 'Toncoin', symbol: 'TON' } as ApiTokenWithPrice };
    void swaps.createArtwork({} as GlassTypesetter);

    expect(jest.mocked(createSwapsArtwork).mock.calls[0][1].tokens).toMatchObject([{ initials: 'TO' }]);
  });

  it('shows a full year in the order of its pages, with a summary in the same order', () => {
    const pages = buildPages(FULL_RECAP);

    expect(pages.map(({ id }) => id)).toEqual([
      'intro', 'swaps', 'transfers', 'chain', 'staking', 'stars', 'gifts', 'peak', 'finale',
    ]);
    const { heading, results } = pages[pages.length - 1];
    expect(heading).toBe('Have a great 2027!\nMy 2026 in Numbers');
    expect(getLines(results)).toEqual([
      'Swaps: 142', 'Transfers: 87', 'Staking: 12.43', 'Stars: 2 500', 'Gifts: 24', 'Portfolio peak: $7 993',
    ]);
  });

  it('masks the amounts of the wallet and keeps the counts while the balance is hidden', () => {
    const pages = buildPages(FULL_RECAP, true);

    expect(getLines(pages[pages.length - 1].results)).toEqual([
      'Swaps: 142', 'Transfers: 87', 'Staking: ***', 'Stars: 2 500', 'Gifts: 24', 'Portfolio peak: ***',
    ]);
    expect(pages.find(({ id }) => id === 'staking')!.results).toEqual([{ title: 'Staking income', value: '***' }]);
    expect(pages.find(({ id }) => id === 'peak')!.results).toEqual([{ title: 'Portfolio peak', value: '***' }]);
    // What a screen reader reads of the pages has no amount either
    expect(JSON.stringify(pages)).not.toMatch(/12\.43|7[\s\u00a0\u202f]?993/);
  });

  it.each([
    ['0.000000001', '< 0.01'],
    ['0.0099', '< 0.01'],
    ['0.01', '0.01'],
    ['0.0149', '0.01'],
    ['0.0155', '0.02'],
    ['0.996', '1'],
    ['12.435', '12.44'],
    ['1234.5', '1 234.5'],
  ])('writes a staking income of %s as %s on its page and in the summary', (stakingProfit, value) => {
    const pages = buildPages({ stakingProfit });

    expect(getLines(pages.find(({ id }) => id === 'staking')!.results)).toEqual([`Staking income: ${value}`]);
    expect(getLines(pages[pages.length - 1].results)).toEqual([`Staking: ${value}`]);
  });

  it('leaves out the pages that the year has nothing for', () => {
    const pages = buildPages({ receivedCount: 3, favoriteChain: 'tron' });

    expect(pages.map(({ id }) => id)).toEqual(['intro', 'transfers', 'chain', 'finale']);
    expect(getLines(pages[pages.length - 1].results)).toEqual(['Transfers: 3']);
  });

  it.each([
    ['a peak without the history to draw', { peakBalance: FULL_RECAP.peakBalance }],
    ['a history without a peak', { balanceHistory: FULL_RECAP.balanceHistory }],
    ['a staking profit of zero', { stakingProfit: '0' }],
    ['an endless staking profit', { stakingProfit: 'Infinity' }],
  ] satisfies [string, Partial<ApiYearRecap>][])('has no page for %s', (_, recap) => {
    expect(buildPages(recap).map(({ id }) => id)).toEqual(['intro', 'finale']);
  });

  it('marks the counts of a partial recap as the least there can be', () => {
    const pages = buildPages({ ...FULL_RECAP, isPartial: true });

    expect(pages.flatMap(({ id, results }) => (id === 'finale' ? [] : getLines(results)))).toEqual([
      'Swaps: 142+',
      'Sent: 35+',
      'Received: 52+',
      'Favorite network: TON',
      'Staking income: 12.43',
      'Stars bought: 2 500+',
      'Gifts received: 24+',
      'Portfolio peak: $7 993',
    ]);
    expect(getLines(pages[pages.length - 1].results)).toContain('Transfers: 87+');
  });

  it.each([
    [{ swapCount: 1 }, 'Measured twice,\nswapped once'],
    [{ swapCount: 2 }, 'You\'re a careful\ntrader'],
    [{ swapCount: 9 }, 'You\'re a careful\ntrader'],
    [{ swapCount: 9, isPartial: true }, 'The only constant\nis change'],
    [{ swapCount: 10 }, 'The only constant\nis change'],
    [{ swapCount: 100 }, 'The circle of life,\nbut with coins!'],
    [{ receivedCount: 4 }, 'Came for a visit,\ndecided to stay'],
    [{ sentCount: 4 }, 'Santa has\nthe same stats!'],
    [{ sentCount: 4, receivedCount: 4 }, 'The year ended\nin a friendly tie!'],
    [{ sentCount: 5, receivedCount: 4 }, 'Coins need some\nfresh air, too'],
    [{ sentCount: 4, receivedCount: 5 }, 'That\'s the right\nstrategy!'],
    [{ sentCount: 4, receivedCount: 5, isPartial: true }, 'Coins need some\nfresh air, too'],
    [{ favoriteChain: 'solana' }, 'You chose it\nmost often'],
    [{ stakingProfit: '49.99' }, 'Better than\nnothing at all!'],
    [{ stakingProfit: '50' }, 'That should cover\nthe hot cocoa!'],
    [{ stakingProfit: '500' }, 'Doing nothing\ntakes real skill!'],
    [{ boughtStarCount: 99 }, 'A small constellation,\nbut all yours!'],
    [{ boughtStarCount: 100 }, 'This year the stars\naligned for you!'],
    [{ boughtStarCount: 10_000 }, 'More than you\'ll see\nin the night sky!'],
    [{ giftCount: 1 }, 'Gift of the year,\nno contest!'],
    [{ giftCount: 4 }, 'On first-name terms\nwith each of them'],
    [{ giftCount: 1, isPartial: true }, 'You can never have\ntoo many gifts!'],
    [{ giftCount: 5 }, 'You can never have\ntoo many gifts!'],
    [{
      peakBalance: FULL_RECAP.peakBalance, balanceHistory: FULL_RECAP.balanceHistory,
    }, 'You were richest\non August 17'],
    // A place among the top of all wallets goes before what the count says
    [{ swapCount: 1, topShares: { swapVolume: 0.03 } }, 'Top 3% of all\nby swap volume!'],
    [{ swapCount: 100, topShares: { swapCount: 0.05 } }, 'Top 5% of all\nby number of swaps!'],
    // The better of the two places of the swaps, and the volume when they are the same
    [{ swapCount: 12, topShares: { swapVolume: 0.1, swapCount: 0.02 } }, 'Top 2% of all\nby number of swaps!'],
    [{ swapCount: 12, topShares: { swapVolume: 0.05, swapCount: 0.05 } }, 'Top 5% of all\nby swap volume!'],
    // A share past a tenth is no top, and none is called less than one percent
    [{ swapCount: 12, topShares: { swapVolume: 0.11 } }, 'The only constant\nis change'],
    [{ swapCount: 12, topShares: { swapCount: 0.001 } }, 'Top 1% of all\nby number of swaps!'],
    [{ stakingProfit: '12', topShares: { stakingProfit: 0.1 } }, 'Top 10% of all\nby staking income!'],
    [{ boughtStarCount: 50, topShares: { boughtStarCount: 0.02 } }, 'Top 2% of all\nby stars bought!'],
    [{ giftCount: 1, topShares: { giftCount: 0.01 } }, 'Top 1% of all\nby gifts received!'],
    // The share of another result says nothing about this one
    [{ giftCount: 1, topShares: { swapCount: 0.01 } }, 'Gift of the year,\nno contest!'],
  ] satisfies [Partial<ApiYearRecap>, string][])('says of %j: %j', (recap, caption) => {
    const [, page] = buildPages(recap);

    expect(page).toMatchObject({ caption, pictureCaption: caption });
  });
});

function buildPages(
  recap: Partial<ApiYearRecap>,
  areAmountsHidden?: boolean,
  getTokensById: () => Record<string, ApiTokenWithPrice> = () => ({}),
) {
  return buildRecapPages({
    recap: { ...EMPTY_RECAP, ...recap }, baseCurrency: 'USD', addressByChain: {},
  }, getTokensById, lang, areAmountsHidden);
}

/** With plain spaces in place of the ones that keep a number on one line */
function getLines(results: { title: string; value: string }[]) {
  return results.map(({ title, value }) => `${title}: ${value.replace(/\s/g, ' ')}`);
}
