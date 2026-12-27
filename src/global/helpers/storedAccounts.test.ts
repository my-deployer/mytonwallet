import type { Account, GlobalState } from '../types';

import { callApi } from '../../api';
import { enclave } from '../../enclave';
import { getGlobal, setGlobal } from '../index';
import { INITIAL_STATE } from '../initialState';
import { reconcileStoredAccounts } from './storedAccounts';

jest.mock('../../api', () => ({ callApi: jest.fn() }));
jest.mock('../../enclave', () => ({ enclave: { getSecretFingerprint: jest.fn() } }));
jest.mock('../../util/logs', () => ({ ...jest.requireActual('../../util/logs'), logDebugError: jest.fn() }));

const FIRST = '0-mainnet';
const SECOND = '1-mainnet';
const TESTNET = '0-testnet';
const LOSS_EVIDENCE_KEY = 'mywallet-idb-loss-evidence';

interface StoredAccount {
  type: Account['type'];
  byChain: Account['byChain'];
}

let storedById: Record<string, StoredAccount> | undefined;
let secretIds: string[];
let onSummary: NoneToVoidFunction | undefined;

beforeEach(() => {
  storedById = {};
  secretIds = [];
  onSummary = undefined;
  jest.mocked(callApi).mockImplementation(((name: string, id: string) => {
    if (!storedById) return Promise.resolve(undefined);
    if (name === 'fetchStoredAccountIds') {
      const accountIds = Object.keys(storedById);
      return Promise.resolve({
        accountIds, withoutSecretIds: accountIds.filter((accountId) => storedById![accountId].type !== 'mnemonic'),
      });
    }
    onSummary?.();
    return Promise.resolve(storedById[id] && { byChain: storedById[id].byChain });
  }) as unknown as typeof callApi);
  jest.mocked(enclave.getSecretFingerprint).mockImplementation((id) => (
    Promise.resolve(secretIds.includes(id) ? `fingerprint of ${id}` : undefined)
  ));
});

afterEach(() => localStorage.clear());

function wallet(ton: string, partial?: Partial<Account>): Account {
  return { type: 'mnemonic', title: `Wallet ${ton}`, byChain: { ton: { address: ton } }, ...partial };
}

function cache(byId: Record<string, Account>, currentAccountId = FIRST, partial?: Partial<GlobalState>) {
  const accountIds = Object.keys(byId);
  setGlobal({
    ...INITIAL_STATE,
    currentAccountId,
    accounts: { byId },
    byAccountId: Object.fromEntries(accountIds.map((id) => [id, { currentTokenId: `token of ${id}` }])),
    authTypes: ['password'],
    settings: {
      ...INITIAL_STATE.settings,
      isTestnet: currentAccountId.endsWith('testnet'),
      orderedAccountIds: accountIds,
      byAccountId: Object.fromEntries(accountIds.map((id) => [id, { alwaysHiddenItemIds: [id] }])),
    },
    ...partial,
  } as GlobalState);
}

const reconcile = () => reconcileStoredAccounts(Promise.resolve());
const readAddresses = () => Object.fromEntries(
  Object.entries(getGlobal().accounts!.byId).map(([id, { byChain }]) => [id, byChain.ton?.address]),
);

describe('an account that the SDK has removed', () => {
  it('leaves the other accounts as they were', async () => {
    cache({ [FIRST]: wallet('EQfirst'), [SECOND]: wallet('EQghost') });
    storedById = { [FIRST]: wallet('EQfirst') };
    secretIds = [FIRST];

    await reconcile();

    const { accounts, byAccountId, settings, currentAccountId } = getGlobal();
    expect(accounts!.byId).toEqual({ [FIRST]: wallet('EQfirst') });
    expect(byAccountId).toEqual({ [FIRST]: { currentTokenId: `token of ${FIRST}` } });
    expect(settings.byAccountId).toEqual({ [FIRST]: { alwaysHiddenItemIds: [FIRST] } });
    expect(settings.orderedAccountIds).toEqual([FIRST]);
    expect(currentAccountId).toBe(FIRST);
  });

  it.each([
    ['the same network first', { [TESTNET]: wallet('kQtest'), [FIRST]: wallet('EQfirst') }, FIRST, false],
    ['another network when it is the only one', { [TESTNET]: wallet('kQtest') }, TESTNET, true],
  ])('passes the selection to an account of %s', async (_, survivors, expectedId, isTestnet) => {
    cache({ ...survivors, [SECOND]: wallet('EQghost') }, SECOND);
    storedById = survivors;

    await reconcile();

    expect(getGlobal().currentAccountId).toBe(expectedId);
    expect(getGlobal().settings.isTestnet).toBe(isTestnet);
  });

  it('passes the selection to the first account in the order of the user', async () => {
    const survivors = { [FIRST]: wallet('EQfirst'), '2-mainnet': wallet('EQpreferred') };
    cache({ ...survivors, [SECOND]: wallet('EQghost') }, SECOND);
    const global = getGlobal();
    setGlobal({ ...global, settings: { ...global.settings, orderedAccountIds: ['2-mainnet', SECOND, FIRST] } });
    storedById = survivors;

    await reconcile();

    expect(getGlobal().currentAccountId).toBe('2-mainnet');
  });

  it('waits until an interrupted removal has finished with its secret', async () => {
    cache({ [FIRST]: wallet('EQfirst'), [SECOND]: wallet('EQghost') });
    storedById = { [FIRST]: wallet('EQfirst') };
    secretIds = [FIRST, SECOND];

    await reconcileStoredAccounts(new Promise((resolve) => {
      setTimeout(() => {
        secretIds = [FIRST];
        resolve();
      }, 0);
    }));

    expect(readAddresses()).toEqual({ [FIRST]: 'EQfirst' });
  });
});

