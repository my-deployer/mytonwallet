import type { ApiYearRecap } from '../api/types';
import type { Account, YearRecapEntry } from '../global/types';

import { getOrderedAccountChains } from './chain';

const DECEMBER = 11;
const FIRST_DECEMBER_DAY = 20;
const COUNT_KEYS = ['swapCount', 'sentCount', 'receivedCount', 'boughtStarCount', 'giftCount'] as const;

/**
 * The year to ask the backend for a recap of now by the device's date, if there is one: the app asks over the holidays,
 * from December 20 for the year that ends, through January for the one that has ended. The backend decides within
 * these days when the recaps are given out.
 */
export function getYearRecapYear(date = new Date()) {
  const year = date.getFullYear();
  if (date.getMonth() === DECEMBER && date.getDate() >= FIRST_DECEMBER_DAY) return year;
  if (date.getMonth() === 0) return year - 1;

  return undefined;
}

/**
 * The id of the banner that invites to the stories. Once the user closes the banner, the wallet keeps the id with the
 * banners it has closed, and a capsule opens the stories from then on.
 */
export function getYearRecapBannerId(year: number) {
  return `year-recap-banner-${year}`;
}

/** Whether the backend has sent the recap of the year with all that the app counts on */
export function getIsYearRecapValid(recap: ApiYearRecap | undefined, year: number): recap is ApiYearRecap {
  return recap?.year === year
    && Array.isArray(recap.topSwapTokenIds)
    && COUNT_KEYS.every((key) => Number.isFinite(recap[key]))
    && getIsBalanceValid(recap);
}

function getIsBalanceValid({ peakBalance, balanceHistory }: ApiYearRecap) {
  if (peakBalance && !Number.isFinite(peakBalance.value)) return false;

  return balanceHistory === undefined
    || (Array.isArray(balanceHistory)
      && balanceHistory.every((point) => Array.isArray(point) && Number.isFinite(point[1] ?? 0)));
}

export function getHasYearRecapOperations({ swapCount, sentCount, receivedCount }: ApiYearRecap) {
  return swapCount + sentCount + receivedCount > 0;
}

/** Whether the recap is of the wallet with these addresses, as an account id can come back for another wallet */
export function getIsYearRecapOfWallet(
  { addressByChain }: Pick<YearRecapEntry, 'addressByChain'>,
  byChain: Account['byChain'],
) {
  const chains = getOrderedAccountChains(byChain);

  return chains.length === Object.keys(addressByChain).length
    && chains.every((chain) => byChain[chain]!.address === addressByChain[chain]);
}
