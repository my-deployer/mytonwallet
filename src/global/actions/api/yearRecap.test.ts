import '../../../../tests/initFakeTimers';
import './yearRecap';

import type { ApiYearRecap, ApiYearRecapAnswer } from '../../../api/types';

import { HOUR, MINUTE, SECOND } from '../../../util/dateFormat';
import { getYearRecapBannerId } from '../../../util/yearRecap';
import { callApi } from '../../../api';
import { getActions, getGlobal, setGlobal } from '../../index';
import { INITIAL_STATE } from '../../initialState';
import { selectYearRecap } from '../../selectors';

jest.mock('../../../api', () => ({
  callApi: jest.fn(),
}));

const ACCOUNT_ID = '0-mainnet';
const OTHER_ACCOUNT_ID = '1-mainnet';
const RECAP = buildRecap();
const READY: ApiYearRecapAnswer = { status: 'ready', recap: RECAP };

describe('loadYearRecap', () => {
  beforeEach(() => {
    jest.setSystemTime(new Date(2026, 11, 25, 12));
    jest.mocked(callApi).mockReset();
    openWallet();
  });

  afterEach(async () => {
    // A load that still asks again would go on in the next test
    setGlobal({ ...getGlobal(), currentAccountId: undefined });
    await jest.advanceTimersByTimeAsync(HOUR);
  });

  it('asks the backend for the year of the current wallet, and nothing else', async () => {
    answer(READY);

    await load();

    expect(callApi).toHaveBeenCalledTimes(1);
    expect(callApi).toHaveBeenCalledWith('fetchYearRecap', ACCOUNT_ID, 2026);
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)?.recap).toEqual(RECAP);
  });

  it('asks once for a wallet opened several times in a row', async () => {
    answer(READY);
    getActions().loadYearRecap({ accountId: ACCOUNT_ID });

    await load();

    expect(countRecapRequests()).toBe(1);
  });

  it('does not ask about a wallet that the user has left', async () => {
    answer(READY);
    getActions().loadYearRecap({ accountId: ACCOUNT_ID });
    setGlobal({ ...getGlobal(), currentAccountId: OTHER_ACCOUNT_ID });

    await jest.advanceTimersByTimeAsync(MINUTE);

    expect(callApi).not.toHaveBeenCalled();
  });

  it('asks again when the backend says to, while it counts the recap', async () => {
    answer({ status: 'pending', retryAfterMs: 30 * SECOND });
    await load();
    expect(countRecapRequests()).toBe(1);
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)).toBeUndefined();

    await jest.advanceTimersByTimeAsync(29 * SECOND);
    expect(countRecapRequests()).toBe(1);

    answer(READY);
    await jest.advanceTimersByTimeAsync(SECOND);
    expect(countRecapRequests()).toBe(2);
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)?.recap.swapCount).toBe(3);
  });

  it('waits five seconds at least before it asks about a recap being counted again', async () => {
    answer({ status: 'pending', retryAfterMs: SECOND });
    await load();

    await jest.advanceTimersByTimeAsync(4 * SECOND);
    expect(countRecapRequests()).toBe(1);

    await jest.advanceTimersByTimeAsync(SECOND);
    expect(countRecapRequests()).toBe(2);
  });

  it('tries again after a failure, each time later', async () => {
    answer(undefined);
    await load();
    expect(countRecapRequests()).toBe(1);

    await jest.advanceTimersByTimeAsync(5 * SECOND);
    expect(countRecapRequests()).toBe(2);

    await jest.advanceTimersByTimeAsync(19 * SECOND);
    expect(countRecapRequests()).toBe(2);

    answer(READY);
    await jest.advanceTimersByTimeAsync(SECOND);
    expect(countRecapRequests()).toBe(3);
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)?.recap.swapCount).toBe(3);
  });

  it.each([
    ['nothing in it', {}],
    ['no recap', { status: 'ready' }],
    ['a recap with no counts', { status: 'ready', recap: { year: 2026 } }],
    ['no list for the balance of the year', { status: 'ready', recap: { ...RECAP, balanceHistory: {} } }],
    ['an unreadable day of the year', { status: 'ready', recap: { ...RECAP, balanceHistory: [0] } }],
    ['an unreadable balance of a day', { status: 'ready', recap: { ...RECAP, balanceHistory: [[0, 'bad']] } }],
    ['a highest balance with no value', { status: 'ready', recap: { ...RECAP, peakBalance: {} } }],
    ['a recap of another year', { status: 'ready', recap: { ...RECAP, year: 2025 } }],
    ['an unknown status', { status: 'counting' }],
  ])('takes an answer with %s for a failure and asks again', async (_, malformedAnswer) => {
    answer(malformedAnswer as unknown as ApiYearRecapAnswer);
    await load();
    expect(countRecapRequests()).toBe(1);
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)).toBeUndefined();

    answer(READY);
    await jest.advanceTimersByTimeAsync(5 * SECOND);
    expect(countRecapRequests()).toBe(2);
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)?.recap).toEqual(RECAP);
  });

  it.each([
    ['no delay', undefined],
    ['a delay that is not a number', 'soon'],
  ])('does not ask all the time about a recap being counted with %s', async (_, retryAfterMs) => {
    answer({ status: 'pending', retryAfterMs } as unknown as ApiYearRecapAnswer);
    await load();

    await jest.advanceTimersByTimeAsync(4 * SECOND);
    expect(countRecapRequests()).toBe(1);

    await jest.advanceTimersByTimeAsync(6 * SECOND);
    expect(countRecapRequests()).toBeGreaterThan(1);
  });

  it('asks about a recap being counted in ten minutes at most', async () => {
    answer({ status: 'pending', retryAfterMs: 2 ** 40 });
    await load();

    await jest.advanceTimersByTimeAsync(10 * MINUTE - SECOND);
    expect(countRecapRequests()).toBe(1);

    await jest.advanceTimersByTimeAsync(SECOND);
    expect(countRecapRequests()).toBe(2);
  });

  it('drops an answer about the wallet that had the account id before', async () => {
    answer(READY);
    jest.mocked(callApi).mockImplementationOnce(() => {
      openWallet('UQ-new-wallet');
      return Promise.resolve(READY);
    });
    await load();
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)).toBeUndefined();

    answer({ status: 'ready', recap: { ...RECAP, swapCount: 1 } });
    await jest.advanceTimersByTimeAsync(MINUTE);
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)?.recap.swapCount).toBe(1);
  });

  it('asks about the wallet that took the account id when a late answer gives the one before it no recap', async () => {
    jest.mocked(callApi).mockImplementationOnce(() => {
      openWallet('UQ-new-wallet');
      return Promise.resolve({ status: 'disabled' });
    });
    await load();
    expect(countRecapRequests()).toBe(1);

    answer(READY);
    await jest.advanceTimersByTimeAsync(MINUTE);

    expect(countRecapRequests()).toBe(2);
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)?.recap.swapCount).toBe(3);
  });

  it('asks for a wallet whose banner the user has closed, as its capsule opens the stories', async () => {
    answer(READY);
    setGlobal({
      ...getGlobal(),
      settings: {
        ...getGlobal().settings,
        byAccountId: { [ACCOUNT_ID]: { dismissedHomeBannerIds: [getYearRecapBannerId(2026)] } },
      },
    });

    await load();

    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)).toBeDefined();
  });

  it('asks once about a recap kept from the last launch, shows it meanwhile and then the new one', async () => {
    keepRecapFromLastLaunch();
    answer(READY);
    getActions().loadYearRecap({ accountId: ACCOUNT_ID });
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)?.recap.swapCount).toBe(1);

    await load();
    expect(countRecapRequests()).toBe(1);
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)?.recap).toEqual(RECAP);

    await load();
    expect(countRecapRequests()).toBe(1);
  });

  it.each<[string, ApiYearRecapAnswer | undefined]>([
    ['the request fails', undefined],
    ['the backend counts the recap anew', { status: 'pending', retryAfterMs: 5 * SECOND }],
  ])('keeps the recap from the last launch while %s', async (_, firstAnswer) => {
    keepRecapFromLastLaunch();
    answer(firstAnswer);
    await load();
    expect(countRecapRequests()).toBe(1);
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)?.recap.swapCount).toBe(1);

    answer(READY);
    await jest.advanceTimersByTimeAsync(5 * SECOND);
    expect(countRecapRequests()).toBe(2);
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)?.recap.swapCount).toBe(3);
  });

  it('takes away the recap kept from the last launch once the backend gives the wallet none', async () => {
    openWallet('UQ-wallet-with-a-withdrawn-recap');
    keepRecapFromLastLaunch('UQ-wallet-with-a-withdrawn-recap');
    answer({ status: 'disabled' });

    await load();
    expect(countRecapRequests()).toBe(1);
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)).toBeUndefined();

    await load();
    expect(countRecapRequests()).toBe(1);
  });

  // The last case of the account: it is asked about no more until the app starts again
  it('asks no more once the backend says it gives the wallet no recap', async () => {
    answer({ status: 'disabled' });
    await load();
    expect(countRecapRequests()).toBe(1);

    getActions().loadYearRecap({ accountId: ACCOUNT_ID });
    await jest.advanceTimersByTimeAsync(HOUR);

    expect(countRecapRequests()).toBe(1);
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)).toBeUndefined();
  });

  it('asks about another wallet that takes the account id of one the backend gives no recap', async () => {
    openWallet('UQ-wallet-with-no-recap');
    answer({ status: 'disabled' });
    await load();
    expect(countRecapRequests()).toBe(1);

    openWallet('UQ-next-wallet');
    answer(READY);
    await load();

    expect(countRecapRequests()).toBe(2);
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)?.recap.swapCount).toBe(3);
  });
});

