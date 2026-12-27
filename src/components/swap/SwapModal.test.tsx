import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';
import { getGlobal, setGlobal } from '../../global';

import type { ApiSwapRouteOperation } from '../../api/types';
import type { GlobalState, UserSwapToken } from '../../global/types';
import { SwapInputSource, SwapState, SwapType } from '../../global/types';

import { ETH, ETH_USDT_MAINNET, TRC20_USDT_MAINNET } from '../../config';

import AccountSwitcherPill from '../common/AccountSwitcherPill';
import TokenSelector from '../common/TokenSelector';
import SwapModal from './SwapModal';

const mockActions: Record<string, jest.Mock> = {};

jest.mock('../../global', () => {
  const getActions = () => new Proxy(mockActions, {
    get: (actions, name: string) => (actions[name] ??= jest.fn()),
  });

  return {
    ...jest.requireActual('../../global'),
    getActions,
    withGlobal: () => (Component: unknown) => Component,
  };
});
jest.mock('../../hooks/useLang', () => ({
  __esModule: true,
  default: () => Object.assign((key: string) => key, { code: 'en', isRtl: false }),
}));
jest.mock('../ui/Modal', () => ({ __esModule: true, default: ({ children }: { children: unknown }) => children }));
jest.mock('../ui/Transition', () => ({
  __esModule: true,
  default: ({ children, activeKey }: { children: (...args: unknown[]) => unknown; activeKey: number }) => (
    children(true, false, activeKey)
  ),
}));
jest.mock('../common/TokenSelector', () => ({ __esModule: true, default: jest.fn(() => undefined) }));
jest.mock('../common/AccountSwitcherPill', () => ({ __esModule: true, default: jest.fn(() => undefined) }));
jest.mock('../common/AccountSwitcherSlide', () => ({ __esModule: true, default: () => undefined }));
jest.mock('../common/TransactionBanner', () => ({ __esModule: true, default: () => undefined }));
jest.mock('../ui/ModalHeader', () => ({ __esModule: true, default: () => undefined }));
jest.mock('./SwapBlockchain', () => ({ __esModule: true, default: () => undefined }));
jest.mock('./SwapInitial', () => ({ __esModule: true, default: () => undefined }));
jest.mock('./SwapMfaConfirm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('./SwapPassword', () => ({ __esModule: true, default: () => undefined }));
jest.mock('./SwapWaitTokens', () => ({ __esModule: true, default: () => undefined }));
jest.mock('./TokenTrade', () => ({ __esModule: true, default: () => undefined }));

const TRON_USDT = { ...TRC20_USDT_MAINNET, amount: 0n, isPopular: true } as unknown as UserSwapToken;

describe('SwapModal picking the token to receive on the Sell screen', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    Object.keys(mockActions).forEach((name) => delete mockActions[name]);
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.runAllTimersAsync();
    root.remove();
    jest.useRealTimers();
  });

  it('keeps 100% the maximum, so the new pair leaves room for its own fee', async () => {
    await renderPicker({ tradeAmount: '24.12', amountIn: '24.11964', isMaxAmount: true });

    jest.mocked(TokenSelector).mock.calls.at(-1)![0].onTokenSelect(TRON_USDT);

    expect(mockActions.setSwapTokenOut).toHaveBeenCalledWith({ tokenId: TRON_USDT.tokenId });
    expect(mockActions.setTradeAmount).toHaveBeenCalledWith({ amount: '24.12', isMaxAmount: true });
  });

  it('keeps a typed amount as it is', async () => {
    await renderPicker({ tradeAmount: '10', amountIn: '10', isMaxAmount: false });

    jest.mocked(TokenSelector).mock.calls.at(-1)![0].onTokenSelect(TRON_USDT);

    expect(mockActions.setTradeAmount).toHaveBeenCalledWith({ amount: '10', isMaxAmount: false });
  });

  async function renderPicker(swap: Partial<GlobalState['currentSwap']>) {
    const currentSwap: GlobalState['currentSwap'] = {
      state: SwapState.SelectTokenTo,
      slippage: 5,
      tradeDirection: 'sell',
      tokenInId: ETH.tokenId,
      tokenOutId: ETH_USDT_MAINNET.tokenId,
      inputSource: SwapInputSource.In,
      ...swap,
    };

    TeactDOM.render(
      <SwapModal
        currentSwap={currentSwap}
        swapType={SwapType.OnChain}
        swapRoute="dex"
        accountId="0-mainnet"
        tradeCardCurrencies={['EUR']}
      />,
      root,
    );
    await jest.advanceTimersByTimeAsync(100);
  }
});

