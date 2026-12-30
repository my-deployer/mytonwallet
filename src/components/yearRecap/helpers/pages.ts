import type { ApiBaseCurrency, ApiTokenWithPrice, ApiYearRecap } from '../../../api/types';
import type { YearRecapEntry } from '../../../global/types';
import type { LangFn } from '../../../util/langProvider';
import type { SummaryRow } from '../artwork/finaleSummary';
import type { BoardFit, GlassArtwork } from '../glass/artwork';
import type { Vec2 } from '../glass/math';
import type { GlassTypesetter } from '../glass/typesetter';
import type { YearRecapCaption } from './captions';

import { Big } from '../../../lib/big.js';
import { getChainTitle, getIsSupportedChain } from '../../../util/chain';
import {
  applyThousandsGrouping, formatCurrency, formatCurrencyExact, formatNumber, formatPercent, getShortCurrencySymbol,
  roundCurrencyAmount,
} from '../../../util/formatNumber';
import { compact } from '../../../util/iteratees';
import { floor } from '../../../util/round';
import getChainNetworkIcon from '../../../util/swap/getChainNetworkIcon';
import { createChainArtwork } from '../artwork/chain';
import { createCoverArtwork } from '../artwork/cover';
import { createFinaleArtwork } from '../artwork/finale';
import { createGiftsArtwork } from '../artwork/gifts';
import { createPeakArtwork } from '../artwork/peak';
import { createStakingArtwork } from '../artwork/staking';
import { createStarsArtwork } from '../artwork/stars';
import { createSwapsArtwork } from '../artwork/swaps';
import { createTransfersArtwork } from '../artwork/transfers';
import {
  getGiftsCaption, getStakingCaption, getStarsCaption, getSwapsCaption, getTransfersCaption,
} from './captions';
import { loadAppLogo, loadPicture, loadTokenLogo } from './pictures';

import gramLogoUrl from '../../../assets/futures/stories/gram.svg';
import giftsMarkUrl from '../../../assets/yearRecap/gifts.svg';
import gramMarkUrl from '../../../assets/yearRecap/gramMark.svg';
import peakMarkUrl from '../../../assets/yearRecap/peak.svg';
import stakingMarkUrl from '../../../assets/yearRecap/staking.svg';
import swapsMarkUrl from '../../../assets/yearRecap/swaps.svg';
import telegramMarkUrl from '../../../assets/yearRecap/telegramMark.svg';
import starsMarkUrl from '../../../assets/yearRecap/telegramStarsMark.svg';
import transfersMarkUrl from '../../../assets/yearRecap/transfers.svg';

export type CreateArtwork = (typesetter: GlassTypesetter) => Promise<GlassArtwork>;

/** A page of the recap: an artwork that shows a result of the year, with a caption under it */
export interface RecapPage {
  id: 'intro' | 'swaps' | 'transfers' | 'chain' | 'staking' | 'stars' | 'gifts' | 'peak' | 'finale';
  /** What the artwork shows, for a screen reader and for a device that cannot draw it */
  heading?: string;
  results: RecapResult[];
  /** The last page has a button instead */
  caption?: string;
  createArtwork: CreateArtwork;
  /** How the artwork stands in its room on the page, where it fills the room without it */
  fit?: BoardFit;
  /** What stands under the artwork in the picture to share. Without it, the picture has the summary alone. */
  pictureCaption?: string;
  createPictureArtwork: CreateArtwork;
}

interface RecapResult {
  title: string;
  value: string;
}

/** A line of the summary on the last page */
interface SummaryLine extends RecapResult {
  badge: SummaryRow['badge'];
  markUrl: string;
  /** The mark of the value's unit, which stands before it */
  unitUrl?: string;
  unitHeight?: number;
}

type ResultPage = Pick<RecapPage, 'id' | 'results' | 'createArtwork'> & {
  caption: string;
  /** The page has no line in the summary without it */
  summary?: SummaryLine;
};

interface PageSource {
  recap: ApiYearRecap;
  baseCurrency: ApiBaseCurrency;
  /** The tokens can load after the pages, which get ready before the user opens them */
  getTokensById: () => Record<string, ApiTokenWithPrice>;
  lang: LangFn;
  areAmountsHidden: boolean;
}

