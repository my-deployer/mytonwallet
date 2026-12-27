import type { UiAddon } from '../../addons';
import type { ApiOperation, ApiOperationState, ApiPerpsOperation } from '../../api/types';
import type { GlobalState } from '../types';

import { setUiAddons } from '../../addons';
import { INITIAL_STATE } from '../initialState';
import { selectActivityOperationStatuses, selectOperationBannerKeys } from './operations';

const ACCOUNT_ID = '0-mainnet';
const KIND = 'depositAndBuy';
const TOKEN_ID = 'toncoin';

// An addon with one kind of long operation, whose banners wait for the operations it names as held
let heldIds: readonly string[] = [];
setUiAddons([{
  id: 'extra',
  isEnabled: () => true,
  operations: {
    kinds: { [KIND]: { getTokenIds: () => [TOKEN_ID] } },
    loadViews: () => Promise.resolve({}),
    selectHeldIds: () => heldIds,
    getActivityId: (operation: ApiOperation & { activityId?: string }) => operation.activityId,
  },
} as unknown as UiAddon]);

afterEach(() => {
  heldIds = [];
});

describe('selectOperationBannerKeys of the addon\'s operations', () => {
  it('shows the newest in progress and the newest that stopped or waits for the user, and none once completed', () => {
    const global = buildGlobal([
      operation('running', 'waiting', 4),
      operation('older', 'running', 3),
      operation('authorizing', 'needsAuthorization', 2),
      operation('stopped', 'needsAttention', 1),
      operation('done', 'completed', 0),
    ]);

    expect(selectOperationBannerKeys(global, {}))
      .toEqual({ inProgress: 'addon:running', stopped: 'addon:authorizing' });
    expect(selectOperationBannerKeys(buildGlobal([operation('done', 'completed', 0)]), {})).toEqual({});
    expect(selectOperationBannerKeys(buildGlobal([operation('cancelled', 'cancelled', 0)]), {})).toEqual({});
  });

  it('drops a stopped one once a later operation of its kind exists, whatever operations of other kinds do', () => {
    const stopped = operation('stopped', 'failed', 1);

    expect(selectOperationBannerKeys(buildGlobal([stopped]), {})).toEqual({ stopped: 'addon:stopped' });
    expect(selectOperationBannerKeys(buildGlobal([operation('later', 'completed', 2), stopped]), {})).toEqual({});
    expect(selectOperationBannerKeys(buildGlobal([
      operation('order', 'completed', 2, 'perpsOrder'), stopped,
    ]), {})).toEqual({ stopped: 'addon:stopped' });
  });

  it('keeps one a warning shows stopped in its place while the backend still follows it, whatever came later', () => {
    const pending = { ...operation('pending', 'needsAttention', 1), isOutcomePending: true } as ApiOperation;

    expect(selectOperationBannerKeys(buildGlobal([pending]), {})).toEqual({ stopped: 'addon:pending' });
    expect(selectOperationBannerKeys(buildGlobal([operation('later', 'completed', 2), pending]), {}))
      .toEqual({ stopped: 'addon:pending' });
  });

  it('leaves the slot of a held operation empty rather than to an older one', () => {
    const global = buildGlobal([
      operation('newer', 'failed', 3),
      operation('running', 'running', 2),
      operation('older', 'running', 1),
    ]);
    heldIds = ['running'];

    expect(selectOperationBannerKeys(global, {})).toEqual({ stopped: 'addon:newer' });
  });

  it('shows them on the wallet, on the pages of the tokens they move and on the addon\'s own screen', () => {
    const global = buildGlobal([operation('running', 'running', 1)]);

    expect(selectOperationBannerKeys(global, { isAddon: true })).toEqual({ inProgress: 'addon:running' });
    expect(selectOperationBannerKeys(global, { tokenId: TOKEN_ID })).toEqual({ inProgress: 'addon:running' });
    expect(selectOperationBannerKeys(global, { tokenId: 'other' })).toBeUndefined();
    expect(selectOperationBannerKeys(global, { isFutures: true })).toEqual({});
  });
});

describe('selectOperationBannerKeys of the app\'s own operations', () => {
  const route = {
    ...operation('route', 'running', 5, 'swapRoute'),
    route: { from: { tokenId: 'ton:usdt', symbol: 'USDT' }, to: { tokenId: 'base:usdc', symbol: 'USDC' } },
  } as unknown as ApiOperation;

  it('shows a swap route beside the addon\'s operations, on the pages of the tokens it swaps', () => {
    const global = buildGlobal([route, operation('older', 'running', 3)]);

    expect(selectOperationBannerKeys(global, {})).toEqual({ inProgress: 'operation:route' });
    expect(selectOperationBannerKeys(global, { tokenId: 'base:usdc' })).toEqual({ inProgress: 'operation:route' });
    expect(selectOperationBannerKeys(global, { isAddon: true })).toEqual({ inProgress: 'addon:older' });
  });
});

