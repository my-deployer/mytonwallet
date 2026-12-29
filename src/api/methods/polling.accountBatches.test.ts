import type { ApiAccountAny, OnApiUpdate } from '../types';

const mockSetupInactivePolling = jest.fn((_accountId: string, _account: ApiAccountAny, _onUpdate: OnApiUpdate) => (
  jest.fn()
));
const mockSetupTransportConnection = jest.fn((_accountId: string) => jest.fn());
const mockGetItem = jest.fn();

jest.mock('../../config', () => ({
  ...jest.requireActual('../../config'), NO_EXTRA_FEATURES: true,
}));
jest.mock('../chains', () => ({
  __esModule: true,
  default: { ton: { setupActivePolling: jest.fn(() => jest.fn()), setupInactivePolling: mockSetupInactivePolling } },
}));
jest.mock('../common/addresses', () => ({ tryUpdateKnownAddresses: jest.fn() }));
jest.mock('../common/backend', () => ({ callBackendGet: jest.fn(), callBackendPost: jest.fn() }));
jest.mock('../common/polling/utils', () => ({ pollingLoop: () => ({ poll: jest.fn(), stop: jest.fn() }) }));
jest.mock('../common/tokens', () => ({
  fetchNonBackendTokenDetails: jest.fn().mockResolvedValue([]), loadTokensCache: jest.fn(),
  pauseTokenUpdates: jest.fn(), resumeTokenUpdates: jest.fn(), sendUpdateTokens: jest.fn(),
  tokensPreload: { promise: Promise.resolve() }, updateTokens: jest.fn(), updateTokensFromBackend: jest.fn(),
}));
jest.mock('../storages', () => ({
  storage: {
    getItem: (...args: unknown[]) => mockGetItem(...args),
  },
}));
jest.mock('../transport', () => ({
  ...jest.requireActual('../transport'),
  setupTransportConnection: mockSetupTransportConnection,
  disconnectBackendTransport: jest.fn(),
}));
jest.mock('./preload', () => ({ resolveDataPreloadPromise: jest.fn() }));

/** An account of another batch has to stay active for as long before its batch is polled */
const BATCH_POLLING_DELAY = 3000;
/** The accounts the backend transport subscribes per connection */
const MAX_SUBSCRIBED_ACCOUNTS = 300;

const account: ApiAccountAny = {
  type: 'mnemonic',
  byChain: { ton: { address: 'EQwallet' } },
} as unknown as ApiAccountAny;

type Polling = typeof import('./polling');
let polling: Polling;
let heldTokens: typeof import('../common/heldTokens');
let storedAccounts: Record<string, ApiAccountAny>;

beforeEach(async () => {
  jest.useFakeTimers();
  jest.resetModules();
  jest.clearAllMocks();
  mockGetItem.mockImplementation((key: string) => Promise.resolve(key === 'accounts' ? storedAccounts : undefined));

  polling = await import('./polling');
  heldTokens = await import('../common/heldTokens');
  polling.initPolling(jest.fn());
});

afterEach(() => {
  jest.useRealTimers();
});

/** The ids of the mainnet accounts numbered `from` to `to`, both included */
function listAccountIds(from: number, to: number, step = 1) {
  const accountIds: string[] = [];
  for (let id = from; id <= to; id += step) accountIds.push(`${id}-mainnet`);
  return accountIds;
}

function storeAccounts(accountIds: string[]) {
  storedAccounts = Object.fromEntries(accountIds.map((accountId) => [accountId, account]));
}

/** Removes the account the way the wallet does: from the storage first, from the polling after */
async function removeAccount(accountId: string) {
  storeAccounts(without(Object.keys(storedAccounts), accountId));
  await polling.removePollingAccount(accountId);
}

/** Makes the next read of the storage last until the returned function is called */
function holdStorageRead() {
  let release: (() => void) | undefined;
  mockGetItem.mockImplementationOnce(() => new Promise((resolve) => {
    release = () => resolve(storedAccounts);
  }));
  return () => release?.();
}

