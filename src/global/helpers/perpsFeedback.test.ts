import '../../../tests/initFakeTimers';

import type { ApiPerpsOperation } from '../../api/types';
import type { GlobalState } from '../types';

import { getGlobal, setGlobal } from '../index';
import { INITIAL_STATE } from '../initialState';
import {
  finishPerpsFeedback, followPerpsAuthorization, followPerpsOperationEnd, startPerpsFeedback,
} from './perpsFeedback';

const ACCOUNT_ID = '0-mainnet';
const SUCCESS_TOAST: GlobalState['successToast'] = { id: 1, tone: 'blue', detail: '', assets: [] };

describe('the result toast of a Futures order', () => {
  it('shows for its full three seconds once the success toast over it leaves', async () => {
    setGlobal({ ...INITIAL_STATE, currentAccountId: ACCOUNT_ID, successToast: SUCCESS_TOAST });
    finishFilledOrder('covered');

    jest.advanceTimersByTime(6_000);
    expect(getGlobal().perps.feedback).toMatchObject({ operationId: 'covered', phase: 'done' });

    setGlobal({ ...getGlobal(), successToast: undefined });
    await flushGlobalCallbacks();
    jest.advanceTimersByTime(2_999);
    expect(getGlobal().perps.feedback).toMatchObject({ operationId: 'covered', phase: 'done' });
    jest.advanceTimersByTime(1);
    expect(getGlobal().perps.feedback).toBeUndefined();
  });

  it('shows nothing while the wallet is locked or its page is out of sight', () => {
    setGlobal({ ...INITIAL_STATE, currentAccountId: ACCOUNT_ID, isAppLockActive: true });
    finishFilledOrder('locked');
    expect(getGlobal().perps.feedback).toBeUndefined();

    setGlobal({ ...INITIAL_STATE, currentAccountId: ACCOUNT_ID });
    setIsPageHidden(true);
    try {
      finishFilledOrder('away');
      expect(getGlobal().perps.feedback).toBeUndefined();
    } finally {
      setIsPageHidden(false);
    }
  });

  it('shows for three seconds when nothing covers it', async () => {
    setGlobal({ ...INITIAL_STATE, currentAccountId: ACCOUNT_ID });
    finishFilledOrder('shown');
    await flushGlobalCallbacks();

    jest.advanceTimersByTime(2_999);
    expect(getGlobal().perps.feedback).toMatchObject({ operationId: 'shown', phase: 'done' });
    jest.advanceTimersByTime(1);
    expect(getGlobal().perps.feedback).toBeUndefined();
  });
});

describe('the toast of a Futures step waiting for the user', () => {
  it('tells once that a filled close waits for the user to confirm its withdrawal', () => {
    setGlobal({ ...INITIAL_STATE, currentAccountId: ACCOUNT_ID });
    const withdrawing = {
      id: 'payout', accountId: ACCOUNT_ID, kind: 'close', state: 'running', stage: 'withdrawal', orderId: 1,
      orderStatus: 'filled',
    } as ApiPerpsOperation;
    const waiting: ApiPerpsOperation = { ...withdrawing, state: 'partial' };

    followPerpsAuthorization(withdrawing, waiting);
    expect(getGlobal().perps.feedback).toMatchObject({ operationId: 'payout', phase: 'authorize' });

    setGlobal({ ...getGlobal(), perps: { ...getGlobal().perps, feedback: undefined } });
    followPerpsAuthorization(waiting, { ...waiting });
    expect(getGlobal().perps.feedback).toBeUndefined();
  });
});

describe('the toast of an order that ended while the app followed it', () => {
  const followToRejection = (id: string, fields: Partial<ApiPerpsOperation> = {}) => {
    const running = {
      id, accountId: ACCOUNT_ID, kind: 'open', state: 'running', stage: 'trade', ...fields,
    } as ApiPerpsOperation;
    followPerpsOperationEnd(running);
    followPerpsOperationEnd({ ...running, state: 'failed', stage: 'finished', error: 'PerpsOrderRejected' });
  };

  it('tells that the order failed', () => {
    setGlobal({ ...INITIAL_STATE, currentAccountId: ACCOUNT_ID });
    followToRejection('rejected');

    expect(getGlobal().perps.feedback).toMatchObject({ operationId: 'rejected', phase: 'failed' });
  });

  it('tells nothing of the order of a Futures route order, which that operation tells from its swap on', () => {
    setGlobal({ ...INITIAL_STATE, currentAccountId: ACCOUNT_ID });
    followToRejection('routed', { routeOperationId: 'route-order' });

    expect(getGlobal().perps.feedback).toBeUndefined();
  });
});

function finishFilledOrder(id: string) {
  const operation = { id, accountId: ACCOUNT_ID, kind: 'open', state: 'completed' } as ApiPerpsOperation;
  startPerpsFeedback(operation);
  finishPerpsFeedback(operation);
}

function setIsPageHidden(isHidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => isHidden });
  document.dispatchEvent(new Event('visibilitychange'));
}

// Global callbacks run at the end of the tick in which the global changes
async function flushGlobalCallbacks() {
  await Promise.resolve();
  await Promise.resolve();
}