const SWAP_TOKEN_LIMIT = 3;
const WHOLE_PERCENT = 100;
/** The room between the artwork and the page's texts and edges */
const COVER_FIT: BoardFit = { share: 0.93, lift: 0 };
const RESULT_FIT: BoardFit = { share: 0.88, lift: 14 };
/** The pixels of the logos on the flag, on the network's coin and on the last page's large coin */
const FLAG_LOGO_SIDE = 400;
const CHAIN_LOGO_SIDE = 512;
const COIN_LOGO_SIDE = 800;
/**
 * The last page and its picture to share: how large the coin over the summary is next to the title, the most of its size
 * the title has there, and how far under the board the summary can end. The page has no text there.
 */
const PAGE_SCALES = { coinScale: 0.855, titleScale: 0.575, summaryDrop: 44 };
const PICTURE_SCALES = { coinScale: 0.73, titleScale: 0.7, summaryDrop: 0 };
/** The star of Telegram fills less of its height than the other marks */
const STARS_UNIT_HEIGHT = 13;
const STAKING_INCOME_DECIMALS = 2;
const LEAST_STAKING_INCOME = 0.01;
const WORD_REGEX = /[\p{L}\p{N}]+/gu;
/** Stands for an amount while the balance is hidden, as elsewhere in the app */
const HIDDEN_AMOUNT = '***';

/**
 * The year of a wallet as stories: a cover, a page for each thing the wallet did and a greeting. A page the wallet has
 * nothing for is left out. While `areAmountsHidden`, as the balance on Home is, the pages and their pictures to share
 * show a mask for every amount of the wallet. The counts of what it did stay.
 */
export function buildRecapPages(
  { recap, baseCurrency }: YearRecapEntry,
  getTokensById: PageSource['getTokensById'],
  lang: LangFn,
  areAmountsHidden = false,
): RecapPage[] {
  const source: PageSource = {
    recap, baseCurrency, getTokensById, lang, areAmountsHidden,
  };
  const resultPages = compact([
    buildSwapsPage(source),
    buildTransfersPage(source),
    buildChainPage(source),
    buildStakingPage(source),
    buildStarsPage(source),
    buildGiftsPage(source),
    buildPeakPage(source),
  ]);

  return [
    buildIntroPage(source),
    ...resultPages.map(({ summary, ...page }): RecapPage => ({
      ...page,
      fit: RESULT_FIT,
      pictureCaption: page.caption,
      createPictureArtwork: page.createArtwork,
    })),
    buildFinalePage(source, compact(resultPages.map(({ summary }) => summary))),
  ];
}

function buildIntroPage({ recap, lang }: PageSource): RecapPage {
  const heading = lang('$year_recap_heading');
  const year = String(recap.year);
  const createArtwork: CreateArtwork = (typesetter) => createCoverArtwork(typesetter, { year, title: heading });

  return {
    id: 'intro',
    heading,
    results: [],
    caption: lang('$year_recap_cover_title'),
    createArtwork,
    fit: COVER_FIT,
    pictureCaption: lang('$year_recap_cover_picture_title'),
    createPictureArtwork: createArtwork,
  };
}

function buildSwapsPage({ recap, getTokensById, lang }: PageSource): ResultPage | undefined {
  const { swapCount, topSwapTokenIds, isPartial } = recap;
  if (!swapCount) return undefined;

  const title = lang('$year_recap_swaps');
  const value = formatCount(swapCount, isPartial);
  const getTokens = () => {
    const tokensById = getTokensById();

    return compact(topSwapTokenIds.map((tokenId) => tokensById[tokenId])).slice(0, SWAP_TOKEN_LIMIT);
  };

  return {
    id: 'swaps',
    results: [{ title, value }],
    caption: formatCaption(lang, getSwapsCaption(recap)),
    createArtwork: (typesetter) => createSwapsArtwork(typesetter, {
      title,
      count: swapCount,
      format: createCountFormat(swapCount, value),
      tokens: getTokens().map((token) => ({
        initials: getInitials(token.name || token.symbol),
        loadLogo: () => loadTokenLogo(token),
      })),
    }),
    summary: {
      title, value, badge: 'orange', markUrl: swapsMarkUrl,
    },
  };
}

function buildTransfersPage({ recap, lang }: PageSource): ResultPage | undefined {
  const { sentCount, receivedCount, isPartial } = recap;
  const count = sentCount + receivedCount;
  if (!count) return undefined;

  const [sentTitle, receivedTitle] = [lang('Sent'), lang('Received')];

  return {
    id: 'transfers',
    results: [
      { title: sentTitle, value: formatCount(sentCount, isPartial) },
      { title: receivedTitle, value: formatCount(receivedCount, isPartial) },
    ],
    caption: formatCaption(lang, getTransfersCaption(recap)),
    createArtwork: (typesetter) => createTransfersArtwork(typesetter, {
      sent: sentCount,
      received: receivedCount,
      sentTitle,
      receivedTitle,
      format: (current) => formatCount(current, isPartial),
    }),
    summary: {
      title: lang('$year_recap_transfers'),
      value: formatCount(count, isPartial),
      badge: 'red',
      markUrl: transfersMarkUrl,
    },
  };
}

