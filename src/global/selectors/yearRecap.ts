import type { GlobalState } from '../types';

import { IS_YEAR_RECAP_SUPPORTED } from '../../config';
import { parseAccountId } from '../../util/account';
import {
  getHasYearRecapOperations, getIsYearRecapOfWallet, getYearRecapBannerId, getYearRecapYear,
} from '../../util/yearRecap';
import { selectAccount, selectAccountSettings, selectAccountState } from './accounts';

/**
 * The account's counted year, whose stories are yet to be shown: a wallet that did nothing in the year is not invited,
 * and one that has seen its stories or turned the invitation down has no year to look back on any more
 */
export function selectYearRecap(global: GlobalState, accountId: string) {
  if (!selectYearRecapYear(global, accountId)) return undefined;

  const entry = selectYearRecapEntry(global, accountId);
  return entry && getHasYearRecapOperations(entry.recap) ? entry : undefined;
}

/**
 * Whether the backend is to be asked for the account's year: the account may be invited to it, and its year is not
 * here yet. A wallet whose stories have been shown asks no more.
 */
export function selectIsYearRecapNeeded(global: GlobalState, accountId: string) {
  if (!selectYearRecapYear(global, accountId)) return false;

  return !selectYearRecapEntry(global, accountId);
}

/** The recap of the wallet that the account holds now */
export function selectYearRecapEntry(global: GlobalState, accountId: string) {
  const account = selectAccount(global, accountId);
  const entry = selectAccountState(global, accountId)?.yearRecap;

  return account && entry && entry.recap.year === getYearRecapYear() && getIsYearRecapOfWallet(entry, account.byChain)
    ? entry : undefined;
}

/**
 * The year that the account may have a recap of now. The id of the recap's banner among the closed ones says that the
 * recap has been shown or turned down.
 */
function selectYearRecapYear(global: GlobalState, accountId: string) {
  const year = IS_YEAR_RECAP_SUPPORTED ? getYearRecapYear() : undefined;
  if (!year || !selectAccount(global, accountId) || parseAccountId(accountId).network !== 'mainnet') return undefined;

  const dismissedIds = selectAccountSettings(global, accountId)?.dismissedHomeBannerIds;
  return dismissedIds?.includes(getYearRecapBannerId(year)) ? undefined : year;
}
