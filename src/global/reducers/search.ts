import type { GlobalState } from '../types';

import { BROWSER_HISTORY_LIMIT } from '../../config';
import compareCodePoints from '../../util/compareCodePoints';
import { DAY } from '../../util/dateFormat';
import { filterValues, pickTruthy, unique } from '../../util/iteratees';
import { parseResultKey } from '../../util/search/resultKey';
import { selectCurrentAccountState } from '../selectors';
import { updateCurrentAccountState } from './misc';

const RECENT_IDS_LIMIT = 9;
const SEARCH_SELECTIONS_LIMIT = 100;
export const SEARCH_SELECTION_LIFETIME_MS = 30 * DAY;
const SEARCH_HISTORY_LIMIT = 10;

export function addRecentTokenId(global: GlobalState, tokenId: string) {
  return addRecentId(global, 'recentTokenIds', tokenId);
}

export function addRecentPerpsAssetId(global: GlobalState, assetId: string) {
  return addRecentId(global, 'recentPerpsAssetIds', assetId);
}

function addRecentId(global: GlobalState, key: 'recentTokenIds' | 'recentPerpsAssetIds', id: string) {
  const ids = selectCurrentAccountState(global)?.[key] ?? [];
  if (ids[0] === id) return global;

  return updateCurrentAccountState(global, { [key]: unique([id, ...ids]).slice(0, RECENT_IDS_LIMIT) });
}

export function addSearchSelection(global: GlobalState, resultKey: string, date: number) {
  const { searchSelections = {} } = selectCurrentAccountState(global) ?? {};
  const entries = Object.entries({ ...searchSelections, [resultKey]: [...(searchSelections[resultKey] ?? []), date] })
    .map(([key, dates]) => {
      const keptDates = dates.filter((keptDate) => date - keptDate < SEARCH_SELECTION_LIFETIME_MS);

      return { key, dates: keptDates, lastDate: Math.max(...keptDates) };
    })
    .filter(({ dates }) => dates.length)
    .sort((a, b) => b.lastDate - a.lastDate || compareCodePoints(parseResultKey(a.key).id, parseResultKey(b.key).id))
    .slice(0, SEARCH_SELECTIONS_LIMIT);

  return updateCurrentAccountState(global, {
    searchSelections: Object.fromEntries(entries.map(({ key, dates }) => [key, dates])),
  });
}

export function addSearchHistoryQuery(global: GlobalState, query: string, date: number) {
  const { searchHistory = [] } = selectCurrentAccountState(global) ?? {};
  const lowerCaseQuery = query.toLowerCase();

  // The same query in another case takes the place of the older one, so the history keeps how it was typed last
  return updateCurrentAccountState(global, {
    searchHistory: [
      { query, date },
      ...searchHistory.filter((entry) => entry.query.toLowerCase() !== lowerCaseQuery),
    ].slice(0, SEARCH_HISTORY_LIMIT),
  });
}

export function clearSearchHistory(global: GlobalState) {
  const { searchSelections } = selectCurrentAccountState(global) ?? {};

  return updateCurrentAccountState(global, {
    searchHistory: undefined,
    // The keys of these selections hold the text of the queries
    searchSelections: searchSelections && filterValues(
      searchSelections, (_, key) => parseResultKey(key).kind !== 'recentSearch',
    ),
  });
}

export function addSiteToBrowserHistory(global: GlobalState, url: string, date: number) {
  const { browserHistory = [], browserHistoryDatesByUrl = {} } = selectCurrentAccountState(global) ?? {};
  const newHistory = unique([url, ...browserHistory]).slice(0, BROWSER_HISTORY_LIMIT);

  // A site that leaves the history takes its date along, so the dates never outgrow the history
  return updateCurrentAccountState(global, {
    browserHistory: newHistory,
    browserHistoryDatesByUrl: { ...pickTruthy(browserHistoryDatesByUrl, newHistory), [url]: date },
  });
}
