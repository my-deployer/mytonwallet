import type { GlobalState } from '../types';

import { IS_YEAR_RECAP_SUPPORTED } from '../../config';
import { parseAccountId } from '../../util/account';
import {
  getHasYearRecapOperations, getIsYearRecapOfWallet, getYearRecapBannerId, getYearRecapYear,
} from '../../util/yearRecap';
import { selectAccount, selectAccountSettings, selectAccountState } from './accounts';

/**
 * The account's counted year, which its banner and the card in Explore invite to, and the capsule in place of a closed
 * banner. A wallet that did nothing in the year is not invited.
 */
export function selectYearRecap(global: GlobalState, accountId: string) {
  if (!selectYearRecapYear(global, accountId)) return undefined;

  const entry = selectYearRecapEntry(global, accountId);
  return entry && getHasYearRecapOperations(entry.recap) ? entry : undefined;
}

/** Whether the backend is to be asked for the account's year: the account may have one, and this launch has none yet */
export function selectIsYearRecapNeeded(global: GlobalState, accountId: string) {
  if (!selectYearRecapYear(global, accountId)) return false;

  const entry = selectYearRecapEntry(global, accountId);

  return !entry || Boolean(entry.isFromLastLaunch);
}

/** The recap of the wallet that the account holds now */
export function selectYearRecapEntry(global: GlobalState, accountId: string) {
  const account = selectAccount(global, accountId);
  const entry = selectAccountState(global, accountId)?.yearRecap;

  return account && entry && entry.recap.year === getYearRecapYear() && getIsYearRecapOfWallet(entry, account.byChain)
    ? entry : undefined;
}

export function selectIsYearRecapBannerClosed(global: GlobalState, accountId: string) {
  const year = getYearRecapYear();
  const dismissedIds = selectAccountSettings(global, accountId)?.dismissedHomeBannerIds;

  return Boolean(year && dismissedIds?.includes(getYearRecapBannerId(year)));
}

/** The year that the account may have a recap of now */
function selectYearRecapYear(global: GlobalState, accountId: string) {
  if (!IS_YEAR_RECAP_SUPPORTED || !selectAccount(global, accountId)) return undefined;

  return parseAccountId(accountId).network === 'mainnet' ? getYearRecapYear() : undefined;
}