describe('SwapModal showing how a swap route goes', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    Object.keys(mockActions).forEach((name) => delete mockActions[name]);
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.runAllTimersAsync();
    root.remove();
    jest.useRealTimers();
  });

  it('lists each hop with where it swaps and what it swapped, and the status of the hop it stands at', async () => {
    await renderRoute(buildRoute());

    const steps = [...root.querySelectorAll('li')].map(({ textContent }) => textContent);
    expect(steps).toEqual([
      expect.stringMatching(/^DUST → GRAM\s*DeDust · 3 DUST → 1\.3 GRAM/),
      expect.stringMatching(/^GRAM → SOL\s*NEAR Intents · 1\.3 GRAM\$swap_route_hop_in_progress$/),
      'SOL → PUMP',
    ]);
    expect(getButtons()).toEqual(['Close']);
  });

  it('continues a route that waits for the user, as its banner does', async () => {
    await renderRoute(buildRoute({ state: 'needsAuthorization' }));

    clickButton('Continue');

    expect(mockActions.startSwapRouteFinish).toHaveBeenCalledWith({ operationId: 'route', accountId: '0-mainnet' });
  });

  it('starts a stopped route over from the form, as its banner does', async () => {
    const global = getGlobal();
    setGlobal({
      ...global,
      swapTokenInfo: { ...global.swapTokenInfo, byTokenId: { 'ton:dust': {}, 'solana:pump': {} } },
    } as unknown as GlobalState);
    await renderRoute(buildRoute({ state: 'needsAttention', error: { code: 'hop_not_sent', message: '' } }));

    clickButton('Retry');
    setGlobal(global);

    expect(mockActions.dismissOperation).toHaveBeenCalledWith({ id: 'route' });
    expect(mockActions.startSwap).toHaveBeenCalledWith({
      tokenInId: 'ton:dust', tokenOutId: 'solana:pump', amountIn: '3',
    });
  });

  function buildRoute(fields: Partial<ApiSwapRouteOperation> = {}): ApiSwapRouteOperation {
    const token = (tokenId: string, symbol: string) => ({ tokenId, symbol });
    return {
      id: 'route', kind: 'swapRoute', accountId: '0-mainnet', state: 'running', createdAt: 0, updatedAt: 0,
      steps: [{ id: 'hop1', state: 'done' }, { id: 'hop2', state: 'running' }, { id: 'hop3', state: 'pending' }],
      route: {
        from: token('ton:dust', 'DUST'), to: token('solana:pump', 'PUMP'),
        fromAmount: '3', toAmount: '373', toMinAmount: '288',
      },
      hops: [
        {
          from: token('ton:dust', 'DUST'), to: token('ton:native', 'GRAM'),
          route: 'dex', label: 'dedust-router-v2', fromAmount: '3', toAmount: '1.3',
        },
        {
          from: token('ton:native', 'GRAM'), to: token('solana:native', 'SOL'),
          route: 'cex', label: 'near-intents', fromAmount: '1.3',
        },
        { from: token('solana:native', 'SOL'), to: token('solana:pump', 'PUMP') },
      ],
      ...fields,
    };
  }

  async function renderRoute(routeOperation: ApiSwapRouteOperation) {
    TeactDOM.render(
      <SwapModal
        currentSwap={{ state: SwapState.RouteProgress, slippage: 5, routeOperationId: routeOperation.id }}
        swapType={SwapType.CrosschainInsideWallet}
        swapRoute="dex"
        routeOperation={routeOperation}
        accountId="0-mainnet"
        tradeCardCurrencies={['EUR']}
      />,
      root,
    );
    await jest.advanceTimersByTimeAsync(100);
  }

  function getButtons() {
    return [...root.querySelectorAll('button')].map(({ textContent }) => textContent);
  }

  function clickButton(label: string) {
    [...root.querySelectorAll('button')].find(({ textContent }) => textContent === label)!.click();
  }
});

describe('SwapModal opened by the mint to top up its token', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.runAllTimersAsync();
    root.remove();
    jest.useRealTimers();
  });

  it('offers no other account, as the mint waits for the tokens on its own', async () => {
    await renderForm({ mintCardType: 'gold', mintCardTokenId: ETH_USDT_MAINNET.tokenId });

    expect(AccountSwitcherPill).not.toHaveBeenCalled();
  });

  it('offers another account to a plain swap', async () => {
    await renderForm({});

    expect(AccountSwitcherPill).toHaveBeenCalled();
  });

  async function renderForm(swap: Partial<GlobalState['currentSwap']>) {
    TeactDOM.render(
      <SwapModal
        currentSwap={{
          state: SwapState.Initial,
          slippage: 5,
          tokenInId: ETH.tokenId,
          tokenOutId: ETH_USDT_MAINNET.tokenId,
          inputSource: SwapInputSource.In,
          ...swap,
        }}
        swapType={SwapType.OnChain}
        swapRoute="dex"
        accountId="0-mainnet"
        hasMultipleAccounts
        tradeCardCurrencies={['EUR']}
      />,
      root,
    );
    await jest.advanceTimersByTimeAsync(100);
  }
});