function buildChainPage({ recap: { favoriteChain }, lang }: PageSource): ResultPage | undefined {
  if (!getIsSupportedChain(favoriteChain)) return undefined;

  const title = lang('$year_recap_favorite_chain');
  const name = getChainTitle(favoriteChain);

  return {
    id: 'chain',
    results: [{ title, value: name }],
    caption: lang('$year_recap_favorite_chain_title'),
    createArtwork: async (typesetter) => createChainArtwork(typesetter, {
      title, name, logo: await loadPicture(getChainNetworkIcon(favoriteChain), CHAIN_LOGO_SIDE),
    }),
  };
}

function buildStakingPage({ recap, lang, areAmountsHidden }: PageSource): ResultPage | undefined {
  const amount = Number(recap.stakingProfit ?? 0);
  if (!Number.isFinite(amount) || amount <= 0) return undefined;

  const title = lang('$year_recap_staking_income');
  // The mark of the token stands for its symbol
  const value = areAmountsHidden ? HIDDEN_AMOUNT : formatStakingIncome(amount);
  // The numbers on the way to an income below the least shown would all be zeros
  const isStill = areAmountsHidden || amount < LEAST_STAKING_INCOME;

  return {
    id: 'staking',
    results: [{ title, value }],
    caption: formatCaption(lang, getStakingCaption(recap, amount)),
    createArtwork: async (typesetter) => {
      const [unit, logo] = await Promise.all([loadPicture(gramMarkUrl), loadPicture(gramLogoUrl, CHAIN_LOGO_SIDE)]);

      return createStakingArtwork(typesetter, {
        title,
        amount,
        unit,
        logo,
        format: isStill ? () => value : createAmountFormat(amount, value, applyThousandsGrouping),
      });
    },
    summary: {
      title: lang('Staking'), value, badge: 'green', markUrl: stakingMarkUrl, unitUrl: gramMarkUrl,
    },
  };
}

function buildStarsPage({ recap, lang }: PageSource): ResultPage | undefined {
  const { boughtStarCount, isPartial } = recap;
  if (!boughtStarCount) return undefined;

  const title = lang('$year_recap_stars_bought');
  const value = formatCount(boughtStarCount, isPartial);

  return {
    id: 'stars',
    results: [{ title, value }],
    caption: formatCaption(lang, getStarsCaption(recap)),
    createArtwork: async (typesetter) => createStarsArtwork(typesetter, {
      title,
      count: boughtStarCount,
      unit: await loadPicture(starsMarkUrl),
      format: createCountFormat(boughtStarCount, value),
    }),
    summary: {
      title: lang('$year_recap_stars'),
      value,
      badge: 'yellow',
      markUrl: starsMarkUrl,
      unitUrl: starsMarkUrl,
      unitHeight: STARS_UNIT_HEIGHT,
    },
  };
}

function buildGiftsPage({ recap, lang }: PageSource): ResultPage | undefined {
  const { giftCount, isPartial } = recap;
  if (!giftCount) return undefined;

  const title = lang('$year_recap_gifts_received');
  const value = formatCount(giftCount, isPartial);

  return {
    id: 'gifts',
    results: [{ title, value }],
    caption: formatCaption(lang, getGiftsCaption(recap)),
    createArtwork: async (typesetter) => createGiftsArtwork(typesetter, {
      title,
      count: giftCount,
      unit: await loadPicture(telegramMarkUrl),
      format: createCountFormat(giftCount, value),
    }),
    summary: {
      title: lang('$year_recap_gifts'), value, badge: 'blue', markUrl: giftsMarkUrl, unitUrl: telegramMarkUrl,
    },
  };
}

