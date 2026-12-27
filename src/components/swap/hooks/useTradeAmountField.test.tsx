import '../../../../tests/initFakeTimers';

import React from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';

import useTradeAmountField from './useTradeAmountField';

describe('useTradeAmountField', () => {
  let root: HTMLDivElement;
  let field: ReturnType<typeof useTradeAmountField>;
  const onAmountChange = jest.fn();

  function Probe({ tradeAmount, price }: { tradeAmount?: string; price: number }) {
    field = useTradeAmountField({
      tradeAmount, price, isTokenUnit: false, currencyDecimals: 2, tokenDecimals: 9, onAmountChange,
    });

    return <div>{field.inputValue}</div>;
  }

  async function render(tradeAmount?: string, price = 1.5) {
    TeactDOM.render(<Probe tradeAmount={tradeAmount} price={price} />, root);
    await jest.advanceTimersByTimeAsync(50);
  }

  beforeEach(() => {
    onAmountChange.mockClear();
    root = document.createElement('div');
    document.body.append(root);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.runAllTimersAsync();
    root.remove();
  });

  it('keeps the next edit when the previous amount comes back from the global state', async () => {
    await render();
    field.handleInputChange('1.23');
    await jest.advanceTimersByTimeAsync(500);
    expect(onAmountChange).toHaveBeenCalledWith('0.82');

    field.handleInputChange('1.2');
    await render('0.82');
    expect(root.textContent).toBe('1.2');

    await jest.advanceTimersByTimeAsync(500);
    expect(onAmountChange).toHaveBeenLastCalledWith('0.8');
  });

  it('recalculates pending fiat input when only the price changes', async () => {
    await render();
    field.handleInputChange('1.2');
    await jest.advanceTimersByTimeAsync(50);
    await render(undefined, 2);
    await jest.advanceTimersByTimeAsync(500);

    expect(root.textContent).toBe('1.2');
    expect(onAmountChange).toHaveBeenCalledTimes(1);
    expect(onAmountChange).toHaveBeenCalledWith('0.6');
  });

  it('replaces a pending edit when an external amount and price arrive together', async () => {
    await render();
    field.handleInputChange('1.23');
    await render('2', 3);
    await jest.advanceTimersByTimeAsync(500);

    expect(root.textContent).toBe('6');
    expect(onAmountChange).not.toHaveBeenCalled();
  });

  it('sends the pending edit once when leaving for the asset picker', async () => {
    await render('2');
    field.handleInputChange('1.2');
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(50);
    expect(onAmountChange).toHaveBeenCalledWith('0.8');

    await jest.advanceTimersByTimeAsync(500);
    expect(onAmountChange).toHaveBeenCalledTimes(1);
  });
});
