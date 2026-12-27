import type { ApiChain } from './misc';
import type { ApiPortfolioHistoryList } from './portfolio';

/** What an account did over a calendar year in UTC, as the backend counted it ahead of the request */
export type ApiYearRecap = {
  year: number;
  swapCount: number;
  /** The tokens the account swapped most often, the most frequent first */
  topSwapTokenIds: string[];
  sentCount: number;
  receivedCount: number;
  /** The chain with the most of the swaps, transfers and Telegram Stars purchases counted here. Absent without any. */
  favoriteChain?: ApiChain;
  /** How many Telegram Stars the account paid for on Fragment. Those bought in the Telegram app do not go through a wallet. */
  boughtStarCount: number;
  /** How many Telegram gifts came to the account as NFTs: given, moved from Telegram or bought */
  giftCount: number;
  /** What TON staking has earned, in the chain's native token as a decimal string. Absent with no earnings. */
  stakingProfit?: string;
  /**
   * The share of the wallets with a result that have at least as much, from 0.01 to 0.1. A result that does not reach
   * the top tenth has no share.
   */
  topShares?: ApiYearRecapTopShares;
  /**
   * The highest daily net worth of the account in the year. `timestamp` is the start of the day in UTC, in
   * milliseconds. The backend does not count the balance of a year, so it is absent, and so is the page of the
   * portfolio's peak.
   */
  peakBalance?: { timestamp: number; value: number };
  /** The daily net worth `peakBalance` is taken from, as pairs of a Unix time in seconds and a value */
  balanceHistory?: ApiPortfolioHistoryList;
  /** A part of the history is not counted, as it is longer than the backend reads, so the counts are lower bounds */
  isPartial?: true;
};

export type ApiYearRecapTopShares = {
  swapVolume?: number;
  swapCount?: number;
  boughtStarCount?: number;
  giftCount?: number;
  stakingProfit?: number;
};

/** The backend's answer about the recap of an account */
export type ApiYearRecapAnswer =
  | { status: 'ready'; recap: ApiYearRecap }
  /** The recap is being counted. The backend sends a push once it is, and `retryAfterMs` says when to ask again. */
  | { status: 'pending'; retryAfterMs: number }
  /** There is no recap to show: they are not given out now, or the account has no token to prove its TON wallet with */
  | { status: 'disabled' };
