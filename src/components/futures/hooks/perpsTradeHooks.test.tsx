import '../../../global/actions/api/perps';
import '../../../global/actions/api/perpsTrade';
import '../../../global/actions/ui/perps';

import React from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';
import { getActions, getGlobal, setGlobal } from '../../../global';

import type { PerpsTradeState } from '../../../global/types';
import type { PerpsCoinUnit } from './usePerpsAmountInput';

import { Big } from '../../../lib/big.js';
import { INITIAL_STATE } from '../../../global/initialState';
import { pause } from '../../../util/schedulers';
import { callApiWithThrow } from '../../../api';
import usePerpsAmountInput from './usePerpsAmountInput';
import usePerpsTradeQuotes from './usePerpsTradeQuotes';

jest.mock('../../../api', () => ({ callApi: jest.fn(), callApiWithThrow: jest.fn(), onApiReady: jest.fn() }));

jest.mock('../../../global', () => ({
  ...jest.requireActual('../../../global'),
  getActions: jest.fn(),
}));

const TRADE = {
  id: 'trade-1',
  kind: 'edit',
  step: 'form',
  amount: '1000',
  error: 'PerpsInsufficientUsdc',
} as PerpsTradeState;

const loadPerpsTradePreview = jest.fn();

let root: HTMLDivElement;

function TradeQuotes({ trade = TRADE, usdcBalance = 0n, depositBalance = 0n }: {
  trade?: PerpsTradeState;
  usdcBalance?: bigint;
  depositBalance?: bigint;
}) {
  usePerpsTradeQuotes(trade, true, usdcBalance, 0n, depositBalance);

  return undefined;
}

beforeEach(() => {
  jest.mocked(getActions).mockReturnValue({
    loadPerpsTradePreview,
    loadPerpsFundingRequirements: jest.fn(),
  } as unknown as ReturnType<typeof getActions>);
  loadPerpsTradePreview.mockClear();
  // The estimate waits while the window is in the background, which jsdom reports until it gets focus
  window.dispatchEvent(new Event('focus'));
  root = document.createElement('div');
  document.body.appendChild(root);
});

afterEach(() => {
  jest.useRealTimers();
  TeactDOM.render(undefined, root);
  root.remove();
});

it('compounds percentage adjustments before the form renders again', () => {
  const onChange = jest.fn();
  let input!: ReturnType<typeof usePerpsAmountInput>;

  function Amount({ value }: { value: string }) {
    input = usePerpsAmountInput(value, { code: 'USD', rate: '1' }, onChange);
    return undefined;
  }

  TeactDOM.render(<Amount value="29.93" />, root);
  input.adjustAmount(25);
  input.adjustAmount(25);
  expect(onChange.mock.calls).toEqual([['37.41'], ['46.76']]);

  TeactDOM.render(<Amount value="40" />, root);
  input.adjustAmount(-5);
  expect(onChange).toHaveBeenLastCalledWith('38');
});

it('restores the typed cents when returning to the margin draft after review', () => {
  let input!: ReturnType<typeof usePerpsAmountInput>;
  let trade: PerpsTradeState = { ...TRADE, kind: 'margin', amount: '15', currentAmount: '15' };

  function Amount({ draft }: { draft: PerpsTradeState }) {
    input = usePerpsAmountInput(draft.amount, { code: 'EUR', rate: '0.9' }, (value, typedAmount) => {
      trade = { ...draft, amount: value ?? '', typedAmount };
    }, undefined, draft);
    return undefined;
  }

  TeactDOM.render(<Amount draft={trade} />, root);
  input.onChange('13.51');
  expect(trade.amount).toBe('15.01');
  TeactDOM.render(undefined, root);
  TeactDOM.render(<Amount draft={trade} />, root);
  expect(input.value).toBe('13.51');
});

