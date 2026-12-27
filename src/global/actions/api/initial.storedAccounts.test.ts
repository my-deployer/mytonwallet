import './initial';

import type { GlobalState } from '../../types';

import { callApi, callApiWithThrow } from '../../../api';
import { addActionHandler, getGlobal, setGlobal } from '../../index';
import { INITIAL_STATE } from '../../initialState';
import { switchAccount } from './auth';

jest.mock('../../../api', () => ({ callApi: jest.fn(), callApiWithThrow: jest.fn(), initApi: jest.fn() }));
jest.mock('../../../config', () => ({ ...jest.requireActual('../../../config') }));
jest.mock('../../../enclave', () => ({
  enclave: { settleSecretRemovals: jest.fn(), getSecretFingerprint: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../../util/logs', () => ({ ...jest.requireActual('../../../util/logs'), logDebugError: jest.fn() }));
jest.mock('../../helpers/exploreCatalog', () => ({ loadStartupExploreCatalog: jest.fn() }));
jest.mock('../../index', () => ({
  addActionHandler: jest.fn(),
  getActions: jest.fn(() => ({ closeSettings: jest.fn(), showError: jest.fn() })),
  getGlobal: jest.fn(),
  setGlobal: jest.fn(),
}));

type InitApi = (global: GlobalState, actions: AnyLiteral) => Promise<void>;

const FIRST = '0-mainnet';
const REMOVED = '1-mainnet';
const SECOND = REMOVED;
const wallet = (address: string) => ({ type: 'mnemonic', byChain: { ton: { address, version: 'W5' } } } as const);

const initApi = jest.mocked(addActionHandler).mock.calls
  .find(([name]) => name === 'initApi')![1] as unknown as InitApi;

let store: GlobalState;
let answerAccountIds: (accountIds: string[]) => void;

beforeEach(() => {
  jest.mocked(getGlobal).mockImplementation(() => store);
  jest.mocked(setGlobal).mockImplementation((next) => {
    store = next;
  });
  const accountIds = new Promise<string[]>((resolve) => {
    answerAccountIds = resolve;
  });
  jest.mocked(callApi).mockReset().mockImplementation((async (name: string, id: string) => {
    if (name === 'fetchStoredAccountIds') return { accountIds: await accountIds, withoutSecretIds: [] };
    return name === 'fetchStoredAccountSummary' ? { byChain: store.accounts!.byId[id].byChain } : undefined;
  }) as unknown as typeof callApi);
});

function startApi(currentAccountId: string, isGramExtension = false) {
  Object.assign(jest.requireMock('../../../config'), {
    IS_GRAMWALLET: isGramExtension, IS_EXTENSION: isGramExtension,
  });
  store = {
    ...INITIAL_STATE,
    currentAccountId,
    accounts: { byId: { [FIRST]: wallet('EQfirst'), [REMOVED]: wallet('EQremoved') } },
    byAccountId: { [FIRST]: {}, [REMOVED]: {} },
    isDerivationsSynced: true,
  };

  return initApi(store, { apiUpdate: jest.fn() });
}

const readActivatedIds = () => jest.mocked(callApi).mock.calls
  .filter(([name]) => name === 'activateAccount').map(([, id]) => id);
const drain = () => new Promise((resolve) => {
  setTimeout(resolve, 0);
});

it('activates the remaining wallet once the SDK has named the removed one', async () => {
  const start = startApi(REMOVED);
  await drain();
  expect(readActivatedIds()).toEqual([]);

  answerAccountIds([FIRST]);
  await start;

  expect(readActivatedIds()).toEqual([FIRST]);
  expect(Object.keys(store.accounts!.byId)).toEqual([FIRST]);
});

it.each([
  ['leaves the activation to the SDK when the selection stays', FIRST, []],
  ['activates the wallet that replaces a removed one', REMOVED, [FIRST]],
])('in the Gram Wallet extension %s', async (_, currentAccountId, expected) => {
  const start = startApi(currentAccountId, true);
  answerAccountIds([FIRST]);
  await start;

  expect(readActivatedIds()).toEqual(expected);
});

describe('a wallet tapped during the start', () => {
  let activatedIds: string[];
  let finishTap: NoneToVoidFunction;

  beforeEach(() => {
    activatedIds = [];
    const answer = jest.mocked(callApi).getMockImplementation() as unknown as (...args: unknown[]) => Promise<unknown>;
    jest.mocked(callApi).mockImplementation(((name: string, id: string, _: unknown, __: unknown, expected?: string) => {
      if (name === 'activateAccount' && (!expected || expected === activatedIds.at(-1))) activatedIds.push(id);
      return answer(name, id);
    }) as unknown as typeof callApi);
  });

  function tapSecond(isSaved = true) {
    jest.mocked(callApiWithThrow).mockImplementation((_, ...args) => new Promise<never>((resolve, reject) => {
      if (isSaved) activatedIds.push(args[0] as string);
      finishTap = () => (isSaved ? resolve(undefined as never) : reject(new Error('Storage failure')));
    }));
    return switchAccount(store, SECOND);
  }

  it.each([
    ['is the last one the SDK activates', true, [SECOND, FIRST, SECOND]],
    ['leaves the previous one active when its switch fails', false, [FIRST]],
  ])('%s', async (_, isSaved, expected) => {
    const start = startApi(FIRST);
    const tap = tapSecond(isSaved);
    answerAccountIds([FIRST, SECOND]);
    await start;
    finishTap();
    await tap;

    expect(activatedIds).toEqual(expected);
    expect(store.currentAccountId).toBe(expected.at(-1));
  });

  it.each([
    ['answers before the start activates', async (start: Promise<void>, tap: Promise<unknown>) => {
      finishTap();
      await tap;
      answerAccountIds([FIRST, SECOND]);
      await start;
    }, [SECOND, SECOND]],
    ['never answers', async (start: Promise<void>) => {
      answerAccountIds([FIRST, SECOND]);
      await start;
    }, [SECOND, FIRST]],
  ])('keeps the SDK on the wallet of the screen when it %s', async (_, finish, expected) => {
    const start = startApi(FIRST);
    await finish(start, tapSecond());

    expect(activatedIds).toEqual(expected);
    expect(store.currentAccountId).toBe(expected.at(-1));
  });

  it.each([
    ['a wallet activated after it', [FIRST, SECOND], () => activatedIds.push('later'), [SECOND, FIRST, 'later']],
    ['itself when the start has failed to activate', [FIRST, SECOND], () => activatedIds.pop(), [SECOND]],
    ['the wallet that remains when it is removed', [FIRST], () => undefined, [SECOND, FIRST]],
  ])('gives way to %s', async (_, storedIds, act, expected) => {
    const start = startApi(FIRST);
    const tap = tapSecond();
    answerAccountIds(storedIds);
    await start;
    act();
    finishTap();
    await tap;

    expect(activatedIds).toEqual(expected);
  });

  it('is activated once when the start is over', async () => {
    const start = startApi(FIRST);
    answerAccountIds([FIRST, SECOND]);
    await start;
    const tap = tapSecond();
    finishTap();
    await tap;

    expect(activatedIds).toEqual([FIRST, SECOND]);
  });
});
