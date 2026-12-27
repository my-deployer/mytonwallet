import { getGlobal, setGlobal } from '../../global';

import type {
  ApiFuturesRouteOrderOperation, ApiPerpsAccountPosition, ApiPerpsMarketAsset, ApiPerpsSnapshot,
  ApiSwapRouteOperation,
} from '../../api/types';
import type { GlobalState } from '../../global/types';

import { INITIAL_STATE } from '../../global/initialState';
import { updatePerpsMarket, updatePerpsSnapshot } from '../../global/reducers/perps';
import { buildPerpsMarketFixture } from '../../../tests/helpers/perpsMarket';
import operationViews from './operationViews';

const mockActions = {
  openSwapRoute: jest.fn(),
  startSwapRouteFinish: jest.fn(),
  dismissOperation: jest.fn(),
  startSwap: jest.fn(),
  showError: jest.fn(),
  openFuturesMarket: jest.fn(),
  startPerpsTrade: jest.fn(),
};

jest.mock('../../global', () => ({ ...jest.requireActual('../../global'), getActions: () => mockActions }));

const route = { id: 'route', accountId: '0-mainnet', kind: 'swapRoute' } as ApiSwapRouteOperation;

describe('a tap on the banner of a swap route', () => {
  beforeEach(() => jest.clearAllMocks());

  it('opens how a route goes, whether it runs or stopped', () => {
    operationViews.swapRoute.open({ ...route, state: 'running' });
    operationViews.swapRoute.open({ ...route, state: 'needsAttention' });

    expect(mockActions.openSwapRoute.mock.calls).toEqual([
      [{ operationId: 'route', accountId: '0-mainnet' }],
      [{ operationId: 'route', accountId: '0-mainnet' }],
    ]);
    expect(mockActions.startSwapRouteFinish).not.toHaveBeenCalled();
  });

  it('opens the authorization of a route that waits for the user', () => {
    operationViews.swapRoute.open({ ...route, state: 'needsAuthorization' });

    expect(mockActions.startSwapRouteFinish).toHaveBeenCalledWith({ operationId: 'route', accountId: '0-mainnet' });
    expect(mockActions.openSwapRoute).not.toHaveBeenCalled();
  });
});

describe('Retry of a stopped swap route', () => {
  const stopped = {
    ...route,
    state: 'needsAttention',
    route: {
      from: { tokenId: 'ton:a', symbol: 'A' }, to: { tokenId: 'ton:b', symbol: 'B' }, fromAmount: '1.000000001',
    },
  } as ApiSwapRouteOperation;

  beforeEach(() => jest.clearAllMocks());

  it('opens the swap form with the route\'s pair and exact amount, and clears the route', () => {
    setGlobal({
      ...getGlobal(),
      swapTokenInfo: { ...getGlobal().swapTokenInfo, byTokenId: { 'ton:a': {}, 'ton:b': {} } },
    } as unknown as GlobalState);

    operationViews.swapRoute.retry(stopped);

    expect(mockActions.dismissOperation).toHaveBeenCalledWith({ id: 'route' });
    expect(mockActions.startSwap).toHaveBeenCalledWith({
      tokenInId: 'ton:a', tokenOutId: 'ton:b', amountIn: '1.000000001',
    });
  });

  it('opens no form for a token the app does not know, and keeps the route', () => {
    setGlobal({
      ...getGlobal(),
      swapTokenInfo: { ...getGlobal().swapTokenInfo, byTokenId: { 'ton:a': {} } },
    } as unknown as GlobalState);

    operationViews.swapRoute.retry(stopped);

    expect(mockActions.showError).toHaveBeenCalledWith({ error: 'Token Not Found' });
    expect(mockActions.dismissOperation).not.toHaveBeenCalled();
    expect(mockActions.startSwap).not.toHaveBeenCalled();
  });
});