it('keeps the exact amount of cut off coins when the edit form opens again', async () => {
  let input!: ReturnType<typeof usePerpsAmountInput>;
  let trade: PerpsTradeState = { ...TRADE, kind: 'edit', amount: '125.01', currentAmount: '100' };
  const buildCoin = (price: number): PerpsCoinUnit => ({
    symbol: 'BTC',
    decimals: 8,
    toDollars: (size) => (Math.floor(Number(size) * price * 100) / 100).toFixed(2),
    toSize: (dollars) => (Math.floor(Number(dollars) / price * 1e8) / 1e8).toFixed(8),
  });

  function Amount({ draft, coin }: { draft: PerpsTradeState; coin: PerpsCoinUnit }) {
    input = usePerpsAmountInput(draft.amount, { code: 'USD', rate: '1' }, (value, typedAmount) => {
      trade = { ...draft, amount: value ?? '', typedAmount };
    }, coin, draft);
    return undefined;
  }

  TeactDOM.render(<Amount draft={trade} coin={buildCoin(103_000)} />, root);
  input.toggleUnit();
  expect(trade).toMatchObject({ amount: '125.01', typedAmount: { text: '0.00121368', unit: 'coin' } });

  // The review takes the form's place, and going back opens the form anew at the same price
  TeactDOM.render(undefined, root);
  TeactDOM.render(<Amount draft={trade} coin={buildCoin(103_000)} />, root);
  await pause(50);
  expect(trade.amount).toBe('125.01');

  // Another price: 0.00121368 × 104,000 = 126.2227
  TeactDOM.render(<Amount draft={trade} coin={buildCoin(104_000)} />, root);
  await pause(50);
  expect(trade.amount).toBe('126.22');
});

it('does not bring back the amount before a toggle once the same coins are typed anew', () => {
  let input!: ReturnType<typeof usePerpsAmountInput>;
  let trade: PerpsTradeState = { ...TRADE, kind: 'edit', amount: '125.01', currentAmount: '100' };
  // $125.01 is 0.0012136 of a $103,000 coin, which is worth $125.00
  const coin: PerpsCoinUnit = {
    symbol: 'BTC',
    decimals: 7,
    toDollars: (size) => Big(size).times(103_000).round(2, Big.roundDown).toFixed(),
    toSize: (dollars) => Big(dollars).div(103_000).round(7, Big.roundDown).toFixed(),
  };

  function Amount({ draft }: { draft: PerpsTradeState }) {
    input = usePerpsAmountInput(draft.amount, { code: 'USD', rate: '1' }, (value, typedAmount) => {
      trade = { ...trade, amount: value ?? '', typedAmount };
    }, coin, draft);
    return undefined;
  }

  function act(action: () => void) {
    action();
    TeactDOM.render(<Amount draft={trade} />, root);
  }

  TeactDOM.render(<Amount draft={trade} />, root);
  act(() => input.toggleUnit());
  expect(trade).toMatchObject({ amount: '125.01', typedAmount: { text: '0.0012136', unit: 'coin' } });
  act(() => input.toggleUnit());
  expect(trade.amount).toBe('125.01');

  act(() => input.toggleUnit());
  act(() => input.onChange('0.001213'));
  act(() => input.onChange('0.0012136'));
  expect(trade.amount).toBe('125');
  act(() => input.toggleUnit());
  expect(trade.amount).toBe('125');
});

it('keeps the coins of an edit as typed when a lower price needs fewer digits', () => {
  let input!: ReturnType<typeof usePerpsAmountInput>;
  const draft: PerpsTradeState = {
    ...TRADE, kind: 'edit', amount: '1234.57', currentAmount: '100', typedAmount: { text: '0.01234567', unit: 'coin' },
  };
  const coin: PerpsCoinUnit = { symbol: 'BTC', decimals: 7, toDollars: () => '1234.55', toSize: () => '0.0123457' };

  function Amount() {
    input = usePerpsAmountInput(draft.amount, { code: 'USD', rate: '1' }, jest.fn(), coin, draft);
    return undefined;
  }

  TeactDOM.render(<Amount />, root);
  expect(input.value).toBe('0.01234567');
  expect(input.decimals).toBe(8);
});