describe('an account that may be lost rather than removed', () => {
  beforeEach(() => {
    cache({ [FIRST]: wallet('EQfirst'), [SECOND]: wallet('EQlost') });
    storedById = { [FIRST]: wallet('EQfirst') };
  });

  it.each<[string, NoneToVoidFunction]>([
    ['the SDK does not answer', () => {
      storedById = undefined;
    }],
    ['the SDK has no accounts', () => {
      storedById = {};
    }],
    ['the SDK has only unknown accounts', () => {
      storedById = { '5-mainnet': wallet('EQother') };
    }],
    ['a storage loss was recorded', () => {
      localStorage.setItem(LOSS_EVIDENCE_KEY, JSON.stringify({ at: 1 }));
    }],
    ['the Enclave keeps its secret', () => {
      secretIds = [SECOND];
    }],
    ['the Enclave cannot be read', () => {
      jest.mocked(enclave.getSecretFingerprint).mockRejectedValue(new Error('Closed'));
    }],
  ])('stays when %s', async (_, prepare) => {
    prepare();
    const before = getGlobal();

    await reconcile();

    expect(getGlobal()).toEqual(before);
  });
});

describe('an ID that the SDK has given to another wallet', () => {
  it.each([
    ['mnemonic', { ton: { address: 'EQnew' } }, 'My Wallet 2'],
    ['view', { ton: { address: 'EQnew' } }, 'Wallet 1'],
    ['hardware', { ton: { address: 'EQnew', ledgerIndex: 0 } }, 'Ledger #1'],
  ] as const)('shows the %s wallet of the SDK without the data of the old one', async (type, byChain, title) => {
    cache({ [FIRST]: wallet('EQfirst'), [SECOND]: wallet('EQold') }, SECOND);
    storedById = { [FIRST]: wallet('EQfirst'), [SECOND]: { type, byChain } };
    secretIds = [FIRST, SECOND];

    await reconcile();

    const { accounts, byAccountId, settings, currentAccountId } = getGlobal();
    expect(accounts!.byId[SECOND]).toEqual({ type, title, byChain });
    expect(byAccountId[SECOND]).toEqual(type === 'mnemonic' ? { isBackupRequired: true } : undefined);
    expect(settings.byAccountId[SECOND]).toBeUndefined();
    expect(currentAccountId).toBe(SECOND);
  });

  it('asks for recovery when the new wallet has lost its secret', async () => {
    cache({ [FIRST]: wallet('EQold') });
    storedById = { [FIRST]: wallet('EQnew') };

    await reconcile();

    expect(getGlobal().accounts!.byId[FIRST]).toMatchObject({
      byChain: { ton: { address: 'EQnew' } }, isRecoveryRequired: true,
    });
  });

  it('does not ask for recovery while the secrets are still outside the Enclave', async () => {
    cache({ [FIRST]: wallet('EQold') }, FIRST, { authTypes: undefined });
    storedById = { [FIRST]: wallet('EQnew') };

    await reconcile();

    expect(getGlobal().accounts!.byId[FIRST]).toEqual({
      type: 'mnemonic', title: 'My Wallet', byChain: { ton: { address: 'EQnew' } },
    });
  });
});

describe('wallets of one chain under the same ID', () => {
  it('are told apart when their chains differ', async () => {
    cache({ [FIRST]: wallet('EQold', { type: 'view' }) });
    storedById = { [FIRST]: { type: 'view', byChain: { tron: { address: 'Tnew' } } } };

    await reconcile();

    expect(getGlobal().accounts!.byId[FIRST].byChain).toEqual({ tron: { address: 'Tnew' } });
  });
});

