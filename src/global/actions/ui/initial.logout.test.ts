import './initial';
import '../api/auth';

import type { GlobalState } from '../../types';

import { getAgentV2LocalState } from '../../../util/agent/agentV2LocalState';
import Deferred from '../../../util/Deferred';
import { pause } from '../../../util/schedulers';
import { callApiWithThrow } from '../../../api';
import { enclave } from '../../../enclave';
import { addActionHandler, getActions, getGlobal, setGlobal } from '../../index';

jest.mock('../../../api', () => ({ callApiWithThrow: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../../enclave', () => ({
  enclave: {
    prepareSecretRemovals: jest.fn(), cancelSecretRemovals: jest.fn(), removeSecret: jest.fn(), reset: jest.fn(),
  },
}));
jest.mock('../../../util/agent/clearLegacyAgentStorage', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('../../../util/notificationSound', () => ({ initializeSounds: jest.fn() }));
jest.mock('../../index', () => ({
  addActionHandler: jest.fn(), getGlobal: jest.fn(), setGlobal: jest.fn(), getActions: jest.fn(() => ({})),
}));

const MAIN = '0-ton-mainnet';
const OTHER = '2-ton-mainnet';
const TEST = '0-ton-testnet';
type Handler = (global: GlobalState, actions: AnyLiteral, payload?: AnyLiteral) => Promise<void>;

function handler(name: string) {
  return jest.mocked(addActionHandler).mock.calls.find(([action]) => action === name)![1] as Handler;
}

function makeGlobal() {
  return {
    currentAccountId: MAIN,
    accounts: { byId: { [MAIN]: { type: 'mnemonic' }, [TEST]: { type: 'mnemonic', title: 'Existing testnet' } } },
    byAccountId: { [MAIN]: {}, [TEST]: { currentTokenId: 'testnet-token' } },
    settings: { isTestnet: false, byAccountId: { [MAIN]: {}, [TEST]: { pinnedItemIds: ['testnet-token'] } } },
  } as unknown as GlobalState;
}

beforeEach(() => {
  getAgentV2LocalState().draftOnMount = 'Private draft';
  localStorage.setItem('mytonwallet-agent-last-thread', 'old-thread');
  localStorage.setItem('mytonwallet-agent-thread-read-state', 'old-state');
  jest.mocked(callApiWithThrow).mockClear();
  jest.mocked(enclave.reset).mockClear();
  jest.mocked(enclave.removeSecret).mockClear();
  jest.mocked(setGlobal).mockImplementation((global) => jest.mocked(getGlobal).mockReturnValue(global));
  jest.mocked(getGlobal).mockReturnValue(makeGlobal());
});

function makeActions() {
  const actions = {
    switchAccount: jest.fn(), closeSettings: jest.fn(),
    resetApiSettings: jest.fn(), init: jest.fn(), afterSignOut: jest.fn(),
  };
  actions.afterSignOut.mockImplementation((payload) => handler('afterSignOut')(getGlobal(), actions, payload));
  return actions;
}

it.each(['account', 'network'])('removing %s on mainnet preserves the existing other-network wallet', async (level) => {
  const actions = makeActions();
  await handler('signOut')(getGlobal(), actions, { level, accountId: MAIN });
  expect(callApiWithThrow).toHaveBeenCalledWith('removeNetworkAccounts', 'mainnet');
  expect(callApiWithThrow).not.toHaveBeenCalledWith('resetAccounts');
  expect(enclave.reset).not.toHaveBeenCalled();
  expect(getGlobal().accounts!.byId).toEqual({ [TEST]: { type: 'mnemonic', title: 'Existing testnet' } });
  expect(getGlobal().byAccountId[TEST].currentTokenId).toBe('testnet-token');
  expect(getGlobal().settings.byAccountId[TEST]?.pinnedItemIds).toEqual(['testnet-token']);
  expect(getGlobal().currentAccountId).toBe(TEST);
  expect(getGlobal().settings.isTestnet).toBe(true);
  expect(actions.switchAccount).toHaveBeenCalledWith({ accountId: TEST });
  expect(localStorage.getItem('mytonwallet-agent-last-thread')).toBe('old-thread');
  expect(localStorage.getItem('mytonwallet-agent-thread-read-state')).toBe('old-state');
  expect(getAgentV2LocalState().draftOnMount).toBe('Private draft');
});

it.each([
  ['account', OTHER],
  ['network', MAIN],
])('removing %s leaves no portfolio chart to the wallet that takes the ID next', async (level, removedId) => {
  const global = makeGlobal();
  jest.mocked(getGlobal).mockReturnValue({
    ...global,
    accounts: { byId: { ...global.accounts!.byId, [OTHER]: { type: 'mnemonic' } } },
    portfolio: { historyByAccountId: { [removedId]: {}, [TEST]: {} } },
  } as unknown as GlobalState);

  await handler('signOut')(getGlobal(), makeActions(), { level, accountId: removedId });

  expect(getGlobal().portfolio!.historyByAccountId).toEqual({ [TEST]: {} });
});

it('removes the secrets of the accounts that a network sign-out removes', async () => {
  await handler('signOut')(getGlobal(), makeActions(), { level: 'network' });
  expect(callApiWithThrow).toHaveBeenCalledWith('removeNetworkAccounts', 'mainnet');
  expect(enclave.removeSecret).toHaveBeenCalledWith(MAIN, expect.any(String));
  expect(enclave.removeSecret).not.toHaveBeenCalledWith(TEST, expect.any(String));
});

it('switches to the other network when a removed account keeps its secret', async () => {
  jest.mocked(enclave.removeSecret).mockRejectedValueOnce(new Error('Enclave write failed'));
  const actions = makeActions();

  await handler('signOut')(getGlobal(), actions, { level: 'network' });

  expect(callApiWithThrow).toHaveBeenCalledWith('removeNetworkAccounts', 'mainnet');
  expect(enclave.removeSecret).toHaveBeenCalledWith(MAIN, expect.any(String));
  expect(getGlobal().currentAccountId).toBe(TEST);
  expect(getGlobal().accounts!.byId).not.toHaveProperty(MAIN);
  expect(getGlobal().settings.isTestnet).toBe(true);
  expect(actions.switchAccount).toHaveBeenCalledWith({ accountId: TEST });
});

it('drops a removed account from the UI when its secret cannot be removed', async () => {
  const global = makeGlobal();
  jest.mocked(getGlobal).mockReturnValue({
    ...global, accounts: { byId: { ...global.accounts!.byId, [OTHER]: { type: 'mnemonic' } } },
  } as unknown as GlobalState);
  jest.mocked(enclave.removeSecret).mockRejectedValueOnce(new Error('Enclave write failed'));
  const actions = { ...makeActions(), showError: jest.fn() };

  await handler('signOut')(getGlobal(), actions, { level: 'account', accountId: OTHER });

  expect(callApiWithThrow).toHaveBeenCalledWith('removeAccount', OTHER, undefined, undefined);
  expect(actions.showError).not.toHaveBeenCalled();
  expect(Object.keys(getGlobal().accounts!.byId)).toEqual([MAIN, TEST]);
  expect(actions.afterSignOut).toHaveBeenCalledTimes(1);
});

it('shows a failed account removal only after the Enclave has dropped the record of its secret', async () => {
  const global = makeGlobal();
  jest.mocked(getGlobal).mockReturnValue({
    ...global, accounts: { byId: { ...global.accounts!.byId, [OTHER]: { type: 'mnemonic' } } },
  } as unknown as GlobalState);
  const cancel = new Deferred<void>();
  jest.mocked(callApiWithThrow).mockRejectedValueOnce(new Error('SDK storage write rejected'));
  jest.mocked(enclave.cancelSecretRemovals).mockReturnValueOnce(cancel.promise);
  const actions = { ...makeActions(), showError: jest.fn() };

  const signOut = handler('signOut')(getGlobal(), actions, { level: 'account', accountId: OTHER });
  await pause(0);
  expect(actions.showError).not.toHaveBeenCalled();
  cancel.reject(new Error('Enclave is closed'));
  await signOut;

  expect(actions.showError).toHaveBeenCalledTimes(1);
  expect(Object.keys(getGlobal().accounts!.byId)).toEqual([MAIN, TEST, OTHER]);
});

it('leaves the network of the next account when the SDK cannot activate it', async () => {
  const showError = jest.fn();
  jest.mocked(getActions).mockReturnValue({ showError, closeSettings: jest.fn() } as never);
  jest.mocked(callApiWithThrow)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('Activation failed'));
  const actions = makeActions();
  let switching: Promise<void> | undefined;
  actions.switchAccount.mockImplementation((payload) => {
    switching = handler('switchAccount')(getGlobal(), actions, payload);
  });

  await handler('signOut')(getGlobal(), actions, { level: 'network' });
  await switching;

  expect(callApiWithThrow).toHaveBeenLastCalledWith('activateAccount', TEST, {});
  expect(showError).toHaveBeenCalledWith({ error: 'Unexpected' });
  expect(getGlobal().currentAccountId).toBe(TEST);
  expect(getGlobal().settings.isTestnet).toBe(true);
});