describe('usePerpsAmountInput in coins', () => {
  // BTC at $100,000 with 2x leverage: a coin of size takes $50,000 of collateral, and sizes have 5 decimals
  function buildBtcUnit(marginPrice: number): PerpsCoinUnit {
    return {
      symbol: 'BTC',
      decimals: 5,
      toDollars: (size) => Big(size).times(marginPrice).round(2, Big.roundDown).toFixed(),
      toSize: (dollars, rounding = Big.roundDown) => Big(dollars).div(marginPrice).round(5, rounding).toFixed(),
    };
  }

  const USD = { code: 'USD' as const, rate: '1' };
  let input!: ReturnType<typeof usePerpsAmountInput>;

  function Amount({ value, coin, onChange, margin }: {
    value: string;
    coin?: PerpsCoinUnit;
    margin?: string;
    onChange: (value?: string) => void;
  }) {
    input = usePerpsAmountInput(value, USD, onChange, coin,
      margin ? { currentAmount: margin } : undefined);
    return undefined;
  }

  it('shows the size of the typed collateral after a toggle, and the typed text after a toggle back', () => {
    const onChange = jest.fn();
    const coin = buildBtcUnit(50_000);
    TeactDOM.render(<Amount value="" coin={coin} onChange={onChange} />, root);

    input.onChange('10.01');
    TeactDOM.render(<Amount value="10.01" coin={coin} onChange={onChange} />, root);
    input.toggleUnit();
    // 0.0002002 BTC is cut to the 5 decimals of a size, which takes $10
    expect(onChange).toHaveBeenLastCalledWith('10');
    TeactDOM.render(<Amount value="10" coin={coin} onChange={onChange} />, root);
    expect(input.isCoinUnit).toBe(true);
    expect(input.value).toBe('0.0002');
    expect(input.decimals).toBe(5);

    TeactDOM.render(<Amount value="15" margin="15" onChange={onChange} />, root);
    input.onChange('13');
    TeactDOM.render(<Amount value="10" coin={coin} onChange={onChange} />, root);
    input.toggleUnit();
    expect(onChange).toHaveBeenLastCalledWith('10.01');
    TeactDOM.render(<Amount value="10.01" coin={coin} onChange={onChange} />, root);
    expect(input.isCoinUnit).toBe(false);
    expect(input.value).toBe('10.01');
  });

  it('keeps a typed size when the price changes, and asks for the collateral it takes now', async () => {
    const onChange = jest.fn();
    TeactDOM.render(<Amount value="" coin={buildBtcUnit(50_000)} onChange={onChange} />, root);
    input.toggleUnit();
    TeactDOM.render(<Amount value="" coin={buildBtcUnit(50_000)} onChange={onChange} />, root);

    input.onChange('0.0002');
    expect(onChange).toHaveBeenLastCalledWith('10');
    TeactDOM.render(<Amount value="10" coin={buildBtcUnit(50_000)} onChange={onChange} />, root);

    // BTC at $110,000
    TeactDOM.render(<Amount value="10" coin={buildBtcUnit(55_000)} onChange={onChange} />, root);
    // The effect that follows the price runs after the render
    await pause(50);
    expect(onChange).toHaveBeenLastCalledWith('11');
    TeactDOM.render(<Amount value="11" coin={buildBtcUnit(55_000)} onChange={onChange} />, root);
    expect(input.value).toBe('0.0002');

    // An external reset replaces the typed size. A later price tick must leave the reset collateral alone.
    TeactDOM.render(<Amount value="5" coin={buildBtcUnit(55_000)} onChange={onChange} />, root);
    TeactDOM.render(<Amount value="5" coin={buildBtcUnit(60_000)} onChange={onChange} />, root);
    await pause(50);
    expect(onChange).toHaveBeenLastCalledWith('11');
    expect(input.value).toBe('0.00008');
  });

  it('toggles back to the collateral the size takes now, not the amount typed before a price change', async () => {
    const onChange = jest.fn();
    TeactDOM.render(<Amount value="" coin={buildBtcUnit(50_000)} onChange={onChange} />, root);
    input.onChange('10');
    TeactDOM.render(<Amount value="10" coin={buildBtcUnit(50_000)} onChange={onChange} />, root);
    input.toggleUnit();
    TeactDOM.render(<Amount value="10" coin={buildBtcUnit(50_000)} onChange={onChange} />, root);
    expect(input.value).toBe('0.0002');

    // BTC at $110,000: the size of 0.0002 BTC takes $11 now
    TeactDOM.render(<Amount value="10" coin={buildBtcUnit(55_000)} onChange={onChange} />, root);
    await pause(50);
    TeactDOM.render(<Amount value="11" coin={buildBtcUnit(55_000)} onChange={onChange} />, root);

    input.toggleUnit();
    expect(onChange).toHaveBeenLastCalledWith('11');
    TeactDOM.render(<Amount value="11" coin={buildBtcUnit(55_000)} onChange={onChange} />, root);
    expect(input.isCoinUnit).toBe(false);
    expect(input.value).toBe('11');
  });

  it('toggles back to the size the collateral opens now, not the size typed before a leverage change', () => {
    const onChange = jest.fn();
    TeactDOM.render(<Amount value="" coin={buildBtcUnit(50_000)} onChange={onChange} />, root);
    input.toggleUnit();
    TeactDOM.render(<Amount value="" coin={buildBtcUnit(50_000)} onChange={onChange} />, root);
    input.onChange('0.0002');
    TeactDOM.render(<Amount value="10" coin={buildBtcUnit(50_000)} onChange={onChange} />, root);
    input.toggleUnit();
    TeactDOM.render(<Amount value="10" coin={buildBtcUnit(50_000)} onChange={onChange} />, root);
    expect(input.value).toBe('10');

    // 1x leverage: a coin of size takes $100,000, so $10 opens 0.0001 BTC
    TeactDOM.render(<Amount value="10" coin={buildBtcUnit(100_000)} onChange={onChange} />, root);

    input.toggleUnit();
    expect(onChange).toHaveBeenLastCalledWith('10');
    TeactDOM.render(<Amount value="10" coin={buildBtcUnit(100_000)} onChange={onChange} />, root);
    expect(input.isCoinUnit).toBe(true);
    expect(input.value).toBe('0.0001');
  });

  it('switches back to the base currency for an amount set from a percentage', () => {
    const onChange = jest.fn();
    const coin = buildBtcUnit(50_000);
    TeactDOM.render(<Amount value="40" coin={coin} onChange={onChange} />, root);
    input.toggleUnit();
    TeactDOM.render(<Amount value="40" coin={coin} onChange={onChange} />, root);
    expect(input.value).toBe('0.0008');

    input.adjustAmount(-5);
    expect(onChange).toHaveBeenLastCalledWith('38');
    TeactDOM.render(<Amount value="38" coin={coin} onChange={onChange} />, root);
    expect(input.isCoinUnit).toBe(false);
    expect(input.value).toBe('38');
  });
});