describe('selectOperationBannerKeys of a Futures route order', () => {
  const MARKET_ID = 'hyperliquid:hl:BTC';
  const routeOrder = {
    ...operation('route-order', 'running', 5, 'futuresRouteOrder'),
    route: { from: { tokenId: 'ton:dust', symbol: 'DUST' }, to: { tokenId: 'ton:native', symbol: 'GRAM' } },
    order: { assetId: MARKET_ID },
  } as unknown as ApiOperation;
  // The order the route order opens once its swap delivered, which the SDK reports as a Futures operation too
  const order = {
    id: 'order', accountId: ACCOUNT_ID, assetId: MARKET_ID, kind: 'open', state: 'running', stage: 'deposit',
    createdAt: 6,
  } as ApiPerpsOperation;

  it('shows it on the wallet, on the Futures screen, on its market and on the pages of the tokens it moves', () => {
    const global = buildGlobal([routeOrder, operation('older', 'running', 3)]);
    const keys = { inProgress: 'operation:route-order' };

    expect(selectOperationBannerKeys(global, {})).toEqual(keys);
    expect(selectOperationBannerKeys(global, { isFutures: true })).toEqual(keys);
    expect(selectOperationBannerKeys(global, { assetId: MARKET_ID })).toEqual(keys);
    expect(selectOperationBannerKeys(global, { tokenId: 'ton:dust' })).toEqual(keys);
    expect(selectOperationBannerKeys(global, { tokenId: 'ton:native' })).toEqual(keys);
    expect(selectOperationBannerKeys(global, { assetId: 'hyperliquid:hl:ETH' })).toBeUndefined();
    expect(selectOperationBannerKeys(global, { isAddon: true })).toEqual({ inProgress: 'addon:older' });
  });

  it('shows the order it opens as that one operation, with no banner of the order itself', () => {
    const buildWithOrder = (perpsOperation: ApiPerpsOperation) => ({
      ...buildGlobal([]),
      byAccountId: { [ACCOUNT_ID]: { operations: [routeOrder], perpsOperations: { order: perpsOperation } } },
    }) as unknown as GlobalState;

    // An order that belongs to no route order has its banner, and here the newer one takes the slot
    expect(selectOperationBannerKeys(buildWithOrder(order), {})).toEqual({ inProgress: 'perps:order' });

    const global = buildWithOrder({ ...order, routeOperationId: 'route-order' });
    expect(selectOperationBannerKeys(global, {})).toEqual({ inProgress: 'operation:route-order' });
    expect(selectOperationBannerKeys(global, { isFutures: true })).toEqual({ inProgress: 'operation:route-order' });
    expect(selectOperationBannerKeys(global, { assetId: MARKET_ID })).toEqual({ inProgress: 'operation:route-order' });
  });
});

describe('selectActivityOperationStatuses of the addon\'s operations', () => {
  it('shows a deposit in progress while the backend still follows its operation, and failed once it stopped before it',
    () => {
      const deposit = (id: string, state: ApiOperationState, depositStep: string, fields = {}) => ({
        ...operation(id, state, 1), activityId: `${id}-hash:local`, steps: [{ id: 'deposit', state: depositStep }],
        ...fields,
      }) as unknown as ApiOperation;

      expect(selectActivityOperationStatuses(buildGlobal([
        deposit('pending', 'needsAttention', 'done', { isOutcomePending: true }),
        deposit('stopped', 'needsAttention', 'failed'),
        deposit('settled', 'needsAttention', 'done'),
        deposit('running', 'running', 'done'),
      ]))).toEqual({ 'pending-hash': 'pending', 'stopped-hash': 'failed', 'running-hash': 'pending' });
    });
});

function operation(id: string, state: ApiOperationState, createdAt: number, kind = KIND) {
  return {
    id, kind, accountId: ACCOUNT_ID, state, steps: [], createdAt, updatedAt: createdAt,
  } as unknown as ApiOperation;
}

function buildGlobal(operations: ApiOperation[]): GlobalState {
  return {
    ...INITIAL_STATE,
    currentAccountId: ACCOUNT_ID,
    byAccountId: { [ACCOUNT_ID]: { operations } },
  } as unknown as GlobalState;
}