/** Has a poller report that the account holds the token; every poller reports through the same callback */
function reportHeldToken(accountId: string, tokenId: string) {
  const [, , onUpdate] = mockSetupInactivePolling.mock.calls[0];
  onUpdate({ type: 'updateBalances', accountId, chain: 'ton', balances: { [tokenId]: 1n } });
}

/** The accounts whose polling was started and not stopped since, in the order of their numbers */
function getPolledAccountIds(setup: jest.Mock = mockSetupInactivePolling) {
  return setup.mock.calls
    .filter((_, index) => !(setup.mock.results[index].value as jest.Mock).mock.calls.length)
    .map(([accountId]) => accountId as string)
    .sort((accountId1, accountId2) => parseInt(accountId1, 10) - parseInt(accountId2, 10));
}

/** The most accounts that were subscribed to the backend transport at a time, the active one among them */
function getMostSubscribedAccounts() {
  const { calls, results, invocationCallOrder } = mockSetupTransportConnection.mock;
  const changes = calls.flatMap(([accountId], index) => {
    const [stoppedAt] = (results[index].value as jest.Mock).mock.invocationCallOrder;
    return [
      { accountId, at: invocationCallOrder[index], change: 1 },
      ...(stoppedAt === undefined ? [] : [{ accountId, at: stoppedAt, change: -1 }]),
    ];
  }).sort((change1, change2) => change1.at - change2.at);

  // The active and the inactive subscriptions of an account are one account to the backend
  const subscriptionCounts: Record<string, number> = {};
  let accountCount = 0;
  let mostAccounts = 0;
  for (const { accountId, change } of changes) {
    const countBefore = subscriptionCounts[accountId] ?? 0;
    subscriptionCounts[accountId] = countBefore + change;
    if (!countBefore) accountCount++;
    if (!subscriptionCounts[accountId]) accountCount--;
    mostAccounts = Math.max(mostAccounts, accountCount);
  }

  return mostAccounts;
}

function without(accountIds: string[], ...excludedAccountIds: string[]) {
  return accountIds.filter((accountId) => !excludedAccountIds.includes(accountId));
}

/** Opens the account and lets it stay active long enough for its batch to be polled */
async function settleInAccount(accountId: string) {
  await polling.setActivePollingAccount(accountId, {});
  await jest.advanceTimersByTimeAsync(BATCH_POLLING_DELAY);
}