function buildPeakPage({
  recap: { peakBalance, balanceHistory = [] }, baseCurrency, lang, areAmountsHidden,
}: PageSource): ResultPage | undefined {
  const points = buildBalancePoints(balanceHistory);
  if (!peakBalance || !points) return undefined;

  const title = lang('$year_recap_peak_portfolio');
  const symbol = getShortCurrencySymbol(baseCurrency);
  const { value: amount, fractionDigits } = roundCurrencyAmount(peakBalance.value, baseCurrency);
  const value = areAmountsHidden ? HIDDEN_AMOUNT : formatCurrency(amount, symbol, fractionDigits, undefined, true);

  return {
    id: 'peak',
    results: [{ title, value }],
    caption: lang('$year_recap_peak_title', formatPeakDay(peakBalance.timestamp, lang)),
    createArtwork: async (typesetter) => createPeakArtwork(typesetter, {
      points,
      title,
      amount: peakBalance.value,
      format: areAmountsHidden
        ? formatHiddenAmount
        : createAmountFormat(peakBalance.value, value, (current) => formatCurrencyExact(current, symbol)),
      logo: await loadAppLogo(FLAG_LOGO_SIDE),
    }),
    summary: {
      title, value, badge: 'purple', markUrl: peakMarkUrl,
    },
  };
}

function buildFinalePage({ recap, lang }: PageSource, summary: SummaryLine[]): RecapPage {
  const title = lang('$year_recap_finale_heading', String(recap.year + 1));
  const heading = lang('$year_recap_summary_heading', String(recap.year));

  const createArtworkOfScales = (scales: typeof PAGE_SCALES): CreateArtwork => async (typesetter) => {
    const [logo, ...rows] = await Promise.all([loadAppLogo(COIN_LOGO_SIDE), ...summary.map(loadSummaryRow)]);

    return createFinaleArtwork(typesetter, {
      title, logo, heading, rows, ...scales,
    });
  };

  return {
    id: 'finale',
    heading: `${title.replace('\n', ' ')}\n${heading}`,
    results: summary,
    createArtwork: createArtworkOfScales(PAGE_SCALES),
    createPictureArtwork: createArtworkOfScales(PICTURE_SCALES),
  };
}

async function loadSummaryRow({
  title, value, badge, markUrl, unitUrl, unitHeight,
}: SummaryLine): Promise<SummaryRow> {
  const [mark, unit] = await Promise.all([loadPicture(markUrl), unitUrl ? loadPicture(unitUrl) : undefined]);

  return {
    title, value, badge, mark, unit, unitHeight,
  };
}

/**
 * The balance over the year with time and share of the highest balance from 0 to 1, or nothing without a line to draw
 */
function buildBalancePoints(history: NonNullable<ApiYearRecap['balanceHistory']>) {
  const values = history.map(([, value]) => value ?? 0);
  const highest = Math.max(...values);
  if (values.length < 2 || highest <= 0) return undefined;

  return values.map((value, index): Vec2 => [index / (values.length - 1), Math.max(0, value / highest)]);
}

function getInitials(name: string) {
  const words = name.match(WORD_REGEX) ?? ['?'];
  const initials = words.length > 1
    ? words.slice(0, 2).map((word) => Array.from(word)[0])
    : Array.from(words[0]).slice(0, 2);

  return initials.join('').toUpperCase();
}

function formatCount(count: number, isPartial?: boolean) {
  return `${formatNumber(count, 0)}${isPartial ? '+' : ''}`;
}

/** Writes the numbers on the way to `count`, which itself reads as `value` */
function createCountFormat(count: number, value: string) {
  return (current: number) => (current === count ? value : formatCount(current));
}

/** Writes the numbers on the way to `amount`, which itself reads as `value`, all with as many decimals as it has */
function createAmountFormat(amount: number, value: string, format: (current: string) => string) {
  const decimals = value.match(/\.(\d+)/)?.[1].length ?? 0;

  return (current: number) => (current === amount ? value : format(floor(current, decimals).toFixed(decimals)));
}

/** An income to the hundredths at most, which is never written as zero */
function formatStakingIncome(amount: number) {
  if (amount < LEAST_STAKING_INCOME) return `< ${LEAST_STAKING_INCOME}`;

  return formatNumber(new Big(amount).round(STAKING_INCOME_DECIMALS, Big.roundHalfUp));
}

/** The amount does not count up while it is hidden */
function formatHiddenAmount() {
  return HIDDEN_AMOUNT;
}

function formatCaption(lang: LangFn, { key, topShare }: YearRecapCaption) {
  if (topShare === undefined) return lang(key);

  return lang(key, formatPercent(Math.round(topShare * WHOLE_PERCENT)));
}

function formatPeakDay(timestamp: number, lang: LangFn) {
  // The backend's days start at midnight UTC, which is still the day before to the west of it
  return new Date(timestamp).toLocaleDateString(lang.code, { day: 'numeric', month: 'long', timeZone: 'UTC' });
}
