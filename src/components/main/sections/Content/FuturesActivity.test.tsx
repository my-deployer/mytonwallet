import '../../../../global/actions/api/perps';

import React from '../../../../lib/teact/teact';
import TeactDOM from '../../../../lib/teact/teact-dom';
import { getActions } from '../../../../global';

import type {
  ApiFuturesActivity, ApiPerpsFill, ApiPerpsMarketAsset, ApiTokenWithPrice,
} from '../../../../api/types';
import type { PerpsWithdrawalStop } from '../../../../global/helpers/perps';
import type { PerpsCurrency } from '../../../../global/types';

import { ARBITRUM_USDC_MAINNET } from '../../../../config';
import { formatTime } from '../../../../util/dateFormat';
import { pause } from '../../../../util/schedulers';

import FuturesActivity from './FuturesActivity';

jest.mock('../../../../lib/tlottie/TLottie.async', () => {
  const animation = {
    changeData: jest.fn(),
    goToFirstFrame: jest.fn(),
    isPlaying: jest.fn(() => false),
    pause: jest.fn(),
    play: jest.fn(),
    playSegment: jest.fn(),
    removeView: jest.fn(),
    setColor: jest.fn(),
    setNoLoop: jest.fn(),
    setSharedCanvasCoords: jest.fn(),
    setSpeed: jest.fn(),
  };

  return {
    ensureTLottie: jest.fn(() => Promise.resolve({ init: jest.fn(() => animation) })),
    getTLottie: jest.fn(() => ({ init: jest.fn(() => animation) })),
  };
});

const TOKEN: ApiTokenWithPrice = {
  ...ARBITRUM_USDC_MAINNET,
  priceUsd: 1,
  percentChange24h: 0,
};

const USD: PerpsCurrency = { code: 'USD', rate: '1' };

function makeFuturesActivity(patch: Partial<ApiFuturesActivity> = {}): ApiFuturesActivity {
  return {
    kind: 'perps',
    id: 'journal-1::backend-perps',
    timestamp: 1_800_000_000_000,
    status: 'pendingTrusted',
    direction: 'deposit',
    stage: 'pending',
    source: 'bridge',
    tokenId: TOKEN.tokenId,
    amount: '12',
    hashes: ['0xburn'],
    operation: {
      kind: 'open', positionId: 'position-1', assetId: 'hyperliquid:hl:BTC', side: 'long', leverage: 2,
    },
    ...patch,
  } as ApiFuturesActivity;
}

// The close of the 2x Long BTC: the wallet received 16.93 USDC, and the trade lost 0.079 before its fee of 0.041
function makeClosedFuturesActivity() {
  return makeFuturesActivity({
    id: 'journal-3::backend-perps',
    status: 'completed',
    direction: 'withdraw',
    stage: 'withdrawn',
    amount: '16.93',
    operation: {
      kind: 'close',
      positionId: 'position-1',
      assetId: 'hyperliquid:hl:BTC',
      side: 'long',
      leverage: 2,
      orderId: 303,
      realizedPnl: '-0.079',
    },
  } as Partial<ApiFuturesActivity>);
}

function makeFill(patch: Partial<ApiPerpsFill>): ApiPerpsFill {
  return {
    activityId: 'trade-1',
    assetId: 'hyperliquid:hl:BTC',
    coin: 'BTC',
    time: 1_800_000_000_000,
    feeToken: 'USDC',
    eventKind: 'closed',
    positionSide: 'long',
    leverage: 2,
    ...patch,
  };
}

const CLOSE_FILL = makeFill({
  activityId: 'journal-3', oid: 303, closedPnl: '-0.079', fee: '0.041', netPnl: '-0.12',
});