describe('a wallet of 650 accounts, which makes batches of 300, 300 and 50', () => {
  const FIRST_BATCH = listAccountIds(0, 299);
  const SECOND_BATCH = listAccountIds(300, 599);
  const THIRD_BATCH = listAccountIds(600, 649);

  beforeEach(() => {
    storeAccounts(listAccountIds(0, 649));
  });

  it('polls only the batch of the active account once the app starts', async () => {
    await polling.setActivePollingAccount('0-mainnet', {});
    await jest.advanceTimersByTimeAsync(BATCH_POLLING_DELAY);

    expect(getPolledAccountIds()).toEqual(without(FIRST_BATCH, '0-mainnet'));
  });

  it('starts from the batch of the active account, whichever it is', async () => {
    await polling.setActivePollingAccount('305-mainnet', {});

    expect(getPolledAccountIds()).toEqual(without(SECOND_BATCH, '305-mainnet'));
  });

  it('polls the batch of an opened account in place of the batch left once the account has stayed active', async () => {
    await polling.setActivePollingAccount('0-mainnet', {});

    await polling.setActivePollingAccount('305-mainnet', {});
    await jest.advanceTimersByTimeAsync(BATCH_POLLING_DELAY - 1);

    // The account left is not polled: the opened one has taken its place
    expect(getPolledAccountIds()).toEqual(without(FIRST_BATCH, '0-mainnet'));

    await jest.advanceTimersByTimeAsync(1);

    expect(getPolledAccountIds()).toEqual(without(SECOND_BATCH, '305-mainnet'));
  });

  it('keeps the polled batch when the user only passes through an account of another one', async () => {
    await polling.setActivePollingAccount('0-mainnet', {});
    const startCountBefore = mockSetupInactivePolling.mock.calls.length;

    await polling.setActivePollingAccount('305-mainnet', {});
    await jest.advanceTimersByTimeAsync(BATCH_POLLING_DELAY - 1);
    await polling.setActivePollingAccount('5-mainnet', {});
    await jest.advanceTimersByTimeAsync(BATCH_POLLING_DELAY);

    expect(getPolledAccountIds()).toEqual(without(FIRST_BATCH, '5-mainnet'));
    // Only the account the user left for the other batch is polled anew
    expect(mockSetupInactivePolling.mock.calls.slice(startCountBefore).map(([accountId]) => accountId))
      .toEqual(['0-mainnet']);
  });

  it('waits for the last of the accounts the user passes through to stay active', async () => {
    await polling.setActivePollingAccount('0-mainnet', {});

    await polling.setActivePollingAccount('305-mainnet', {});
    await jest.advanceTimersByTimeAsync(BATCH_POLLING_DELAY - 1);
    await polling.setActivePollingAccount('605-mainnet', {});
    await jest.advanceTimersByTimeAsync(BATCH_POLLING_DELAY - 1);

    expect(getPolledAccountIds()).toEqual(without(FIRST_BATCH, '0-mainnet'));

    await jest.advanceTimersByTimeAsync(1);

    expect(getPolledAccountIds()).toEqual(without(THIRD_BATCH, '605-mainnet'));
  });

  it('starts the wait over when the user is back in an account whose wait ran out in a slow read', async () => {
    await polling.setActivePollingAccount('0-mainnet', {});
    await polling.setActivePollingAccount('305-mainnet', {});
    await jest.advanceTimersByTimeAsync(BATCH_POLLING_DELAY - 1);

    // The read of an added account is slow. While it lasts, the user leaves the account and comes back, and the wait of
    // the first stay runs out.
    const releaseRead = holdStorageRead();
    storeAccounts([...listAccountIds(0, 649), '650-mainnet']);
    polling.addPollingAccount('650-mainnet', account);
    const leaving = polling.setActivePollingAccount('8-mainnet', {});
    await jest.advanceTimersByTimeAsync(0);
    const comingBack = polling.setActivePollingAccount('305-mainnet', {});
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(1);
    releaseRead();
    await Promise.all([leaving, comingBack]);
    await jest.advanceTimersByTimeAsync(BATCH_POLLING_DELAY - 1);

    expect(getPolledAccountIds()).toEqual(without(FIRST_BATCH, '8-mainnet'));

    await jest.advanceTimersByTimeAsync(1);

    expect(getPolledAccountIds()).toEqual(without(SECOND_BATCH, '305-mainnet'));
  });

  it('polls the batch left anew when the user comes back to it', async () => {
    await polling.setActivePollingAccount('0-mainnet', {});
    await settleInAccount('305-mainnet');

    await settleInAccount('7-mainnet');

    expect(getPolledAccountIds()).toEqual(without(FIRST_BATCH, '7-mainnet'));
  });

  it('polls anew only the account left while the user moves within the polled batch', async () => {
    await polling.setActivePollingAccount('0-mainnet', {});
    const startCountBefore = mockSetupInactivePolling.mock.calls.length;

    await settleInAccount('7-mainnet');
    await settleInAccount('250-mainnet');

    expect(getPolledAccountIds()).toEqual(without(FIRST_BATCH, '250-mainnet'));
    expect(mockSetupInactivePolling.mock.calls.slice(startCountBefore).map(([accountId]) => accountId))
      .toEqual(['0-mainnet', '7-mainnet']);
  });

  it('polls an added account only when its batch is polled', async () => {
    await polling.setActivePollingAccount('0-mainnet', {});

    storeAccounts([...listAccountIds(0, 649), '650-mainnet']);
    polling.addPollingAccount('650-mainnet', account);
    await jest.advanceTimersByTimeAsync(0);

    expect(getPolledAccountIds()).toEqual(without(FIRST_BATCH, '0-mainnet'));

    await settleInAccount('605-mainnet');

    expect(getPolledAccountIds()).toEqual([...without(THIRD_BATCH, '605-mainnet'), '650-mainnet']);
  });

  it('subscribes the same accounts to the backend transport, and the active one', async () => {
    await polling.setIsTransportEnabled(true);
    await polling.setActivePollingAccount('0-mainnet', {});

    expect(getPolledAccountIds(mockSetupTransportConnection)).toEqual(FIRST_BATCH);

    await settleInAccount('605-mainnet');

    expect(getPolledAccountIds(mockSetupTransportConnection)).toEqual(THIRD_BATCH);
  });

  it('never subscribes more accounts to the backend transport than the backend takes', async () => {
    await polling.setIsTransportEnabled(true);
    await polling.setActivePollingAccount('0-mainnet', {});

    // Within the batch, through another batch and back, into another batch to stay, and back to stay
    await settleInAccount('7-mainnet');
    await polling.setActivePollingAccount('305-mainnet', {});
    await polling.setActivePollingAccount('605-mainnet', {});
    await settleInAccount('8-mainnet');
    await settleInAccount('599-mainnet');
    await settleInAccount('300-mainnet');
    await settleInAccount('299-mainnet');
    // A removal that moves an account into the polled batch, and one that moves the active account into another batch
    await removeAccount('5-mainnet');
    await settleInAccount('301-mainnet');
    await removeAccount('8-mainnet');

    expect(getMostSubscribedAccounts()).toBe(MAX_SUBSCRIBED_ACCOUNTS);
  });

  it('polls the account that moves into the polled batch when an account before it is removed', async () => {
    await polling.setActivePollingAccount('0-mainnet', {});

    await removeAccount('5-mainnet');

    expect(getPolledAccountIds()).toEqual([...without(FIRST_BATCH, '0-mainnet', '5-mainnet'), '300-mainnet']);
  });

  it('stops polling the account that moves out of the polled batch when an account before it is removed', async () => {
    await polling.setActivePollingAccount('305-mainnet', {});

    await removeAccount('5-mainnet');

    expect(getPolledAccountIds()).toEqual([...without(SECOND_BATCH, '300-mainnet', '305-mainnet'), '600-mainnet']);
  });

  it('polls the batch the active account moves into when an account before it is removed', async () => {
    await polling.setActivePollingAccount('300-mainnet', {});

    await removeAccount('5-mainnet');

    expect(getPolledAccountIds()).toEqual(without(FIRST_BATCH, '5-mainnet'));
  });

  it('does not poll the batch of a just opened account sooner because an account is removed', async () => {
    await polling.setActivePollingAccount('0-mainnet', {});
    await polling.setActivePollingAccount('305-mainnet', {});

    await removeAccount('5-mainnet');
    await jest.advanceTimersByTimeAsync(BATCH_POLLING_DELAY - 1);

    expect(getPolledAccountIds()).toEqual(without(FIRST_BATCH, '0-mainnet', '5-mainnet'));

    await jest.advanceTimersByTimeAsync(1);

    expect(getPolledAccountIds()).toEqual([...without(SECOND_BATCH, '300-mainnet', '305-mainnet'), '600-mainnet']);
  });

  it('keeps polling the batch whose active account is removed, until another account is opened', async () => {
    await polling.setActivePollingAccount('0-mainnet', {});

    await removeAccount('0-mainnet');

    expect(getPolledAccountIds()).toEqual(without(FIRST_BATCH, '0-mainnet'));

    await polling.setActivePollingAccount('1-mainnet', {});

    expect(getPolledAccountIds()).toEqual([...without(FIRST_BATCH, '0-mainnet', '1-mainnet'), '300-mainnet']);
  });

  it('keeps polling the batch when an account opened from it is removed before its own batch is polled', async () => {
    await polling.setActivePollingAccount('0-mainnet', {});
    const startCountBefore = mockSetupInactivePolling.mock.calls.length;
    await polling.setActivePollingAccount('305-mainnet', {});

    await removeAccount('305-mainnet');
    await jest.advanceTimersByTimeAsync(BATCH_POLLING_DELAY);

    expect(getPolledAccountIds()).toEqual(without(FIRST_BATCH, '0-mainnet'));

    await polling.setActivePollingAccount('0-mainnet', {});

    // The batch was polled all along, so coming back starts no polling anew
    expect(getPolledAccountIds()).toEqual(without(FIRST_BATCH, '0-mainnet'));
    expect(mockSetupInactivePolling.mock.calls.length).toBe(startCountBefore);
  });

  it('keeps the held tokens of the active account and of the polled batch only', async () => {
    await polling.setActivePollingAccount('0-mainnet', {});
    reportHeldToken('0-mainnet', 'token-of-0');
    reportHeldToken('7-mainnet', 'token-of-7');

    await settleInAccount('8-mainnet');

    expect(heldTokens.getHeldTokenIds()).toEqual(new Set(['token-of-0', 'token-of-7']));

    // Account 305 is only passed through, and account 605 stays active
    await polling.setActivePollingAccount('305-mainnet', {});
    reportHeldToken('305-mainnet', 'token-of-305');
    await settleInAccount('605-mainnet');
    reportHeldToken('605-mainnet', 'token-of-605');

    expect(heldTokens.getHeldTokenIds()).toEqual(new Set(['token-of-605']));
  });
});

