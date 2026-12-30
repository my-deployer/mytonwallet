import type { ApiActivity, ApiTransactionActivity } from '../../types';

import { makeMockTransactionActivity } from '../../../../tests/mocks';
import { receivedActivities, sentActivities } from '../../common/activities/activityEvents';
import { MINUTE, SEC } from '../../constants';
import { setupSentActivityWatch } from './sentActivityWatch';

const ACCOUNT_ID = '0-testnet';
const TON = 'ton:native';

const makeSent = (externalMsgHashNorm: string, partial?: Partial<ApiTransactionActivity>) => (
  makeMockTransactionActivity({
    id: `${externalMsgHashNorm}:0:local`, tokenId: TON, externalMsgHashNorm, status: 'pendingTrusted', ...partial,
  })
);
const makeConfirmed = (externalMsgHashNorm: string) => (
  makeMockTransactionActivity({ tokenId: TON, externalMsgHashNorm, status: 'completed' })
);

describe('setupSentActivityWatch', () => {
  const readWallet = jest.fn();
  let stop: NoneToVoidFunction;
  let fillerCount = 0;

  beforeEach(() => {
    jest.useFakeTimers();
    readWallet.mockReset();
    stop = setupSentActivityWatch(ACCOUNT_ID, readWallet);
  });

  afterEach(() => {
    // Until neither a watch nor a remembered confirmation is left for the next test
    jest.advanceTimersByTime(10 * MINUTE);
    receivedActivities.runCallbacks(
      ACCOUNT_ID, Array.from({ length: 100 }, () => makeConfirmed(`filler-${fillerCount++}`)),
    );
    stop();
    jest.useRealTimers();
  });

  /** Lets the time pass, and returns the seconds at which the wallet was read */
  function collectReads(ms: number) {
    const readAt: number[] = [];
    readWallet.mockImplementation(() => readAt.push(elapsed / SEC));
    let elapsed = 0;
    for (; elapsed < ms;) {
      elapsed += SEC;
      jest.advanceTimersByTime(SEC);
    }
    return readAt;
  }

  it('reads the wallet a few times while the socket is silent, and gives up', () => {
    sentActivities.runCallbacks(ACCOUNT_ID, [makeSent('hash')]);

    expect(collectReads(10 * MINUTE)).toEqual([15, 30, 60, 120]);
  });

  it('reads nothing when the socket confirms in time', () => {
    sentActivities.runCallbacks(ACCOUNT_ID, [makeSent('hash')]);
    jest.advanceTimersByTime(5 * SEC);
    receivedActivities.runCallbacks(ACCOUNT_ID, [makeConfirmed('hash')]);

    expect(collectReads(10 * MINUTE)).toEqual([]);
  });

  it('stops once a read brings the confirmation', () => {
    sentActivities.runCallbacks(ACCOUNT_ID, [makeSent('hash')]);
    jest.advanceTimersByTime(15 * SEC);
    receivedActivities.runCallbacks(ACCOUNT_ID, [makeConfirmed('hash')]);

    expect(collectReads(10 * MINUTE)).toEqual([]);
  });

  it.each<[string, string, ApiActivity]>([
    ['another transaction', ACCOUNT_ID, makeConfirmed('another')],
    ['the transaction as a pending one', ACCOUNT_ID, makeSent('hash', { status: 'pending' })],
    ['the confirmation in another account', '1-testnet', makeConfirmed('hash')],
  ])('goes on reading after %s', (_, accountId, activity) => {
    sentActivities.runCallbacks(ACCOUNT_ID, [makeSent('hash')]);
    receivedActivities.runCallbacks(accountId, [activity]);

    expect(collectReads(10 * MINUTE)).toEqual([15, 30, 60, 120]);
  });

  it('reads the wallet once at a time for a batch, until its last transaction is confirmed', () => {
    sentActivities.runCallbacks(ACCOUNT_ID, [makeSent('first'), makeSent('second')]);
    jest.advanceTimersByTime(15 * SEC);
    expect(readWallet).toHaveBeenCalledTimes(1);

    receivedActivities.runCallbacks(ACCOUNT_ID, [makeConfirmed('first')]);
    jest.advanceTimersByTime(15 * SEC);
    expect(readWallet).toHaveBeenCalledTimes(2);

    receivedActivities.runCallbacks(ACCOUNT_ID, [makeConfirmed('second')]);
    expect(collectReads(10 * MINUTE)).toEqual([]);
  });

  it('reads no other wallet', () => {
    const readAnother = jest.fn();
    const stopAnother = setupSentActivityWatch('1-testnet', readAnother);
    sentActivities.runCallbacks('1-testnet', [makeSent('hash')]);

    expect(collectReads(10 * MINUTE)).toEqual([]);
    expect(readAnother).toHaveBeenCalledTimes(4);
    stopAnother();
  });

  it('goes on once the account is open again, and reads nothing meanwhile', () => {
    sentActivities.runCallbacks(ACCOUNT_ID, [makeSent('hash')]);
    stop();
    expect(collectReads(20 * SEC)).toEqual([]);

    stop = setupSentActivityWatch(ACCOUNT_ID, readWallet);
    expect(collectReads(10 * MINUTE)).toEqual([10, 40, 100]);
  });

  it('watches a transaction whose broadcast ends while another account is open', () => {
    stop();
    sentActivities.runCallbacks(ACCOUNT_ID, [makeSent('hash')]);
    sentActivities.runCallbacks(ACCOUNT_ID, [makeSent('confirmed-meanwhile')]);
    receivedActivities.runCallbacks(ACCOUNT_ID, [makeConfirmed('confirmed-meanwhile')]);

    stop = setupSentActivityWatch(ACCOUNT_ID, readWallet);
    expect(collectReads(10 * MINUTE)).toEqual([15, 30, 60, 120]);
  });

  it('does not watch a message confirmed before the app tells of its sending', () => {
    receivedActivities.runCallbacks(ACCOUNT_ID, [makeConfirmed('early')]);
    receivedActivities.runCallbacks('1-testnet', [makeConfirmed('of-the-recipient')]);
    sentActivities.runCallbacks(ACCOUNT_ID, [makeSent('early'), makeSent('of-the-recipient')]);
    jest.advanceTimersByTime(15 * SEC);

    expect(readWallet.mock.calls).toEqual([[['of-the-recipient']]]);
  });

  it('remembers the newest confirmations of a long history', () => {
    const history = Array.from({ length: 101 }, (_, i) => makeConfirmed(`old-${i}`));
    receivedActivities.runCallbacks(ACCOUNT_ID, history);
    sentActivities.runCallbacks(ACCOUNT_ID, [makeSent('old-0'), makeSent('old-100')]);
    jest.advanceTimersByTime(15 * SEC);

    expect(readWallet.mock.calls).toEqual([[['old-100']]]);
  });

  it('names the messages of the batch that are not confirmed yet', () => {
    sentActivities.runCallbacks(ACCOUNT_ID, [makeSent('first'), makeSent('second'), makeSent('third')]);
    receivedActivities.runCallbacks(ACCOUNT_ID, [makeConfirmed('second')]);
    jest.advanceTimersByTime(15 * SEC);
    expect(readWallet.mock.calls).toEqual([[['first', 'third']]]);

    receivedActivities.runCallbacks(ACCOUNT_ID, [makeConfirmed('first')]);
    jest.advanceTimersByTime(15 * SEC);
    expect(readWallet).toHaveBeenLastCalledWith(['third']);
  });

  it.each([
    ['of another chain', makeSent('hash', { tokenId: 'solana:native' })],
    ['a relayer sends under a hash of its own', makeSent('hash', { extra: { withW5Gasless: true } })],
    ['with no hash', makeSent('hash', { externalMsgHashNorm: undefined })],
  ])('does not watch a transaction %s', (_, activity) => {
    sentActivities.runCallbacks(ACCOUNT_ID, [activity]);

    expect(collectReads(10 * MINUTE)).toEqual([]);
  });
});
