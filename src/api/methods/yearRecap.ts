import type { ApiYearRecapAnswer } from '../types';

import { IS_AIR_APP } from '../../config';
import { parseAccountId } from '../../util/account';
import { fetchStoredAccount } from '../common/accounts';
import { callBackendPost } from '../common/backend';
import { formatBackendAuthToken } from '../common/backendAuth';
import { ApiServerError } from '../errors';

/** What the backend answers a request it would refuse each time: one it cannot read, or the year of no recap */
const REFUSAL_STATUS_CODES = new Set([400, 404]);

/**
 * Asks the backend for the recap of the account's `year`. The backend counts recaps ahead of the request and reads no
 * history to answer, and all that a recap shows comes in this one answer. A recap it has not counted yet is counted
 * after this request, which also asks for a push to this device once it is.
 *
 * The backend proves the account by the token of its TON wallet. An account without one, such as a Ledger or a view
 * account, has no recap, and neither has an account whose request the backend refuses for what it asks. Any other
 * failure is thrown, for the caller to ask again.
 */
export async function fetchYearRecap(accountId: string, year: number): Promise<ApiYearRecapAnswer> {
  if (parseAccountId(accountId).network !== 'mainnet') return { status: 'disabled' };

  const account = await fetchStoredAccount(accountId);
  const authToken = account.byChain.ton && formatBackendAuthToken(account.byChain.ton);
  if (!authToken) return { status: 'disabled' };

  const byChain: Record<string, { address: string }> = {};
  for (const [chain, wallet] of Object.entries(account.byChain)) {
    if (wallet) byChain[chain] = { address: wallet.address };
  }

  try {
    return await callBackendPost<ApiYearRecapAnswer>(`/year-recap/${year}`, {
      byChain,
      // A push can reach only the native apps, so the web app asks again by itself
      shouldNotify: IS_AIR_APP,
      // Lifts the limit of one wallet per device, which is for the versions whose stories open with no tap
      isOpenedByTap: true,
    }, { authToken });
  } catch (err) {
    if (err instanceof ApiServerError && REFUSAL_STATUS_CODES.has(err.statusCode!)) return { status: 'disabled' };

    throw err;
  }
}
