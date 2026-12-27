import '../../../../tests/initFakeTimers';
import '../../../global/actions/api/perps';
import '../../../global/actions/ui/perps';
import '../../../global/actions/ui/settings';

import React from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';
import { getGlobal, setGlobal } from '../../../global';

import type {
  ApiPerpsFill, ApiPerpsMarketAsset, ApiPerpsOperation, ApiPerpsOrderOperation, ApiPerpsQuote,
} from '../../../api/types';

import { INITIAL_STATE } from '../../../global/initialState';
import { updateAccountState } from '../../../global/reducers';
import { updateAccountPerps, updatePerpsMarket } from '../../../global/reducers/perps';
import { formatTime } from '../../../util/dateFormat';
import { buildPerpsMarketFixture } from '../../../../tests/helpers/perpsMarket';

import AccountActivity from './AccountActivity';

jest.mock('../../../api', () => ({ callApi: jest.fn(), callApiWithThrow: jest.fn(), onApiReady: jest.fn() }));

const ACCOUNT_ID = '0-mainnet';
const ASSET = { id: 'hyperliquid:hl:BTC', name: 'BTC', symbol: 'BTC' } as ApiPerpsMarketAsset;
const NOW = new Date(2026, 11, 10, 22, 0).getTime();
const TODAY_CLOSE = new Date(2026, 11, 10, 21, 18).getTime();
const TODAY_OPEN = new Date(2026, 11, 10, 21, 15).getTime();
const YESTERDAY = new Date(2026, 11, 9, 15, 0).getTime();

