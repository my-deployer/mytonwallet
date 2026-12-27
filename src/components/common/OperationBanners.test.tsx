import '../../../tests/initFakeTimers';
import '../../global/actions/api/operations';
import '../../global/actions/apiUpdates/operations';

import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';
import { setGlobal } from '../../global';

import type { UiAddon, UiAddonOperationView } from '../../addons';
import type {
  ApiOperation, ApiOperationState, ApiPerpsOperation, ApiPerpsQuote, ApiSwapRouteOperation,
} from '../../api/types';
import type { AccountState, GlobalState } from '../../global/types';

import { buildOperationDisplayData } from '../../global/helpers/operationDisplay';
import { INITIAL_STATE } from '../../global/initialState';
import { setUiAddons } from '../../addons';
import { callApi } from '../../api';

import OperationBanners from './OperationBanners';

jest.mock('../../api', () => ({ callApi: jest.fn(), callApiWithThrow: jest.fn() }));

const ACCOUNT_ID = '0-mainnet';
const KIND = 'depositAndBuy';
const CLOSING = {
  id: 'close-1',
  accountId: ACCOUNT_ID,
  assetId: 'hyperliquid:hl:BTC',
  kind: 'close',
  state: 'running',
  stage: 'trade',
  createdAt: 1,
} as ApiPerpsOperation;
const QUOTE = { kind: 'close', side: 'long', leverage: 10, profitLoss: '0.2' } as ApiPerpsQuote;

const VIEW: UiAddonOperationView = {
  buildDisplayData: (lang, operation) => buildOperationDisplayData(operation, {
    titles: { inProgress: 'Buying', completed: 'Bought', failed: 'Not bought' },
    subtitle: '',
    status: operation.state,
  }),
  open: jest.fn(),
  finish: jest.fn(),
  retry: jest.fn(),
};

setUiAddons([{
  id: 'extra',
  isEnabled: () => true,
  operations: {
    kinds: { [KIND]: { getTokenIds: () => [] } },
    loadViews: () => Promise.resolve({ [KIND]: VIEW }),
    selectHeldIds: () => [],
    getActivityId: () => undefined,
  },
} as unknown as UiAddon]);

const ROUTE: ApiSwapRouteOperation = {
  id: 'route',
  kind: 'swapRoute',
  accountId: ACCOUNT_ID,
  state: 'needsAuthorization',
  createdAt: 1,
  updatedAt: 1,
  steps: [{ id: 'hop1', state: 'done' }, { id: 'hop2', state: 'waiting' }],
  route: {
    from: { tokenId: 'ton:usdt', symbol: 'USDT' },
    to: { tokenId: 'tron:native', symbol: 'TRX' },
    fromAmount: '5', toAmount: '17', toMinAmount: '16',
  },
  hops: [],
} as unknown as ApiSwapRouteOperation;

describe('OperationBanners', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    root = document.createElement('div');
    document.body.append(root);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    root.remove();
  });

  it('shows after a restart the swap that waits for the user, which nothing has read yet', async () => {
    jest.mocked(callApi).mockImplementation(((method: string) => (
      Promise.resolve(method === 'operationsGetAll' ? [ROUTE] : undefined)
    )) as unknown as typeof callApi);
    setGlobal({
      ...INITIAL_STATE,
      settings: { ...INITIAL_STATE.settings, animationLevel: 2 },
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: {} } } },
      byAccountId: { [ACCOUNT_ID]: {} },
    } as unknown as GlobalState);
    TeactDOM.render(<OperationBanners />, root);
    await jest.advanceTimersByTimeAsync(1000);

    expect(root.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(root.textContent).toContain('USDT');
  });

  it('leaves no room behind once both banners close together', async () => {
    setOperations([operation('running', 'waiting', 2), operation('waiting', 'needsAuthorization', 1)]);
    TeactDOM.render(<OperationBanners />, root);
    await jest.advanceTimersByTimeAsync(1000);
    expect(root.querySelectorAll('[role="status"]')).toHaveLength(2);

    setOperations([]);
    await jest.advanceTimersByTimeAsync(1000);

    expect(root.querySelectorAll('[role="status"]')).toHaveLength(0);
  });

  it('keeps telling what a banner told while it leaves as its operation moves on', async () => {
    setPerpsOperation(CLOSING);
    TeactDOM.render(<OperationBanners isFutures />, root);
    await jest.advanceTimersByTimeAsync(1000);
    const shownText = root.textContent;
    expect(shownText).toContain('Close Position');

    // The order traded and sent its proceeds, so its banner leaves for the toast of its result
    setPerpsOperation({ ...CLOSING, state: 'completed', stage: 'finished' });
    await jest.advanceTimersByTimeAsync(50);

    expect(root.querySelector('[role="status"]')).not.toBeNull();
    expect(root.textContent).toBe(shownText);
  });

  it('moves a running operation on in place, and crossfades it into another phase', async () => {
    const steps = (...states: string[]) => states.map((state, index) => ({ id: `step${index}`, state }));
    const route = { ...operation('route', 'running', 1), steps: steps('done', 'running', 'pending') } as ApiOperation;
    setOperations([route]);
    TeactDOM.render(<OperationBanners />, root);
    await jest.advanceTimersByTimeAsync(1000);
    const ring = root.querySelector('svg circle:last-child');
    expect(ring).toBeTruthy();

    setOperations([{ ...route, steps: steps('done', 'done', 'running') } as ApiOperation]);
    await jest.advanceTimersByTimeAsync(50);

    // The same ring eases to the new progress, with no second card laid over the first
    expect(root.querySelector('svg circle:last-child')).toBe(ring);
    expect(root.querySelectorAll('.Transition_slide')).toHaveLength(1);

    // A stop keeps the banner, now asking for the user; one that ends leaves with what it told instead
    setOperations([{ ...route, state: 'needsAttention', steps: steps('done', 'done', 'running') } as ApiOperation]);
    await jest.advanceTimersByTimeAsync(50);

    expect(root.querySelectorAll('.Transition_slide')).toHaveLength(2);
  });
});

function setPerpsOperation(operation: ApiPerpsOperation) {
  setGlobal({
    ...INITIAL_STATE,
    settings: { ...INITIAL_STATE.settings, animationLevel: 2 },
    currentAccountId: ACCOUNT_ID,
    byAccountId: {
      [ACCOUNT_ID]: {
        perpsOperations: { [operation.id]: operation },
        perpsReceipts: { [operation.id]: { quote: QUOTE } },
      } as unknown as AccountState,
    },
  } as unknown as GlobalState);
}

function setOperations(operations: ApiOperation[]) {
  setGlobal({
    ...INITIAL_STATE,
    settings: { ...INITIAL_STATE.settings, animationLevel: 2 },
    currentAccountId: ACCOUNT_ID,
    byAccountId: { [ACCOUNT_ID]: { operations } },
  } as unknown as GlobalState);
}

function operation(id: string, state: ApiOperationState, createdAt: number) {
  return {
    id,
    kind: KIND,
    accountId: ACCOUNT_ID,
    state,
    steps: [{ id: 'deposit', state: 'done' }, { id: 'buy', state: 'running' }],
    createdAt,
    updatedAt: createdAt,
  } as unknown as ApiOperation;
}
