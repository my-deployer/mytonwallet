import type { ApiYearRecap } from '../../../api/types';

const MOST_SWAPS = 100;
const MANY_SWAPS = 10;
const MOST_STAKING_PROFIT = 500;
const MANY_STAKING_PROFIT = 50;
const MOST_STARS = 10_000;
const MANY_STARS = 100;
const MANY_GIFTS = 5;
/** The largest share of the wallets that is still called the top */
const TOP_SHARE_LIMIT = 0.1;
/** The smallest share that a caption names */
const SMALLEST_TOP_SHARE = 0.01;

/** The text of a caption by its key. `topShare` is the share that a "Top N%" caption names, as a fraction. */
export interface YearRecapCaption {
  key: string;
  topShare?: number;
}

// What the pages say about their numbers. A result among the top of all wallets says so, and any other one is told by
// how large it is. The counts of a partial recap are lower bounds, so nothing is said of them that holds for an exact
// count only.

export function getSwapsCaption({ swapCount, isPartial, topShares }: ApiYearRecap): YearRecapCaption {
  const volumeShare = topShares?.swapVolume ?? 1;
  const countShare = topShares?.swapCount ?? 1;
  // The better of the two places, and the volume when they are the same
  const topCaption = volumeShare <= countShare
    ? getTopCaption(volumeShare, '$year_recap_swaps_title_top_volume')
    : getTopCaption(countShare, '$year_recap_swaps_title_top_count');
  if (topCaption) return topCaption;

  if (swapCount >= MOST_SWAPS) return { key: '$year_recap_swaps_title_most' };
  if (isPartial || swapCount >= MANY_SWAPS) return { key: '$year_recap_swaps_title_many' };

  return { key: swapCount === 1 ? '$year_recap_swaps_title_one' : '$year_recap_swaps_title_few' };
}

export function getTransfersCaption({ sentCount, receivedCount, isPartial }: ApiYearRecap): YearRecapCaption {
  // The transfers that the recap has not read could turn any of the other results around
  if (isPartial) return { key: '$year_recap_transfers_title_sent' };
  if (sentCount === 0) return { key: '$year_recap_transfers_title_only_received' };
  if (receivedCount === 0) return { key: '$year_recap_transfers_title_only_sent' };
  if (sentCount === receivedCount) return { key: '$year_recap_transfers_title_equal' };

  return {
    key: sentCount > receivedCount ? '$year_recap_transfers_title_sent' : '$year_recap_transfers_title_received',
  };
}

export function getStakingCaption({ topShares }: ApiYearRecap, stakingProfit: number): YearRecapCaption {
  const topCaption = getTopCaption(topShares?.stakingProfit, '$year_recap_staking_title_top');
  if (topCaption) return topCaption;

  if (stakingProfit >= MOST_STAKING_PROFIT) return { key: '$year_recap_staking_title_most' };

  return {
    key: stakingProfit >= MANY_STAKING_PROFIT ? '$year_recap_staking_title_many' : '$year_recap_staking_title_few',
  };
}

export function getStarsCaption({ boughtStarCount, topShares }: ApiYearRecap): YearRecapCaption {
  const topCaption = getTopCaption(topShares?.boughtStarCount, '$year_recap_stars_title_top');
  if (topCaption) return topCaption;

  if (boughtStarCount >= MOST_STARS) return { key: '$year_recap_stars_title_most' };

  return { key: boughtStarCount >= MANY_STARS ? '$year_recap_stars_title_many' : '$year_recap_stars_title_few' };
}

export function getGiftsCaption({ giftCount, isPartial, topShares }: ApiYearRecap): YearRecapCaption {
  const topCaption = getTopCaption(topShares?.giftCount, '$year_recap_gifts_title_top');
  if (topCaption) return topCaption;

  if (isPartial || giftCount >= MANY_GIFTS) return { key: '$year_recap_gifts_title_many' };

  return { key: giftCount === 1 ? '$year_recap_gifts_title_one' : '$year_recap_gifts_title_few' };
}

function getTopCaption(share: number | undefined, key: string): YearRecapCaption | undefined {
  if (share === undefined || share > TOP_SHARE_LIMIT) return undefined;

  return { key, topShare: Math.max(SMALLEST_TOP_SHARE, share) };
}
