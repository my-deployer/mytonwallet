import type { YearRecapEntry } from '../../types';

import Deferred from '../../../util/Deferred';
import { mapValues } from '../../../util/iteratees';
import { pause } from '../../../util/schedulers';
import { getIsYearRecapOfWallet, getIsYearRecapValid, getYearRecapYear } from '../../../util/yearRecap';
import { callApi } from '../../../api';
import { addActionHandler, getGlobal, setGlobal } from '../../index';
import { updateAccountState } from '../../reducers';
import { selectAccount, selectCurrentAccountId, selectIsYearRecapNeeded } from '../../selectors';

/** The wallet's start and a walk through the wallets go first */
const FIRST_DELAY = 5000;
/** After a request that failed, and each failure makes the next delay longer */
const FAILURE_DELAY = 5000;
const DELAY_GROWTH = 4;
const LONGEST_DELAY = 10 * 60 * 1000;
/** The shortest wait before a recap that is being counted is asked about again. The backend counts one in seconds. */
const SHORTEST_PENDING_DELAY = 5 * 1000;

const loadingAccountIds = new Set<string>();
/**
 * The wallets that the backend gives no recap, until the app starts again: their addresses by the account id, which
 * can come back for another wallet
 */
const closedAddressesByAccountId = new Map<string, YearRecapEntry['addressByChain']>();
/** A new API worker never answers the requests sent to the one it replaces, so this settles for them */
let apiReplacement = new Deferred<undefined>();

addActionHandler('initApi', () => {
  apiReplacement.resolve(undefined);
  apiReplacement = new Deferred<undefined>();
});

// Asks the backend for the account's year ahead of the banner. The backend counts a recap ahead of the request, and
// all that the stories show comes in its one answer: nothing here reads what the wallet did. A recap that is not
// counted yet is counted after the request, and is asked about again while the wallet stays the current one.
addActionHandler('loadYearRecap', async (global, actions, { accountId }) => {
  if (loadingAccountIds.has(accountId)) return;

  loadingAccountIds.add(accountId);
  try {
    await loadYearRecap(accountId);
  } finally {
    loadingAccountIds.delete(accountId);
  }
});

/** Asks until the recap is counted, and tries again after a failure, while the account is the current one */
async function loadYearRecap(accountId: string) {
  let delay = FIRST_DELAY;
  let failureDelay = FAILURE_DELAY;

  while (true) {
    await pause(delay);

    const global = getGlobal();
    if (selectCurrentAccountId(global) !== accountId || !selectIsYearRecapNeeded(global, accountId)) return;

    const { byChain } = selectAccount(global, accountId)!;
    const closedAddressByChain = closedAddressesByAccountId.get(accountId);
    if (closedAddressByChain && getIsYearRecapOfWallet({ addressByChain: closedAddressByChain }, byChain)) return;

    const { baseCurrency } = global.settings;
    const addressByChain = mapValues(byChain, ({ address }) => address);
    const year = getYearRecapYear()!;
    const answer = await Promise.race([callApi('fetchYearRecap', accountId, year), apiReplacement.promise]);

    // The answer goes by the account id, which can hold another wallet by now. That wallet is asked about anew, and
    // no answer about the one before it is taken for its own.
    const account = selectAccount(getGlobal(), accountId);
    if (!account) return;
    if (!getIsYearRecapOfWallet({ addressByChain }, account.byChain)) {
      delay = FIRST_DELAY;
      failureDelay = FAILURE_DELAY;
      continue;
    }

    if (answer?.status === 'disabled') {
      closedAddressesByAccountId.set(accountId, addressByChain);
      setGlobal(updateAccountState(getGlobal(), accountId, { yearRecap: undefined }));
      return;
    }
    if (answer?.status === 'pending') {
      const { retryAfterMs } = answer;
      // A timer fires at once for a delay that is not a number or is over its limit
      delay = Math.min(
        Math.max(Number.isFinite(retryAfterMs) ? retryAfterMs : 0, SHORTEST_PENDING_DELAY), LONGEST_DELAY,
      );
      failureDelay = FAILURE_DELAY;
      continue;
    }
    // Home and Send read the recap from the state, so one that cannot be read would break them
    if (answer?.status !== 'ready' || !getIsYearRecapValid(answer.recap, year)) {
      delay = failureDelay;
      failureDelay = Math.min(failureDelay * DELAY_GROWTH, LONGEST_DELAY);
      continue;
    }

    setGlobal(updateAccountState(getGlobal(), accountId, {
      yearRecap: { recap: answer.recap, baseCurrency, addressByChain },
    }));
    return;
  }
}