describe('the banner of a Futures route order', () => {
  const ACCOUNT_ID = '0-mainnet';
  const BTC_ID = 'hyperliquid:hl:BTC';
  // 300 DUST swap to GRAM, which pays for a 5x long of BTC
  const order = {
    id: 'order', accountId: ACCOUNT_ID, kind: 'futuresRouteOrder', state: 'running',
    steps: [{ id: 'swap', state: 'running' }, { id: 'deposit', state: 'pending' }, { id: 'trade', state: 'pending' }],
    route: {
      from: { tokenId: 'ton:dust', symbol: 'DUST' }, to: { tokenId: 'ton:native', symbol: 'GRAM' }, fromAmount: '300',
    },
    order: { kind: 'open', assetId: BTC_ID, side: 'long', leverage: 5, price: '100000' },
  } as ApiFuturesRouteOrderOperation;
  const delivered = {
    ...order,
    state: 'needsAttention',
    steps: [{ id: 'swap', state: 'done' }, { id: 'deposit', state: 'failed' }, { id: 'trade', state: 'pending' }],
    route: { ...order.route, receivedAmount: '19.9' },
  } as ApiFuturesRouteOrderOperation;

  beforeEach(() => {
    jest.clearAllMocks();
    setGlobal(buildFuturesGlobal(true));
  });

  it('opens the market of the order, and the authorization of one that waits for the user', () => {
    operationViews.futuresRouteOrder.open(order);
    expect(mockActions.openFuturesMarket).toHaveBeenCalledWith({ assetId: BTC_ID });
    expect(mockActions.startSwapRouteFinish).not.toHaveBeenCalled();

    operationViews.futuresRouteOrder.open({ ...delivered, state: 'needsAuthorization' });
    expect(mockActions.startSwapRouteFinish).toHaveBeenCalledWith({ operationId: 'order', accountId: ACCOUNT_ID });
    expect(mockActions.openFuturesMarket).toHaveBeenCalledTimes(1);
  });

  it('continues an order that waits for the user through the authorization of a route', () => {
    operationViews.futuresRouteOrder.finish({ ...delivered, state: 'needsAuthorization' });

    expect(mockActions.startSwapRouteFinish).toHaveBeenCalledWith({ operationId: 'order', accountId: ACCOUNT_ID });
  });

  it.each([
    ['the token while nothing was swapped', { ...order, state: 'needsAttention' }, { depositTokenId: 'ton:dust' }],
    ['the native coin once the swap delivered', delivered, { depositTokenId: 'ton:native' }],
    ['the Futures balance once the deposit arrived', {
      ...delivered,
      steps: [{ id: 'swap', state: 'done' }, { id: 'deposit', state: 'done' }, { id: 'trade', state: 'failed' }],
    }, { isPaidFromBalance: true }],
  ] as const)('starts a stopped order over from its form, paid from %s, and clears it', (_, stopped, funding) => {
    operationViews.futuresRouteOrder.retry(stopped as ApiFuturesRouteOrderOperation);

    expect(mockActions.dismissOperation).toHaveBeenCalledWith({ id: 'order' });
    expect(mockActions.startPerpsTrade).toHaveBeenCalledWith({
      kind: 'open', assetId: BTC_ID, side: 'long', form: { leverage: 5, ...funding },
    });
  });

  it('starts a stopped increase over from the edit of the position, paid from where its funds are', () => {
    setGlobal(buildFuturesGlobal(true, true));
    const increase = { ...delivered, order: { ...delivered.order, kind: 'increase' } } as ApiFuturesRouteOrderOperation;

    operationViews.futuresRouteOrder.retry(increase);

    expect(mockActions.dismissOperation).toHaveBeenCalledWith({ id: 'order' });
    expect(mockActions.startPerpsTrade).toHaveBeenCalledWith({
      kind: 'edit', assetId: BTC_ID, form: { depositTokenId: 'ton:native' },
    });
  });

  it('opens no form for an increase whose position is gone, and keeps the stopped order', () => {
    const increase = { ...delivered, order: { ...delivered.order, kind: 'increase' } } as ApiFuturesRouteOrderOperation;

    operationViews.futuresRouteOrder.retry(increase);

    expect(mockActions.showError).toHaveBeenCalledWith({ error: 'This action is no longer available.' });
    expect(mockActions.dismissOperation).not.toHaveBeenCalled();
    expect(mockActions.startPerpsTrade).not.toHaveBeenCalled();
  });

  it('opens no form for a market that cannot be traded now, and keeps the stopped order', () => {
    setGlobal(buildFuturesGlobal(false));

    operationViews.futuresRouteOrder.retry(delivered);

    expect(mockActions.showError).toHaveBeenCalledWith({ error: 'This action is no longer available.' });
    expect(mockActions.dismissOperation).not.toHaveBeenCalled();
    expect(mockActions.startPerpsTrade).not.toHaveBeenCalled();
  });

  /** A wallet that trades Futures, with the BTC market open for trading or not, and with a position in it or not */
  function buildFuturesGlobal(isMarketAvailable: boolean, hasPosition = false) {
    const market = {
      id: BTC_ID,
      symbol: 'BTC',
      tradingAvailability: isMarketAvailable
        ? { isAvailable: true } : { isAvailable: false, reason: 'PerpsTradingUnavailable' },
    } as ApiPerpsMarketAsset;
    const global = updatePerpsMarket({
      ...INITIAL_STATE,
      isFuturesEnabled: true,
      currentAccountId: ACCOUNT_ID,
      accounts: {
        byId: {
          [ACCOUNT_ID]: { type: 'mnemonic', byChain: { ton: { address: 'ton' }, arbitrum: { address: '0x1' } } },
        },
      },
      byAccountId: { [ACCOUNT_ID]: {} },
    } as unknown as GlobalState, buildPerpsMarketFixture([market]));

    return updatePerpsSnapshot(global, ACCOUNT_ID, {
      ...buildPerpsMarketFixture(),
      positions: hasPosition ? [{
        id: `${ACCOUNT_ID}/${BTC_ID}`, assetId: BTC_ID, dex: '', side: 'long', size: '0.01', collateral: '100',
        raw: { coin: 'BTC', leverage: { type: 'isolated', value: 5 } },
      } as ApiPerpsAccountPosition] : [],
      totalEquity: '0',
      totalPnl: '0',
      timestamp: 1,
      unavailableDexs: [],
      tradingAvailability: { isAvailable: true },
    } as ApiPerpsSnapshot);
  }
});
