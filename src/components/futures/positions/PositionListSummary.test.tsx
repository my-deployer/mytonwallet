import '../../../../tests/initFakeTimers';
import '../../../global/actions/ui/misc';

import React from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';
import { getGlobal, setGlobal } from '../../../global';

import { INITIAL_STATE } from '../../../global/initialState';

import PositionListSummary from './PositionListSummary';

jest.mock('../../../api', () => ({ callApi: jest.fn(), callApiWithThrow: jest.fn() }));

describe('Futures totals while the balance is hidden', () => {
  let root: HTMLDivElement;

  beforeAll(() => {
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: Promise.resolve() } });
  });

  afterAll(() => {
    Reflect.deleteProperty(document, 'fonts');
  });

  beforeEach(() => {
    root = document.createElement('div');
    document.body.append(root);
    setGlobal({
      ...INITIAL_STATE,
      settings: { ...INITIAL_STATE.settings, animationLevel: 0, isSensitiveDataHidden: true },
    });
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    root.remove();
  });

  it('shows the total alone for a few seconds after a tap and keeps the balance hidden', async () => {
    TeactDOM.render(<PositionListSummary totalEquity="1500" totalPnl="25" totalReturnOnEquity="0.02" />, root);
    await flushUi();
    expect(getTotal(root).getAttribute('aria-hidden')).toBe('true');

    getTotal(root).click();
    await flushUi();
    expect(getTotal(root).getAttribute('aria-hidden')).toBe('false');
    expect(getGlobal().settings.isSensitiveDataHidden).toBe(true);

    await jest.advanceTimersByTimeAsync(5000);
    expect(getTotal(root).getAttribute('aria-hidden')).toBe('true');
  });

  it('shows the total with its cents and the profit or loss as the total less what it invests', async () => {
    setGlobal({ ...getGlobal(), settings: { ...getGlobal().settings, isSensitiveDataHidden: undefined } });
    // $12.4198 invested shows as $12.42 and the total of $11.0198 as $11.01, so the loss reads $1.41, not $1.40
    TeactDOM.render(
      <PositionListSummary totalEquity="11.0198" totalPnl="-1.4" totalReturnOnEquity="-0.11" isPnlShownDifference />,
      root,
    );
    await flushUi();

    expect(getTotal(root).textContent).toContain('11.01');
    expect(root.textContent).toContain('$1.41');
  });
});

function getTotal(container: HTMLElement) {
  return container.querySelector<HTMLElement>('.rounded-font')!.parentElement!;
}

async function flushUi() {
  await jest.advanceTimersByTimeAsync(100);
}