function answer(recapAnswer: ApiYearRecapAnswer | undefined) {
  jest.mocked(callApi).mockResolvedValue(recapAnswer);
}

function countRecapRequests() {
  return jest.mocked(callApi).mock.calls.filter(([method]) => method === 'fetchYearRecap').length;
}

async function load() {
  getActions().loadYearRecap({ accountId: ACCOUNT_ID });
  await jest.advanceTimersByTimeAsync(5 * SECOND);
}

function openWallet(address = 'UQ-wallet') {
  setGlobal({
    ...INITIAL_STATE,
    currentAccountId: ACCOUNT_ID,
    accounts: { byId: {
      [ACCOUNT_ID]: { type: 'mnemonic', byChain: { ton: { address } } },
      [OTHER_ACCOUNT_ID]: { type: 'mnemonic', byChain: { ton: { address: 'UQ-other-wallet' } } },
    } },
    byAccountId: {},
  });
}

function keepRecapFromLastLaunch(address = 'UQ-wallet') {
  setGlobal({
    ...getGlobal(),
    byAccountId: { [ACCOUNT_ID]: { yearRecap: {
      recap: { ...RECAP, swapCount: 1 }, baseCurrency: 'USD', addressByChain: { ton: address }, isFromLastLaunch: true,
    } } },
  });
}

function buildRecap(): ApiYearRecap {
  return {
    year: 2026,
    swapCount: 3,
    topSwapTokenIds: [],
    sentCount: 2,
    receivedCount: 1,
    boughtStarCount: 0,
    giftCount: 0,
    stakingProfit: '12.43',
  };
}
