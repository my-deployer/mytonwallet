import type { ApiAccountAny, ApiChain, ApiNetwork } from '../types';

import { BRILLIANT_API_BASE_URL, IS_EXPLORER } from '../../config';
import { parseAccountId } from '../../util/account';
import { getSupportedChains } from '../../util/chain';
import { classifyFetchFailure, fetchWithTimeout } from '../../util/fetch';
import { logDebugError } from '../../util/logs';
import { generateUuidV7 } from '../../util/random';
import { pause } from '../../util/schedulers';
import { MINUTE, SEC } from '../constants';
import { getBackendHeaders } from './backend';
import { getBackendHold } from './backendHold';

const REPORT_TIMEOUT = 15 * SEC;
// A report that fails goes again after each of these, then is dropped; it never outlives the app
const RETRY_DELAYS = [5 * SEC, 30 * SEC, 5 * MINUTE];
// The backend dates an older event by its arrival, so one a sleeping device kept would land on the wrong day
const MAX_EVENT_AGE = 10 * MINUTE;

export type WalletOrigin = 'created' | 'imported' | 'private_key' | 'hardware' | 'subwallet';
type SentEventType = 'transfer_sent' | 'stake_sent' | 'unstake_sent';

/** What the backend's usage analytics learn from the app alone: never an amount, a recipient or a key */
interface WalletEvent {
  eventType: 'wallet_added' | SentEventType;
  eventId: string;
  at: number;
  chain: string;
  address: string;
  origin?: WalletOrigin;
  token?: string;
  txHash?: string;
}

export function reportWalletAdded(network: ApiNetwork, account: ApiAccountAny, origin: WalletOrigin) {
  // An address the user only looks at is not theirs to report, whichever way it was added
  if (account.type === 'view') return;

  send(network, () => {
    const byChain: Partial<Record<ApiChain, unknown>> = account.byChain;
    const chain = getSupportedChains().find((supportedChain) => byChain[supportedChain]);
    const address = chain && account.byChain[chain]?.address;
    return address ? { eventType: 'wallet_added', chain, address, origin } : undefined;
  });
}

export function reportSent(
  eventType: SentEventType, accountId: string, chain: ApiChain, address: string, token: string, txHash?: string,
) {
  send(parseAccountId(accountId).network, () => (
    txHash ? { eventType, chain, address, token, txHash } : undefined
  ));
}

/** Sends what `build` returns in the background; the caller never waits for it and never sees it fail */
function send(network: ApiNetwork, build: () => Omit<WalletEvent, 'eventId' | 'at'> | undefined) {
  if (network !== 'mainnet' || IS_EXPLORER) return;
  try {
    const event = build();
    if (event) sendEvent({ ...event, eventId: generateUuidV7(), at: Date.now() });
  } catch (err) {
    logDebugError('walletEvents', err);
  }
}

function sendEvent(event: WalletEvent, attempt = 0) {
  if (Date.now() - event.at > MAX_EVENT_AGE) return;

  void postEvent(event).then((isDone) => {
    if (isDone || attempt >= RETRY_DELAYS.length) return;
    setTimeout(() => sendEvent(event, attempt + 1), RETRY_DELAYS[attempt]);
  });
}

/** Whether the event needs no other attempt: the backend took it, or refused it for good */
async function postEvent(event: WalletEvent) {
  await getBackendHold();
  try {
    const response = await fetchWithTimeout(
      `${BRILLIANT_API_BASE_URL}/analytics/wallet-events`,
      {
        method: 'POST',
        headers: { ...getBackendHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(event),
      },
      REPORT_TIMEOUT,
    );
    if (response.ok) {
      // The request timeout ends with the headers, and a body that never comes would hold the next attempt back
      const answer = await Promise.race([response.json() as Promise<{ isAccepted?: boolean }>, pause(REPORT_TIMEOUT)]);
      return answer?.isAccepted === true;
    }
    return classifyFetchFailure(response.status) === 'terminal';
  } catch (err) {
    logDebugError('walletEvents', err);
    return false;
  }
}