describe('Futures activity', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    jest.setSystemTime(NOW);
    root = document.createElement('div');
    document.body.append(root);
    setActivity([
      buildFill('close', 'closed', TODAY_CLOSE),
      buildFill('open', 'opened', TODAY_OPEN),
      ...[0, 1, 2, 3, 4].map((index) => buildFill(`old-${index}`, 'opened', YESTERDAY - index * 60_000)),
    ]);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    root.remove();
  });

  it('lists every trade under the date of its day, with only the time in the row', async () => {
    TeactDOM.render(<AccountActivity />, root);
    await flushUi();

    const text = root.textContent!;
    expect(text).toContain('Today');
    expect(text).toContain('Yesterday');
    expect(text).toContain(formatTime(TODAY_CLOSE));
    expect(countRows()).toBe(7);
    expect(text).not.toContain('Show All Actions');
  });

  it('hides the amount and the caption of each trade behind a mask each while amounts are hidden', async () => {
    const global = getGlobal();
    setGlobal({ ...global, settings: { ...global.settings, isSensitiveDataHidden: true } });
    TeactDOM.render(<AccountActivity />, root);
    await flushUi();

    expect(root.querySelectorAll('canvas')).toHaveLength(2 * 7);
  });

  it('previews the three newest trades without dates, with the day of an older one, and offers the rest', async () => {
    const onShowAllClick = jest.fn();
    TeactDOM.render(<AccountActivity isPreview onShowAllClick={onShowAllClick} />, root);
    await flushUi();

    const text = root.textContent!;
    expect(countRows()).toBe(3);
    expect(text).not.toContain('Today');
    expect(text).not.toContain('Yesterday');
    expect(text).toContain(formatTime(TODAY_CLOSE));
    expect(text).toContain('Dec 9');

    const showAll = Array.from(root.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Show All Actions'));
    showAll!.click();
    expect(onShowAllClick).toHaveBeenCalledTimes(1);
  });

  it('previews as many trades as the menu in its Show All Actions row picks, and keeps the number', async () => {
    // The menu opens in the portal of the app
    const portals = document.createElement('div');
    portals.id = 'portals';
    document.body.append(portals);
    const onShowAllClick = jest.fn();
    TeactDOM.render(<AccountActivity isPreview onShowAllClick={onShowAllClick} />, root);
    await flushUi();

    root.querySelector<HTMLButtonElement>('button[aria-label="More"]')!.click();
    await flushUi();
    expect(onShowAllClick).not.toHaveBeenCalled();
    Array.from(document.body.querySelectorAll('button'))
      .find((button) => button.textContent === 'Top 5')!
      .click();
    // The list updates once the menu has finished closing
    await jest.advanceTimersByTimeAsync(1000);

    expect(countRows()).toBe(5);
    expect(getGlobal().settings.perpsActivityPreviewLimit).toBe(5);
    portals.remove();
  });

  describe('of a close that traded and stopped at sending its proceeds', () => {
    // Long enough ago that the order no longer stands in for a trade the history hasn't read yet
    const STOPPED_AT = NOW - 60 * 60_000;

    it('marks the trade itself as the close whose withdrawal failed, with no row of a withdrawal', async () => {
      setActivity([buildFill('close-trade', 'closed', STOPPED_AT + 1000, { oid: 1 })]);
      setStoppedClose({}, {});
      await renderActivity();

      const row = getCloseRow()!;
      expect(row.textContent).toContain('Withdrawal Failed');
      expect(row.querySelector('.icon-close-filled')).not.toBeNull();
      expect(root.textContent).not.toContain('Futures Withdrawal');
      expect(countRows()).toBe(1);
    });

    it('opens the order\'s status, where the failure and its Retry are, from the row of its trade', async () => {
      setActivity([buildFill('close-trade', 'closed', STOPPED_AT + 1000, { oid: 1 })]);
      setStoppedClose({}, {});
      await renderActivity();

      getCloseRow()!.click();
      await flushUi();

      expect(getGlobal().perps.trade).toMatchObject({ step: 'status', operationId: 'close-op' });
      expect(getGlobal().perps.openedActivity).toBeUndefined();
    });

    it('reads the close as done, beside where to look, when its withdrawal may have gone through', async () => {
      // Only the order, before the history lists its trade
      setActivity([]);
      setStoppedClose({}, {
        error: { code: 'withdrawal_uncertain', message: 'The app stopped while sending the withdrawal.' },
      });
      await renderActivity();

      const row = getCloseRow()!;
      expect(row.textContent).toContain('Check wallet activity');
      expect(row.textContent).not.toContain('Failed');
      expect(row.querySelector('.icon-close-filled')).toBeNull();
      expect(root.textContent).not.toContain('Futures Withdrawal');
    });

    it('captions the profit its review expects as expected until its trade is read', async () => {
      // Only the order, before the history lists its trade
      setActivity([]);
      setStoppedClose({}, {});
      setGlobal(updateAccountState(getGlobal(), ACCOUNT_ID, {
        perpsReceipts: {
          'close-op': { quote: { kind: 'close', side: 'long', leverage: 2, profitLoss: '0.28' } as ApiPerpsQuote },
        },
      }));
      await renderActivity();

      expect(getCloseRow()!.textContent).toContain('Est. Profit');
    });

    it('marks the close as failed to withdraw when the Futures operation still waits to send it', async () => {
      // Only the order, before the history lists its trade
      setActivity([]);
      setStoppedClose({ state: 'partial', stage: 'withdrawal', error: 'PerpsWithdrawalRejected' }, {});
      await renderActivity();

      expect(getCloseRow()!.textContent).toContain('Withdrawal Failed');
      expect(root.textContent).not.toContain('In Progress');
    });

    it('marks the close as failed to withdraw for an order the app sent with no long operation', async () => {
      // Only the order, before the history lists its trade
      setActivity([]);
      setStoppedClose({
        state: 'failed', stage: 'withdrawal', orderStatus: 'filled', error: 'PerpsWithdrawalRejected',
      });
      await renderActivity();

      expect(getCloseRow()!.textContent).toContain('Withdrawal Failed');
      expect(root.textContent).not.toContain('Futures Withdrawal');
    });

    it('leaves the stop out once the history lists the order as a failed row of its own', async () => {
      setActivity([{ ...buildFill('failed-close', 'closed', STOPPED_AT + 1000, { oid: 1 }), status: 'failed' }]);
      setStoppedClose({}, {});
      await renderActivity();

      expect(root.textContent).not.toContain('Withdrawal Failed');
      expect(root.textContent).toContain('Failed');
    });

    /** The Futures operation as the app keeps it, and the long operation of the order unless `record` is left out */
    function setStoppedClose(operation: Partial<ApiPerpsOperation>, record?: Partial<ApiPerpsOrderOperation>) {
      const perpsOperation = {
        id: 'close-op',
        accountId: ACCOUNT_ID,
        assetId: ASSET.id,
        kind: 'close',
        state: 'completed',
        stage: 'finished',
        createdAt: STOPPED_AT,
        orderId: 1,
        withdrawalAmount: '12',
        error: 'Withdrawal failed',
        ...operation,
      } as ApiPerpsOperation;
      const longOperation = record && {
        id: perpsOperation.id,
        kind: 'perpsOrder',
        accountId: ACCOUNT_ID,
        state: 'needsAttention',
        steps: [{ id: 'trade', state: 'done' }, { id: 'withdrawal', state: 'failed' }],
        createdAt: STOPPED_AT,
        updatedAt: STOPPED_AT + 2000,
        error: { code: 'withdrawal_failed', message: 'Withdrawal failed' },
        order: {
          kind: 'close',
          assetId: ASSET.id,
          address: '0x1',
          amount: '20',
          withdrawalAmount: '12',
          result: { orderId: 1 },
        },
        ...record,
      } as ApiPerpsOrderOperation;
      const quote = { kind: 'close', side: 'long', leverage: 2, estimatedReceiveAmount: '20' } as ApiPerpsQuote;

      setGlobal(updateAccountState(getGlobal(), ACCOUNT_ID, {
        perpsOperations: { [perpsOperation.id]: perpsOperation },
        perpsReceipts: { [perpsOperation.id]: { quote } },
        operations: longOperation && [longOperation],
      }));
    }

    async function renderActivity() {
      TeactDOM.render(<AccountActivity />, root);
      await flushUi();
    }

    function getCloseRow() {
      return Array.from(root.querySelectorAll('button'))
        .find((button) => button.textContent?.includes('Closed BTC'));
    }
  });

  describe('of an order that failed', () => {
    const FAILED_AT = NOW - 60 * 60_000;

    beforeEach(() => {
      setActivity([buildFailedTrade('closed')]);
    });

    it('shows what a failed close expected to realize, captioned as an estimate, as while it ran', async () => {
      setFailedOrder('close', { profitLoss: '1.25', estimatedReceiveAmount: '20' }, 7);
      await renderActivity();

      const row = getFailedRow()!;
      expect(row.textContent).toContain('Est. Profit');
      expect(row.textContent).toContain('1.25');
      expect(row.textContent).not.toContain('40');
    });

    it('shows no amount for a failed close without a review', async () => {
      setFailedOrder('close', undefined, 7);
      await renderActivity();

      const row = getFailedRow()!;
      expect(row.textContent).not.toContain('$');
      expect(row.textContent).not.toContain('Est.');
    });

    it('shows the margin a failed open was to put in on its failed trade too', async () => {
      setActivity([buildFailedTrade('opened')]);
      setFailedOrder('open', { estimatedCollateral: '20' }, 7);
      await renderActivity();

      const row = getFailedRow()!;
      expect(row.textContent).toContain('Invested');
      expect(row.textContent).toContain('20');
      expect(row.textContent).not.toContain('40');
    });

    it('lists a failed open that never traded as failed, with the margin it was to put in', async () => {
      setActivity([]);
      // The exchange refused it, as the demo's failing open
      setFailedOrder('open', { estimatedCollateral: '20' }, undefined, 'PerpsOrderRejected');
      await renderActivity();

      const row = getFailedRow()!;
      expect(row.textContent).toContain('Invested');
      expect(row.textContent).toContain('20');
    });

    it('leaves out an order that only sent the user back to the review, as it moved nothing', async () => {
      setActivity([]);
      setFailedOrder('open', { estimatedCollateral: '20' }, undefined, 'PerpsQuoteExpired');
      await renderActivity();

      expect(getFailedRow()).toBeUndefined();
    });

    /** The trade of the order, which the history lists as failed, at twice what the order was to put in */
    function buildFailedTrade(eventKind: ApiPerpsFill['eventKind']): ApiPerpsFill {
      return {
        ...buildFill('failed-trade', eventKind, FAILED_AT + 1000, { oid: 7, notional: '40' }),
        status: 'failed',
      };
    }

    function setFailedOrder(
      kind: 'open' | 'close', quote?: Partial<ApiPerpsQuote>, orderId?: number, error = 'Order failed',
    ) {
      const operation = {
        id: 'failed-op',
        accountId: ACCOUNT_ID,
        assetId: ASSET.id,
        kind,
        state: 'failed',
        stage: 'finished',
        createdAt: FAILED_AT,
        orderId,
        error,
      } as ApiPerpsOperation;

      setGlobal(updateAccountState(getGlobal(), ACCOUNT_ID, {
        perpsOperations: { [operation.id]: operation },
        perpsReceipts: quote
          ? { [operation.id]: { quote: { kind, side: 'long', leverage: 2, ...quote } as ApiPerpsQuote } }
          : {},
      }));
    }

    async function renderActivity() {
      TeactDOM.render(<AccountActivity />, root);
      await flushUi();
    }

    function getFailedRow() {
      return Array.from(root.querySelectorAll('button'))
        .find((button) => button.textContent?.includes('Failed'));
    }
  });

  function countRows() {
    return Array.from(root.querySelectorAll('button'))
      .filter((button) => /(Opened|Closed) BTC/.test(button.textContent ?? '')).length;
  }
});

function setActivity(fills: ApiPerpsFill[]) {
  const global = updatePerpsMarket({
    ...INITIAL_STATE,
    settings: { ...INITIAL_STATE.settings, animationLevel: 0 },
    isFuturesEnabled: true,
    currentAccountId: ACCOUNT_ID,
    accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: { arbitrum: { address: '0x1' } } } } },
  }, buildPerpsMarketFixture([ASSET]));

  setGlobal(updateAccountPerps(global, ACCOUNT_ID, { history: { fills } }));
}

function buildFill(
  activityId: string, eventKind: ApiPerpsFill['eventKind'], time: number, fill?: Partial<ApiPerpsFill>,
): ApiPerpsFill {
  return {
    activityId,
    assetId: ASSET.id,
    coin: ASSET.name,
    time,
    feeToken: 'USDC',
    eventKind,
    positionSide: 'long',
    leverage: 2,
    collateralBefore: eventKind === 'opened' ? undefined : '12',
    collateralAfter: eventKind === 'opened' ? '12' : '0',
    netPnl: eventKind === 'closed' ? '-0.12' : undefined,
    ...fill,
  };
}

async function flushUi() {
  await jest.advanceTimersByTimeAsync(100);
}
