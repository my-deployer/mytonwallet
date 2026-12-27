import '../../../../tests/initFakeTimers';
import '../../../global/actions/api/perps';
import '../../../global/actions/ui/misc';

import React from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';
import { setGlobal } from '../../../global';

import type { ApiPerpsAccountPosition, ApiPerpsFill, ApiPerpsMarketAsset } from '../../../api/types';
import type { PerpsAccountSnapshot } from '../../../global/types';

import { INITIAL_STATE } from '../../../global/initialState';
import { updateAccountPerps, updatePerpsMarket } from '../../../global/reducers/perps';
import { buildPerpsMarketFixture } from '../../../../tests/helpers/perpsMarket';

import MarketActivity from './MarketActivity';

jest.mock('../../../api', () => ({ callApi: jest.fn(), callApiWithThrow: jest.fn(), onApiReady: jest.fn() }));

const ACCOUNT_ID = '0-mainnet';
const ASSET = { id: 'hyperliquid:hl:BTC', name: 'BTC', symbol: 'BTC' } as ApiPerpsMarketAsset;
const NOW = new Date(2026, 11, 10, 22, 0).getTime();
const EARLIER_OPENED_AT = new Date(2026, 11, 8, 10, 0).getTime();
const CURRENT_OPENED_AT = new Date(2026, 11, 10, 12, 0).getTime();
const POSITION = {
  id: 'position-1', assetId: ASSET.id, side: 'long', size: '0.6', raw: { entryPx: '100', leverage: { value: 2 } },
} as ApiPerpsAccountPosition;

// The current position opened and grew five times; an earlier one opened and closed two days before
const FILLS: ApiPerpsFill[] = [
  ...[5, 4, 3, 2, 1].map((step) => buildFill(`increase-${step}`, 'increased', {
    time: CURRENT_OPENED_AT + step * 60_000, positionOpenedAt: CURRENT_OPENED_AT, sizeAfter: String((step + 1) / 10),
  })),
  buildFill('open', 'opened', {
    time: CURRENT_OPENED_AT, positionOpenedAt: CURRENT_OPENED_AT, sizeAfter: '0.1', px: '100',
  }),
  buildFill('earlier-close', 'closed', { time: EARLIER_OPENED_AT + 60_000, positionOpenedAt: EARLIER_OPENED_AT }),
  buildFill('earlier-open', 'opened', { time: EARLIER_OPENED_AT, positionOpenedAt: EARLIER_OPENED_AT }),
];

describe('Trades of a market', () => {
  let root: HTMLDivElement;
  let observers: { callback: IntersectionObserverCallback; targets: Element[] }[];
  const OriginalIntersectionObserver = global.IntersectionObserver;

  beforeEach(() => {
    observers = [];
    global.IntersectionObserver = class {
      targets: Element[] = [];

      constructor(callback: IntersectionObserverCallback) {
        observers.push({ callback, targets: this.targets });
      }

      observe(target: Element) {
        this.targets.push(target);
      }

      unobserve() {}

      disconnect() {
        this.targets.length = 0;
      }
    } as unknown as typeof IntersectionObserver;
    jest.setSystemTime(NOW);
    root = document.createElement('div');
    document.body.append(root);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    root.remove();
    global.IntersectionObserver = OriginalIntersectionObserver;
  });

  it('lists every trade of the market, those of closed positions too, under the dates of their days', async () => {
    setMarket(POSITION);
    TeactDOM.render(<MarketActivity assetId={ASSET.id} />, root);
    await flushUi();

    expect(countRows()).toBe(8);
    expect(root.textContent).toContain('Closed BTC');
    expect(root.textContent).toContain('Today');
    expect(getButton('Show All Actions')).toBeUndefined();
  });

  it('lists every trade of the market without a position', async () => {
    setMarket();
    TeactDOM.render(<MarketActivity assetId={ASSET.id} />, root);
    await flushUi();

    expect(countRows()).toBe(8);
  });

  it('loads older trades as the list scrolls to its end', async () => {
    const { callApi } = jest.requireMock('../../../api');
    setMarket(undefined, FILLS, 'next-page');
    TeactDOM.render(<MarketActivity assetId={ASSET.id} />, root);
    await flushUi();

    intersectLoader();
    await flushUi();

    expect(callApi).toHaveBeenCalledWith(
      'perpsGetAssetDetail', ACCOUNT_ID, ASSET.id, { cursor: 'next-page' }, expect.anything(),
    );
  });

  it('shows no trades without any', async () => {
    setMarket(POSITION, []);
    TeactDOM.render(<MarketActivity assetId={ASSET.id} />, root);
    await flushUi();

    expect(root.textContent).toBe('');
  });

  function intersectLoader() {
    for (const { callback, targets } of observers) {
      if (targets.length) {
        callback(targets.map((target) => ({ target, isIntersecting: true }) as IntersectionObserverEntry), {} as never);
      }
    }
  }

  function countRows() {
    return Array.from(root.querySelectorAll('button'))
      .filter((button) => /(Opened|Increased|Closed) BTC/.test(button.textContent ?? '')).length;
  }

  function getButton(text: string) {
    return Array.from(root.querySelectorAll('button')).find((button) => button.textContent?.includes(text));
  }
});

function setMarket(position?: ApiPerpsAccountPosition, fills = FILLS, nextCursor?: string) {
  const global = updatePerpsMarket({
    ...INITIAL_STATE,
    settings: { ...INITIAL_STATE.settings, animationLevel: 0 },
    isFuturesEnabled: true,
    currentAccountId: ACCOUNT_ID,
    accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: { arbitrum: { address: '0x1' } } } } },
  }, buildPerpsMarketFixture([ASSET]));

  setGlobal(updateAccountPerps(global, ACCOUNT_ID, {
    snapshot: { positions: position ? [position] : [], unavailableDexs: [], timestamp: NOW } as unknown as
      PerpsAccountSnapshot,
    marketDetailById: { [ASSET.id]: { asset: ASSET, history: { fills, nextCursor } } },
  }));
}

function buildFill(
  activityId: string, eventKind: ApiPerpsFill['eventKind'], patch: Partial<ApiPerpsFill>,
): ApiPerpsFill {
  return {
    activityId,
    assetId: ASSET.id,
    coin: ASSET.name,
    time: NOW,
    feeToken: 'USDC',
    eventKind,
    positionSide: 'long',
    leverage: 2,
    ...patch,
  };
}

async function flushUi() {
  await jest.advanceTimersByTimeAsync(100);
}