it('explicit all-account removal resets SDK once before clearing Enclave', async () => {
  const actions = makeActions();
  await handler('signOut')(getGlobal(), actions, { level: 'all' });
  expect(callApiWithThrow).toHaveBeenCalledTimes(1);
  expect(callApiWithThrow).toHaveBeenCalledWith('resetAccounts');
  expect(enclave.reset).toHaveBeenCalledTimes(1);
  expect(actions.afterSignOut).toHaveBeenCalledWith({ shouldReset: true });
  expect(actions.init).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem('mytonwallet-agent-last-thread')).toBeNull();
  expect(localStorage.getItem('mytonwallet-agent-thread-read-state')).toBeNull();
  expect(getAgentV2LocalState().draftOnMount).toBe('');
});

it('opens Welcome and resets API settings only after the Enclave is cleared', async () => {
  const reset = new Deferred();
  jest.mocked(enclave.reset).mockReturnValueOnce(reset.promise);
  const actions = makeActions();

  const signOut = handler('signOut')(getGlobal(), actions, { level: 'all' });
  await pause(0);

  expect(enclave.reset).toHaveBeenCalledTimes(1);
  expect(actions.afterSignOut).not.toHaveBeenCalled();
  expect(actions.init).not.toHaveBeenCalled();

  reset.resolve();
  await signOut;

  expect(actions.resetApiSettings).toHaveBeenCalledWith({ areAllDisabled: true });
  expect(actions.init).toHaveBeenCalledTimes(1);
});

it('clears Enclave when Agent storage cannot be removed', async () => {
  const removeItem = jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
    throw new Error('Storage is unavailable');
  });

  try {
    const actions = makeActions();
    await handler('signOut')(getGlobal(), actions, { level: 'all' });
    expect(enclave.reset).toHaveBeenCalledTimes(1);
    expect(getAgentV2LocalState().draftOnMount).toBe('');
    expect(actions.init).toHaveBeenCalledTimes(1);
  } finally {
    removeItem.mockRestore();
  }
});