it('drops an address that the SDK does not have', async () => {
  cache({ [FIRST]: wallet('EQsame', { byChain: { ton: { address: 'EQsame' }, tron: { address: 'Told' } } }) });
  storedById = { [FIRST]: wallet('EQsame') };

  await reconcile();

  expect(getGlobal().accounts!.byId[FIRST].byChain).toEqual({ ton: { address: 'EQsame' } });
});

it('keeps lost accounts after a new wallet is added to the empty SDK storage', async () => {
  const lost = { [FIRST]: wallet('EQlost', { type: 'view' }), [SECOND]: wallet('EQlost2', { type: 'view' }) };
  cache(lost);
  await reconcile();

  storedById = { [FIRST]: wallet('EQlost', { type: 'view' }) };
  await reconcile();

  expect(getGlobal().accounts!.byId).toEqual(lost);
});

it('does not wait forever for an Enclave that does not answer', async () => {
  jest.useFakeTimers();
  cache({ [FIRST]: wallet('EQfirst'), [SECOND]: wallet('EQghost') });
  storedById = { [FIRST]: wallet('EQfirst') };
  jest.mocked(enclave.getSecretFingerprint).mockReturnValue(new Promise(() => {}));

  const result = reconcileStoredAccounts(new Promise(() => {}));
  await jest.advanceTimersByTimeAsync(10_000);
  jest.useRealTimers();

  await expect(result).resolves.toBe(false);
  expect(readAddresses()).toEqual({ [FIRST]: 'EQfirst', [SECOND]: 'EQghost' });
});

it('takes a moved address from the SDK and keeps the rest of the wallet', async () => {
  const cached = wallet('EQsame', {
    byChain: { ton: { address: 'EQsame', domain: 'wallet.ton' }, tron: { address: 'Told' } },
  });
  cache({ [FIRST]: cached });
  storedById = {
    [FIRST]: wallet('EQsame', {
      byChain: { ton: { address: 'EQsame' }, tron: { address: 'Tnew' }, solana: { address: 'So' } },
    }),
  };

  await reconcile();

  const { accounts, byAccountId } = getGlobal();
  expect(accounts!.byId[FIRST]).toEqual({
    ...cached, byChain: { ton: { address: 'EQsame', domain: 'wallet.ton' }, tron: { address: 'Tnew' } },
  });
  expect(byAccountId[FIRST]).toEqual({ currentTokenId: `token of ${FIRST}` });
});

it.each(['view', 'mnemonic'] as const)('takes the type %s from the SDK and keeps the title', async (type) => {
  const cached = wallet('EQsame', { type: type === 'view' ? 'mnemonic' : 'view' });
  cache({ [FIRST]: cached });
  storedById = { [FIRST]: wallet('EQsame', { type }) };

  await reconcile();

  expect(getGlobal().accounts!.byId[FIRST]).toEqual({ ...cached, type });
});

it('keeps the chains that a wallet received while the SDK was answering', async () => {
  const upgraded = wallet('EQsame', {
    byChain: { ton: { address: 'EQsame' }, tron: { address: 'Tnew' }, solana: { address: 'So' } },
  });
  const old = wallet('EQsame', { byChain: { ton: { address: 'EQsame' }, tron: { address: 'Told' } } });
  cache({ [FIRST]: old });
  storedById = { [FIRST]: old };
  onSummary = () => {
    cache({ [FIRST]: upgraded });
  };

  await reconcile();

  expect(getGlobal().accounts!.byId[FIRST]).toEqual(upgraded);
});

it('does not touch a wallet added under the ID while the SDK was answering', async () => {
  cache({ [FIRST]: wallet('EQfirst'), [SECOND]: wallet('EQghost') });
  storedById = { [FIRST]: wallet('EQfirst') };
  onSummary = () => {
    cache({ [FIRST]: wallet('EQfirst'), [SECOND]: wallet('EQadded') });
  };

  await reconcile();

  expect(readAddresses()).toEqual({ [FIRST]: 'EQfirst', [SECOND]: 'EQadded' });
});

it('does not touch the temporary view account', async () => {
  cache({ [FIRST]: wallet('EQfirst'), [SECOND]: wallet('EQviewed', { type: 'view' }) }, FIRST, {
    currentTemporaryViewAccountId: SECOND,
  });
  storedById = { [FIRST]: wallet('EQfirst') };

  await reconcile();

  expect(readAddresses()).toEqual({ [FIRST]: 'EQfirst', [SECOND]: 'EQviewed' });
});
