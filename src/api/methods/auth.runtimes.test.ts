import type { Storage } from '../storages/types';

jest.mock('../../config', () => ({
  ...jest.requireActual('../../config'), IS_EXTENSION: false, IS_GRAMWALLET: false, IS_HEADLESS: true,
}));
jest.mock('../storages/extension', () => ({ __esModule: true, default: {} }));
jest.mock('../chains', () => ({ __esModule: true, default: {} }));
jest.mock('../chains/ton', () => ({}));
jest.mock('../common/mnemonic', () => ({}));
jest.mock('idb-keyval', () => ({
  createStore: jest.fn(),
  keys: jest.fn().mockRejectedValue(new ReferenceError('indexedDB is not defined')),
}));
jest.mock('../common/tokens', () => ({ sendUpdateTokens: jest.fn() }));
jest.mock('../common/walletEvents', () => ({ reportWalletAdded: jest.fn() }));
jest.mock('../db', () => ({ tokenRepository: { clear: jest.fn() } }));
jest.mock('../environment', () => ({ getEnvironment: () => ({ isDappSupported: true }) }));
jest.mock('./agentV2Lifecycle', () => ({ resetAgentV2: jest.fn() }));
jest.mock('./dapps', () => ({
  removeAccountDapps: jest.fn().mockResolvedValue(undefined),
  removeNetworkDapps: jest.fn().mockResolvedValue(undefined),
  removeAllDapps: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('./polling', () => ({
  addPollingAccount: jest.fn(),
  removePollingAccount: jest.fn().mockResolvedValue(undefined),
  removeNetworkPollingAccounts: jest.fn().mockResolvedValue(undefined),
  removeAllPollingAccounts: jest.fn().mockResolvedValue(undefined),
  setActivePollingAccount: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../util/logs', () => ({
  ...jest.requireActual('../../util/logs'), logDebugError: jest.fn(), logDebug: jest.fn(),
}));

import Deferred from '../../util/Deferred';
import { pause } from '../../util/schedulers';
import { updateStoredWallet } from '../common/accounts';
import { withStorage } from '../storages';
import { activateAccount, initAccounts } from './accounts';
import { importLedgerAccount, removeAccount, resetAccounts } from './auth';

const FIRST = '0-mainnet';
const SECOND = '1-mainnet';
const THIRD = '2-mainnet';
const IMPORTED = '3-mainnet';

type Hold = { method: 'getItem' | 'setItem'; key: string };
type Runtime = ReturnType<typeof createRuntime>;

beforeAll(() => {
  initAccounts(jest.fn());
});

it.each<[string, Hold, (runtime: Runtime) => Promise<unknown>, string[], string]>([
  ['picks an ID for an import', { method: 'getItem', key: 'accounts' }, importAccount, [
    FIRST, SECOND, THIRD, IMPORTED,
  ], FIRST],
  ['runs the cleanups before an import', { method: 'getItem', key: 'pendingWalletCleanups' }, importAccount, [
    FIRST, SECOND, THIRD, IMPORTED,
  ], FIRST],
  ['writes an imported account', { method: 'setItem', key: 'accounts' }, importAccount, [
    FIRST, SECOND, THIRD, IMPORTED,
  ], FIRST],
  ['switches the current account', { method: 'setItem', key: 'currentAccountId' }, () => activateAccount(SECOND), [
    FIRST, SECOND, THIRD,
  ], SECOND],
  ['removes the operations of a removed account', { method: 'getItem', key: 'operations' }, () => (
    removeAccount(THIRD, FIRST)
  ), [FIRST, SECOND], FIRST],
  ['removes the followed operations of a removed account', { method: 'getItem', key: 'longOperations' }, () => (
    removeAccount(THIRD, FIRST)
  ), [FIRST, SECOND], FIRST],
])('removes an account of one runtime only while another runtime %s', async (
  _name, hold, act, otherAccountIds, otherCurrentAccountId,
) => {
  const other = createRuntime({
    accounts: { [FIRST]: createAccount('EQa0'), [SECOND]: createAccount('EQa1'), [THIRD]: createAccount('EQa2') },
    currentAccountId: FIRST,
    operations: { 'other-operation': createOperation('other-operation', SECOND) },
    longOperations: { 'other-followed': createOperation('other-followed', SECOND) },
  });
  const removing = createRuntime({
    accounts: { [FIRST]: createAccount('EQb0'), [SECOND]: createAccount('EQb1') },
    currentAccountId: SECOND,
    operations: { 'removed-operation': createOperation('removed-operation', SECOND) },
    longOperations: { 'removed-followed': createOperation('removed-followed', SECOND) },
  });
  const held = other.hold(hold);

  const action = withStorage(other.storage, () => act(other));
  await held.entered;
  const removal = withStorage(removing.storage, () => removeAccount(SECOND, FIRST));
  await pause(0);
  held.release();
  await Promise.all([action, removal]);

  expect(Object.keys(removing.values.get('accounts'))).toEqual([FIRST]);
  expect(removing.values.get('currentAccountId')).toBe(FIRST);
  expect(removing.values.get('operations')).toEqual({});
  expect(removing.values.get('longOperations')).toEqual({});
  expect(removing.values.has('pendingWalletCleanups')).toBe(false);
  expect(Object.keys(other.values.get('accounts'))).toEqual(otherAccountIds);
  expect(other.values.get('currentAccountId')).toBe(otherCurrentAccountId);
  expect(Object.keys(other.values.get('operations'))).toEqual(['other-operation']);
  expect(Object.keys(other.values.get('longOperations'))).toEqual(['other-followed']);
  expect(other.values.has('pendingWalletCleanups')).toBe(false);
});

it('does not restore an account when a pending wallet update finishes during a full reset', async () => {
  const runtime = createRuntime({ accounts: { [FIRST]: createAccount('EQa0') } });
  const held = runtime.hold({ method: 'setItem', key: 'accounts' });

  await withStorage(runtime.storage, async () => {
    const update = updateStoredWallet(FIRST, 'ton', { isInitialized: true });
    await held.entered;
    const reset = resetAccounts();
    await pause(0);
    held.release();
    await Promise.all([reset, update]);
  });

  expect(runtime.values.has('accounts')).toBe(false);
  expect(runtime.values.has('pendingWalletCleanups')).toBe(false);
});

it('can import again after a headless reset without IndexedDB', async () => {
  const { storage } = createRuntime({ accounts: { [FIRST]: createAccount('EQa0') } });

  await withStorage(storage, async () => {
    await resetAccounts();
    await expect(importAccount()).resolves.toMatchObject({ accountId: FIRST });
  });
});

function createAccount(address: string) {
  return { type: 'view', byChain: { ton: { address } } };
}

function createOperation(id: string, accountId: string) {
  return { id, accountId, kind: 'test', state: 'running' };
}

function importAccount() {
  return importLedgerAccount('mainnet', { byChain: { ton: { address: 'EQnew', index: 0 } }, driver: 'HID' } as any);
}

function createRuntime(seed: Record<string, unknown>) {
  const values = new Map<string, any>(Object.entries(seed));
  const entered = new Deferred();
  const gate = new Deferred();
  let heldCall: Hold | undefined;

  async function pass(method: Hold['method'], key: string) {
    if (heldCall?.method !== method || heldCall.key !== key) return;

    heldCall = undefined;
    entered.resolve();
    await gate.promise;
  }

  const storage: Storage = {
    getItem: async (name) => {
      await pass('getItem', name);
      const value = values.get(name);
      return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    },
    setItem: async (name, value) => {
      await pass('setItem', name);
      values.set(name, JSON.parse(JSON.stringify(value)));
    },
    removeItem: (name) => {
      values.delete(name);
      return Promise.resolve();
    },
    clear: () => {
      values.clear();
      return Promise.resolve();
    },
  };

  function hold(call: Hold) {
    heldCall = call;
    return { entered: entered.promise, release: gate.resolve };
  }

  return { values, storage, hold };
}
