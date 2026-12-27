import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';

import type { AgentThreadListItemV2 } from '../../api/agentV2/protocol/types';
import type { ApiPerpsAccountPosition, ApiPerpsMarketAsset } from '../../api/types';
import type { PerpsCurrency, UserToken } from '../../global/types';
import type { SearchResult } from './types';

import { WHOLE_PART_DELIMITER } from '../../config';
import { pause } from '../../util/schedulers';

import SearchResultItem from './SearchResultItem';

jest.mock('../../hooks/useLang', () => {
  const lang = Object.assign((key: string) => key, { code: 'en' });
  return { __esModule: true, default: () => lang };
});

// Teact renders a change on the next frame
const RENDER_DELAY_MS = 50;
const DIGEST_DAY = '2026-11-16T10:00:00Z';

const BTC_MARKET = {
  id: 'hyperliquid:hl:BTC',
  symbol: 'BTC',
  displayName: 'Bitcoin',
  chain: 'hyperliquid',
  szDecimals: 5,
  context: { markPx: '64000.18' },
} as ApiPerpsMarketAsset;

const USD: PerpsCurrency = { code: 'USD', rate: '1' };

// 1 234.56 tokens of a jetton whose display precision is 0, as Notcoin's is
const CHEAP_TOKEN = {
  tokenId: 'ton-cheap',
  chain: 'ton',
  name: 'Cheap',
  symbol: 'CHEAP',
  decimals: 9,
  precision: 0,
  amount: 1_234_560_000_000n,
  price: 0.5,
  priceUsd: 0.5,
  totalValue: '617.28',
  change24h: 0,
  percentChange24h: 0,
} as UserToken;

let root: HTMLDivElement;

async function renderResult(result: SearchResult) {
  TeactDOM.render(
    <SearchResultItem id="row" result={result} baseCurrency="USD" perpsCurrency={USD} onOpen={jest.fn()} />,
    root,
  );
  await pause(RENDER_DELAY_MS);
}

beforeEach(() => {
  root = document.createElement('div');
  document.body.append(root);
});

afterEach(async () => {
  TeactDOM.render(undefined, root);
  await pause(RENDER_DELAY_MS);
  root.remove();
});

describe('SearchResultItem of a chat', () => {
  it('shows the preview under the title of a digest discussion, as the Agent\'s list does', async () => {
    const thread = { id: 'digest', lastActivityAt: DIGEST_DAY, digest: { windowEnd: DIGEST_DAY } };
    await renderResult({ kind: 'chat', item: { thread, preview: 'Toncoin rose by 5%' } as AgentThreadListItemV2 });

    expect(root.textContent).toContain('$agent_digest_discussion_title');
    expect(root.textContent).toContain('Toncoin rose by 5%');
  });
});

describe('SearchResultItem of a token', () => {
  it('shows a held amount of 10 or more with at most the token\'s display precision', async () => {
    await renderResult({ kind: 'token', token: CHEAP_TOKEN });

    expect(root.textContent).toContain(`1${WHOLE_PART_DELIMITER}234 CHEAP`);
  });
});

describe('SearchResultItem of a typed address', () => {
  const address = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';

  it('names the chain of a token found by its contract address', async () => {
    await renderResult({ kind: 'token', token: CHEAP_TOKEN });
    expect(root.textContent).not.toContain('TON');

    await renderResult({ kind: 'token', token: CHEAP_TOKEN, isAtAddress: true });
    expect(root.textContent).toContain('TON · $0.5');
  });

  it('names every chain of a wallet that several share', async () => {
    await renderResult({ kind: 'externalWallet', chains: ['ethereum', 'base'], address });

    expect(root.textContent).toContain('Ethereum, Base');
  });

  it('offers to repeat a failed lookup', async () => {
    const onOpen = jest.fn();
    const result: SearchResult = { kind: 'retryLookup', target: 'token' };
    TeactDOM.render(
      <SearchResultItem id="row" result={result} baseCurrency="USD" perpsCurrency={USD} onOpen={onOpen} />, root,
    );
    await pause(RENDER_DELAY_MS);

    expect(root.textContent).toBe('Failed to LoadRetry');
    root.querySelector<HTMLElement>('[role="option"]')!.click();
    expect(onOpen).toHaveBeenCalledWith(result);
  });
});

describe('SearchResultItem of a Futures market', () => {
  function render(position?: ApiPerpsAccountPosition) {
    return renderResult({ kind: 'futuresMarket', asset: BTC_MARKET, position });
  }

  // The row holds the icon, the name with the price under it, and the end column
  function getParts() {
    const [, text, end] = root.querySelector('[role="option"]')!.children;

    return { text: text.textContent, end: end.textContent };
  }

  it('shows the name, the mark price and the ticker of a market without a position', async () => {
    await render();

    expect(getParts()).toEqual({ text: `Bitcoin$64${WHOLE_PART_DELIMITER}000`, end: 'BTC' });
  });

  it.each([
    ['long', 5, 'Long 5x'],
    ['short', 20, 'Short 20x'],
  ] as const)('shows the side, the leverage and the value of a %s position', async (side, leverage, label) => {
    await render(makePosition(side, leverage));

    // The value reads as on the position's screen: up to two fraction digits, cut down
    expect(getParts().end).toBe(`${label}$1${WHOLE_PART_DELIMITER}250.5`);
  });
});

function makePosition(side: ApiPerpsAccountPosition['side'], leverage: number) {
  return {
    id: 'position',
    assetId: BTC_MARKET.id,
    side,
    equity: '1250.5',
    raw: { leverage: { value: leverage } },
  } as ApiPerpsAccountPosition;
}