describe('usePerpsTradeQuotes', () => {
  it('estimates again when the missing funds arrive, since the lack of them stops the refresh', async () => {
    TeactDOM.render(<TradeQuotes usdcBalance={0n} />, root);
    await pause(400);
    loadPerpsTradePreview.mockClear();

    TeactDOM.render(<TradeQuotes usdcBalance={2_000_000_000n} />, root);
    await pause(400);

    expect(loadPerpsTradePreview).toHaveBeenCalledTimes(1);
  });

  it('estimates again when the picked Near Intents token arrives, since its lack stops the refresh', async () => {
    const trade = { ...TRADE, depositTokenId: 'ton-usdt', error: 'PerpsInsufficientDeposit' } as PerpsTradeState;
    TeactDOM.render(<TradeQuotes trade={trade} depositBalance={0n} />, root);
    await pause(400);
    loadPerpsTradePreview.mockClear();

    TeactDOM.render(<TradeQuotes trade={trade} depositBalance={2_000_000n} />, root);
    await pause(400);

    expect(loadPerpsTradePreview).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, 'Insufficient liquidity'])('polls after a pending estimate ends (error: %s)', async (error) => {
    jest.useFakeTimers();
    const idleTrade = { ...TRADE, error };

    TeactDOM.render(<TradeQuotes trade={{ ...idleTrade, isPreviewLoading: true }} />, root);
    await jest.advanceTimersByTimeAsync(400);
    loadPerpsTradePreview.mockClear();

    await jest.advanceTimersByTimeAsync(25_000);
    expect(loadPerpsTradePreview).not.toHaveBeenCalled();

    TeactDOM.render(<TradeQuotes trade={idleTrade} />, root);
    await jest.advanceTimersByTimeAsync(10_500);
    expect(loadPerpsTradePreview).toHaveBeenCalledTimes(1);
  });

  it('rechecks an opening budget when the book recovers without waiting for the timer', async () => {
    jest.useFakeTimers();
    const trade: PerpsTradeState = { ...TRADE, kind: 'open', amount: '12', error: 'PerpsBookUnavailable' };
    TeactDOM.render(<TradeQuotes trade={trade} />, root);
    await jest.advanceTimersByTimeAsync(400);
    loadPerpsTradePreview.mockClear();

    TeactDOM.render(<TradeQuotes trade={{ ...trade, previewBookPrice: '0.056' }} />, root);
    await jest.advanceTimersByTimeAsync(100);
    expect(loadPerpsTradePreview).toHaveBeenCalledTimes(1);

    TeactDOM.render(<TradeQuotes trade={{ ...trade, error: 'Insufficient liquidity' }} />, root);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(loadPerpsTradePreview).toHaveBeenCalledTimes(2);
  });

  it('checks the spending budget on input and refreshes wallet funding independently', async () => {
    jest.useFakeTimers();
    const actions = jest.requireActual<typeof import('../../../global')>('../../../global').getActions();
    jest.mocked(getActions).mockReturnValue(actions);
    const trade: PerpsTradeState = {
      id: 'trade-1', kind: 'open', step: 'form', accountId: '0-mainnet', assetId: 'hyperliquid:hl:BTC',
      side: 'long', amount: '', leverage: 2, fundingSource: 'balance',
    };
    setGlobal({
      ...INITIAL_STATE, currentAccountId: trade.accountId, perps: { ...INITIAL_STATE.perps, trade },
    });
    (callApiWithThrow as jest.Mock).mockImplementation((method: string) => Promise.resolve(
      method === 'perpsGetFundingRequirements'
        ? { usdcBalance: '50' }
        : { accountId: trade.accountId, assetId: trade.assetId, kind: 'open', id: '' },
    ));
    TeactDOM.render(<TradeQuotes trade={trade} />, root);
    await jest.advanceTimersByTimeAsync(400);

    actions.setPerpsTradeAmount({ amount: '20' });
    await jest.advanceTimersByTimeAsync(400);
    expect(getGlobal().perps.trade).toMatchObject({ fundingSource: 'bridge', funding: { usdcBalance: '50' } });
    TeactDOM.render(<TradeQuotes trade={getGlobal().perps.trade} />, root);
    await jest.advanceTimersByTimeAsync(400);
    actions.setPerpsTradeAmount({ amount: '25' });
    actions.setPerpsTradeLeverage({ leverage: 5 });
    await jest.advanceTimersByTimeAsync(400);
    TeactDOM.render(<TradeQuotes trade={getGlobal().perps.trade} />, root);

    const request = ['perpsGetFundingRequirements', trade.accountId, expect.objectContaining({ amount: '0' })];
    const first = ['perpsPreviewOpen', trade.accountId, expect.objectContaining({ amount: '20', leverage: 2 })];
    const second = ['perpsPreviewOpen', trade.accountId, expect.objectContaining({ amount: '25', leverage: 5 })];
    await jest.advanceTimersByTimeAsync(29_000);
    expect(jest.mocked(callApiWithThrow).mock.calls).toEqual([request, first, second]);
    await jest.advanceTimersByTimeAsync(1000);
    const refreshes = jest.mocked(callApiWithThrow).mock.calls.slice(3);
    expect(refreshes).toHaveLength(2);
    expect(refreshes).toEqual(expect.arrayContaining([request, second]));
  });

  it('keeps a failed Review visible until the user edits the order', async () => {
    jest.useFakeTimers();
    const trade = { ...TRADE, error: undefined };
    TeactDOM.render(<TradeQuotes trade={{ ...trade, isPreparing: true }} />, root);
    await jest.advanceTimersByTimeAsync(400);
    TeactDOM.render(<TradeQuotes trade={{ ...trade, error: 'PerpsPositionExists' }} />, root);
    await jest.advanceTimersByTimeAsync(11_000);
    expect(loadPerpsTradePreview).not.toHaveBeenCalled();

    TeactDOM.render(<TradeQuotes trade={{ ...trade, amount: '20' }} />, root);
    await jest.advanceTimersByTimeAsync(400);
    expect(loadPerpsTradePreview).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['swap routers are unavailable', 'Swap routers are unavailable'],
    ['no provider quotes the payment token', 'PerpsRouteUnavailable'],
  ])('retries when %s without changing the draft', async (_, error) => {
    jest.useFakeTimers();
    const loadingTrade: PerpsTradeState = { ...TRADE, error: undefined, isPreviewLoading: true };

    TeactDOM.render(<TradeQuotes trade={loadingTrade} />, root);
    await jest.advanceTimersByTimeAsync(400);
    loadPerpsTradePreview.mockClear();

    const unavailableTrade: PerpsTradeState = {
      ...loadingTrade, isPreviewLoading: undefined, error,
    };
    TeactDOM.render(<TradeQuotes trade={unavailableTrade} />, root);
    await jest.advanceTimersByTimeAsync(19_000);
    expect(loadPerpsTradePreview).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1_500);
    expect(loadPerpsTradePreview).toHaveBeenCalledTimes(1);
  });
});