describe('FuturesActivity', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(() => {
    TeactDOM.render(undefined, root);
    root.remove();
  });

  async function render(
    row: ApiFuturesActivity,
    {
      perpsFill, perpsExpectedPnl, perpsWithdrawalStop, perpsAssetsById, perpsCurrency = USD, isSensitiveDataHidden,
      isPreview, onClick,
    }: {
      perpsFill?: ApiPerpsFill;
      perpsExpectedPnl?: string;
      perpsWithdrawalStop?: PerpsWithdrawalStop;
      isSensitiveDataHidden?: boolean;
      isPreview?: boolean;
      perpsAssetsById?: Record<string, ApiPerpsMarketAsset>;
      perpsCurrency?: PerpsCurrency;
      onClick?: (id: string) => void;
    } = {},
  ) {
    TeactDOM.render(
      <FuturesActivity
        activity={row}
        tokensByTokenId={{ [TOKEN.tokenId]: TOKEN }}
        perpsAssetsById={perpsAssetsById}
        perpsCurrency={perpsCurrency}
        perpsFill={perpsFill}
        perpsExpectedPnl={perpsExpectedPnl}
        perpsWithdrawalStop={perpsWithdrawalStop}
        isSensitiveDataHidden={isSensitiveDataHidden}
        isPreview={isPreview}
        appTheme="light"
        onClick={onClick}
      />,
      root,
    );
    await pause(0);

    return root.textContent ?? '';
  }

  it('names the trade, its leverage and its side as the Futures feed does, under way and done', async () => {
    const underWay = await render(makeFuturesActivity());
    expect(underWay).toContain('Opening BTC');
    expect(underWay).toContain('2x Long');
    expect(underWay).toContain('In Progress');

    const done = await render(makeClosedFuturesActivity());
    expect(done).toContain('Closed BTC');
    expect(done).toContain('2x Long');
    expect(done).not.toContain('In Progress');
  });

  it('shows the time of the trade and leaves its day to the date above it', async () => {
    const text = await render(makeClosedFuturesActivity());

    expect(text).toContain(formatTime(1_800_000_000_000));
    expect(text).not.toContain('Today');
  });

  it('shows the day of a trade older than twelve hours in a preview, which has no dates above its rows', async () => {
    jest.useFakeTimers({ now: new Date(2027, 0, 16, 12, 0), advanceTimers: true });

    try {
      const text = await render({ ...makeClosedFuturesActivity(), timestamp: new Date(2027, 0, 15, 8, 0).getTime() }, {
        isPreview: true,
      });

      expect(text).toContain('Jan 15');
      expect(text).not.toContain('08:00');
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows the loss of a close after the trading fee, as the Futures feed does, and no tokens', async () => {
    const text = await render(makeClosedFuturesActivity(), { perpsFill: CLOSE_FILL });

    expect(text).toContain('Loss');
    expect(text).toContain('0.12');
    expect(text).not.toContain('0.079');
    expect(text).not.toContain('16.93');
    expect(text).not.toContain('USDC');
  });

  it('shows the margin an increase put in, not what the wallet sent', async () => {
    const row = makeFuturesActivity({
      id: 'journal-2::backend-perps',
      status: 'completed',
      stage: 'executed',
      amount: '5.56',
      operation: {
        kind: 'increase', positionId: 'position-1', assetId: 'hyperliquid:hl:BTC', side: 'long', leverage: 2,
      },
    } as Partial<ApiFuturesActivity>);
    const fill = makeFill({
      activityId: 'journal-2', eventKind: 'increased', collateralBefore: '12', collateralAfter: '17',
    });

    const text = await render(row, { perpsFill: fill });

    expect(text).toContain('$5');
    expect(text).not.toContain('5.56');
    expect(text).toContain('Invested');
  });

  it('shows what reaches the wallet in the base currency until the Futures history has the trade', async () => {
    // 16.93 USDC is €8.47, rounded as the Futures feed rounds amounts
    const close = await render(makeClosedFuturesActivity(), { perpsCurrency: { code: 'EUR', rate: '0.5' } });
    expect(close).toContain('€8');
    expect(close).not.toContain('16.93');
    expect(close).not.toContain('USDC');
    expect(close).not.toContain('Loss');

    // A new row, since the row on screen rolls its amount to a new one
    TeactDOM.render(undefined, root);
    const open = await render(makeFuturesActivity());
    expect(open).toContain('$12');
    expect(open).toContain('Invested');
  });

  it('shows the result a close under way expects, as the user reviewed it, until the trade comes', async () => {
    const underWay = { ...makeClosedFuturesActivity(), status: 'pendingTrusted', stage: 'withdrawPending' } as
      ApiFuturesActivity;

    const text = await render(underWay, { perpsExpectedPnl: '0.28' });

    expect(text).toMatch(/\+\s?\$0\.28/);
    expect(text).toContain('Est. Profit');
    expect(text).not.toContain('$16');
  });

  it('shows the deposit credited after the bridge fee as what an opening under way puts in', async () => {
    // 10.6 USDC reached the Futures account of the 12 sent, and Invested keeps its cents
    const text = await render(makeFuturesActivity({
      amount: '12',
      deposit: { grossAmount: '12', bridgeFee: '1.4', creditedAmount: '10.6' },
    } as Partial<ApiFuturesActivity>));

    expect(text).toContain('$10.6');
    expect(text).not.toContain('$12');
    expect(text).toContain('Invested');
  });

  it('shows what the wallet sent with no caption for a finished opening whose trade is not loaded', async () => {
    const text = await render(makeFuturesActivity({
      status: 'completed',
      stage: 'executed',
    } as Partial<ApiFuturesActivity>));

    expect(text).toContain('$12');
    expect(text).not.toContain('Invested');
  });

  it('hides the amount and its caption behind a mask each while amounts are hidden', async () => {
    await render(makeClosedFuturesActivity(), { perpsFill: CLOSE_FILL, isSensitiveDataHidden: true });
    expect(root.querySelectorAll('canvas')).toHaveLength(2);

    await render(makeFuturesActivity(), { isSensitiveDataHidden: true });
    expect(root.querySelectorAll('canvas')).toHaveLength(2);
  });

  it('shows no amount for an order that brought the wallet nothing and whose trade is not loaded', async () => {
    const text = await render(makeFuturesActivity({
      status: 'completed',
      direction: 'withdraw',
      stage: 'executed',
      amount: '16.93',
      operation: { kind: 'close', positionId: 'position-1', assetId: 'hyperliquid:hl:BTC', side: 'long' },
    } as Partial<ApiFuturesActivity>));

    expect(text).toContain('Closed BTC');
    expect(text).not.toContain('16.93');
  });

  it.each([
    [false, 'Withdrawal Failed'],
    [true, 'Check wallet activity'],
  ])('tells beside a close that traded whether its withdrawal failed or may have gone through (%s)', async (
    isUncertain, state,
  ) => {
    const text = await render(makeFuturesActivity({
      status: 'completed',
      direction: 'withdraw',
      stage: 'executed',
      operation: { kind: 'close', positionId: 'position-1', assetId: 'hyperliquid:hl:BTC', side: 'long' },
    } as Partial<ApiFuturesActivity>), { perpsWithdrawalStop: { isUncertain, operationId: 'close-op' } });

    expect(text).toContain('Closed BTC');
    expect(text).toContain(state);
    expect(text).not.toContain('Futures Withdrawal');
    expect(Boolean(root.querySelector('.icon-close-filled'))).toBe(!isUncertain);
  });

  it('opens the status of a close whose withdrawal stopped, where its Retry is, not the row\'s screen', async () => {
    const openPerpsOperation = jest.spyOn(getActions(), 'openPerpsOperation').mockImplementation(() => undefined);
    const onClick = jest.fn();
    await render(makeFuturesActivity({
      status: 'completed',
      direction: 'withdraw',
      stage: 'executed',
      operation: { kind: 'close', positionId: 'position-1', assetId: 'hyperliquid:hl:BTC', side: 'long' },
    } as Partial<ApiFuturesActivity>), {
      perpsWithdrawalStop: { isUncertain: false, operationId: 'close-op' },
      onClick,
    });

    root.querySelector('button')!.click();

    expect(openPerpsOperation).toHaveBeenCalledWith({ operationId: 'close-op' });
    expect(onClick).not.toHaveBeenCalled();
    openPerpsOperation.mockRestore();
  });

  it('names a transfer that belongs to no trade, with the tokens the wallet sent', async () => {
    const text = await render(makeFuturesActivity({ operation: undefined }));

    expect(text).toContain('Futures Deposit');
    expect(text).toContain('12');
    expect(text).toContain('USDC');
  });
});