it('polls every account of a wallet that a removal leaves with one batch', async () => {
  storeAccounts(listAccountIds(0, 300));
  await polling.setActivePollingAccount('300-mainnet', {});

  expect(getPolledAccountIds()).toEqual([]);

  await removeAccount('0-mainnet');

  expect(getPolledAccountIds()).toEqual(listAccountIds(1, 299));
});

it('polls every account of a wallet that has no more than one batch of them', async () => {
  storeAccounts(listAccountIds(0, 299));

  await polling.setActivePollingAccount('0-mainnet', {});

  expect(getPolledAccountIds()).toEqual(listAccountIds(1, 299));
});

it('polls an account added to a wallet of one batch', async () => {
  storeAccounts(listAccountIds(0, 149));
  await polling.setActivePollingAccount('0-mainnet', {});

  storeAccounts(listAccountIds(0, 150));
  polling.addPollingAccount('150-mainnet', account);
  await jest.advanceTimersByTimeAsync(0);

  expect(getPolledAccountIds()).toEqual(listAccountIds(1, 150));
});

it('makes the batches by the order of the accounts, whatever numbers their ids have', async () => {
  // 301 accounts numbered 0, 10, 20 and so on up to 3000: the first 300 of them end at 2990
  storeAccounts(listAccountIds(0, 3000, 10));

  await polling.setActivePollingAccount('0-mainnet', {});

  expect(getPolledAccountIds()).toEqual(listAccountIds(10, 2990, 10));
});

it('counts only the accounts of the network of the active account', async () => {
  // 301 mainnet accounts with even numbers from 0 to 600, and a testnet account after each of them
  const mainnetAccountIds = listAccountIds(0, 600, 2);
  storeAccounts(mainnetAccountIds.flatMap((accountId) => [accountId, `${parseInt(accountId, 10) + 1}-testnet`]));

  await polling.setActivePollingAccount('0-mainnet', {});

  expect(getPolledAccountIds()).toEqual(listAccountIds(2, 598, 2));
});
