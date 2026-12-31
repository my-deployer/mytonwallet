import '../../../../tests/initFakeTimers';
import '../../../global/actions/ui/misc';
import '../../../global/actions/api/perps';
import '../../../global/actions/api/perpsBalanceDeposit';
import '../../../global/actions/api/perpsTrade';
import '../../../global/actions/api/wallet';
import '../../../global/actions/ui/perps';

import React, { beginHeavyAnimation } from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';
import { getActions, getGlobal, setGlobal } from '../../../global';

import type {
  ApiPerpsAccountPosition, ApiPerpsDepositAsset, ApiPerpsMarketAsset, ApiPerpsQuote,
} from '../../../api/types';

import { ARBITRUM_USDC_MAINNET } from '../../../config';
import { INITIAL_STATE } from '../../../global/initialState';
import { updatePerpsMarket, updatePerpsSnapshot, updatePerpsTrade } from '../../../global/reducers/perps';
import { buildPerpsMarketFixture } from '../../../../tests/helpers/perpsMarket';
import { callApi, callApiWithThrow } from '../../../api';

import TradeModal from './TradeModal';

jest.mock('../../../api', () => ({ callApi: jest.fn(), callApiWithThrow: jest.fn(), onApiReady: jest.fn() }));

const ACCOUNT_ID = '0-mainnet';
const ASSET_ID = 'hyperliquid:hl:BTC';
const ARBITRUM_USDC = ARBITRUM_USDC_MAINNET.tokenId;
const DUST = 'ton:EQDUST';
const GRAM = 'ton:native';

// $20 of DUST at $0.02 is 1000 DUST. Its swap delivers 20 GRAM for 0.3 GRAM of network fee and leaves 0.5 GRAM in
// the wallet, so the order is paid by a deposit of 19.5 GRAM, which costs 0.16 GRAM more.
const ROUTED_PREVIEW = {
  id: '', accountId: ACCOUNT_ID, assetId: ASSET_ID,
  kind: 'open', side: 'long', leverage: 2, isCross: false,
  inputAmount: '13.5', collateral: '13.5', notional: '27', markPrice: '100000', size: '0.00027',
  paymentAmount: '14.3', bridgeFee: '0', funding: 'nearIntents', spendBudget: '20',
  createdAt: Date.now(), expiresAt: Date.now() + 60_000,
  originNetworkFee: { amount: '0.16', symbol: 'GRAM' },
  networkFeeLimit: { amount: '200000000', isUsdc: false },
  swapDeposit: {
    tokenId: GRAM, symbol: 'GRAM', decimals: 9, blockchain: 'ton', amountIn: '19.5', amountOut: '14.3',
  },
  route: {
    tokenId: DUST, symbol: 'DUST', decimals: 9, amountIn: '1000',
    quote: {
      routeId: 'route-1', toAmount: '20', toMinAmount: '19', spendAmount: '19.5', spendMinAmount: '18.5',
      networkFeeByChain: { ton: '0.3' },
    },
  },
  openPayment: {
    amount: '1000',
    transferAmount: '1000',
    networkFee: { tokenId: GRAM, amount: '0.3', symbol: 'GRAM', requiredBalance: '300000000', canHideIfCovered: false },
  },
} as unknown as ApiPerpsQuote;

// The position has $100 of collateral at 10x, and the edit asks for $120: the $20 it adds buy 1000 DUST, whose swap
// leaves 19.5 GRAM for a deposit that credits 14.3 USDC
const POSITION = {
  id: `${ACCOUNT_ID}/${ASSET_ID}`, assetId: ASSET_ID, dex: '', side: 'long', size: '0.01', collateral: '100',
  equity: '100',
  raw: {
    coin: 'BTC', szi: '0.01', leverage: { type: 'isolated', value: 10 }, marginUsed: '100', positionValue: '1000',
    entryPx: '100000', liquidationPx: '90500', unrealizedPnl: '0',
  },
} as unknown as ApiPerpsAccountPosition;
const ROUTED_INCREASE_PREVIEW = {
  id: '', accountId: ACCOUNT_ID, assetId: ASSET_ID,
  kind: 'increase', side: 'long', leverage: 10, previousLeverage: 10, isCross: false,
  inputAmount: '114.3', collateral: '114.3', previousCollateral: '100', estimatedCollateral: '114.3',
  previousSize: '0.01', size: '0.01143', notional: '1143', previousNotional: '1000', markPrice: '100000',
  paymentAmount: '14.3', bridgeFee: '0', funding: 'nearIntents',
  createdAt: Date.now(), expiresAt: Date.now() + 60_000,
  originNetworkFee: { amount: '0.16', symbol: 'GRAM' },
  swapDeposit: ROUTED_PREVIEW.swapDeposit,
  route: ROUTED_PREVIEW.route,
} as unknown as ApiPerpsQuote;

// The wallet holds no ETH, so the paymaster takes 0.030016 USDC of network fee: the $12 budget keeps it with its 1%
// reserve, 0.030317 USDC, and transfers 11.969683 USDC
const USDC_PREVIEW = {
  id: '', accountId: ACCOUNT_ID, assetId: ASSET_ID,
  kind: 'open', side: 'long', leverage: 2, isCross: false,
  inputAmount: '11.969683', collateral: '11.969683', notional: '23.94', markPrice: '100000', size: '0.00024',
  paymentAmount: '11.969683', bridgeFee: '0', spendBudget: '12', estimatedNetworkFeeUsdc: '0.030016',
  createdAt: Date.now(), expiresAt: Date.now() + 60_000,
  networkFeeLimit: { amount: '30317', isUsdc: true },
  openPayment: { amount: '12', transferAmount: '11.969683' },
} as unknown as ApiPerpsQuote;

const DUST_ASSET = {
  tokenId: DUST, symbol: 'DUST', name: 'Dust', decimals: 9, blockchain: 'ton', contract: 'EQDUST', image: '',
  priceUsd: 0.02, sources: ['route'],
} as ApiPerpsDepositAsset;
const GRAM_ASSET = {
  tokenId: GRAM, symbol: 'GRAM', name: 'Gram', decimals: 9, blockchain: 'ton', image: '',
  priceUsd: 0.75, sources: ['nearIntents'],
} as ApiPerpsDepositAsset;

describe('Futures payment by a token that pays through a route', () => {
  let root: HTMLDivElement;
  let portals: HTMLDivElement;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(callApiWithThrow).mockReset();
    jest.mocked(callApiWithThrow).mockImplementation(((method: string) => Promise.resolve(
      method === 'perpsPreviewOpen' ? ROUTED_PREVIEW
        : method === 'perpsPreviewOrder' ? ROUTED_INCREASE_PREVIEW : undefined,
    )) as typeof callApiWithThrow);
    jest.mocked(callApi).mockImplementation(((method: string) => (
      Promise.resolve(method === 'perpsGetDepositAssets' ? [GRAM_ASSET, DUST_ASSET] : undefined)
    )) as typeof callApi);
    root = document.createElement('div');
    portals = document.createElement('div');
    portals.id = 'portals';
    document.body.append(root, portals);
    window.dispatchEvent(new Event('focus'));
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    root.remove();
    portals.remove();
  });

  it('pays the token and the network fee of its swap, whatever the order then deposits of the coin', async () => {
    // The wallet holds 1 GRAM: enough for the swap's fee, and far from the 19.5 GRAM the swap will bring
    setForm({ [DUST]: 2000_000000000n, [GRAM]: 1_000000000n });
    TeactDOM.render(<TradeModal />, root);
    await jest.advanceTimersByTimeAsync(1000);

    expect(callApiWithThrow).toHaveBeenCalledWith('perpsPreviewOpen', ACCOUNT_ID, expect.objectContaining({
      amount: '20', depositFrom: expect.objectContaining({ tokenId: DUST }),
    }));
    // The thousands are set apart by a narrow no-break space
    expect(getPaymentRow(portals)).toBe('1\u202f000 DUST');
    // It costs less than $0.50
    expect(getNetworkFee(portals)).toBeUndefined();
    expect(getButton('Continue').disabled).toBe(false);
  });

  it.each<[string, () => void]>([
    ['the amount is cleared', () => getActions().setPerpsTradeAmount({ amount: '' })],
    ['another token pays', () => getActions().setPerpsTradeFundingSource({ depositTokenId: GRAM })],
  ])('keeps a network fee of $0.50 or more in view while the next estimate loads, until %s', async (_, drop) => {
    setForm({ [DUST]: 2000_000000000n, [GRAM]: 1_000000000n });
    setTokenPrice(GRAM, 2);
    TeactDOM.render(<TradeModal />, root);
    await jest.advanceTimersByTimeAsync(1000);
    expect(getPaymentRow(portals)).toBe('1\u202f000 DUST');
    expect(getNetworkFee(portals)).toBe('Fee ~ 0.3 GRAM');

    jest.mocked(callApiWithThrow).mockImplementation((() => new Promise(() => undefined)) as typeof callApiWithThrow);
    getActions().setPerpsTradeAmount({ amount: '30' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(getGlobal().perps.trade).toMatchObject({ amount: '30', isPreviewLoading: true });
    expect(getNetworkFee(portals)).toBe('Fee ~ 0.3 GRAM');

    drop();
    await jest.advanceTimersByTimeAsync(1000);
    expect(getNetworkFee(portals)).toBeUndefined();
  });

  it('drops the network fee of an increase as soon as the amount becomes smaller than the current one', async () => {
    setForm({ [DUST]: 2000_000000000n, [GRAM]: 1_000000000n }, 'edit');
    setTokenPrice(GRAM, 2);
    TeactDOM.render(<TradeModal />, root);
    await jest.advanceTimersByTimeAsync(1000);
    expect(getNetworkFee(portals)).toBe('Fee ~ 0.3 GRAM');

    jest.mocked(callApiWithThrow).mockImplementation((() => new Promise(() => undefined)) as typeof callApiWithThrow);
    getActions().setPerpsTradeAmount({ amount: '130' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(getNetworkFee(portals)).toBe('Fee ~ 0.3 GRAM');

    getActions().setPerpsTradeAmount({ amount: '80' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(getNetworkFee(portals)).toBeUndefined();
  });

  it('keeps the arrows of the payment row while Review loads, though the row no longer opens the picker', async () => {
    setForm({ [DUST]: 2000_000000000n, [GRAM]: 1_000000000n });
    TeactDOM.render(<TradeModal />, root);
    await jest.advanceTimersByTimeAsync(1000);
    const getArrows = () => findPaymentLabel(portals).parentElement!.querySelector('.icon-expand');
    expect(getArrows()).not.toBeNull();
    expect(findPaymentLabel(portals).closest('button')).not.toBeNull();

    const global = getGlobal();
    setGlobal({ ...global, perps: { ...global.perps, trade: { ...global.perps.trade!, isPreparing: true } } });
    await jest.advanceTimersByTimeAsync(1000);
    expect(getArrows()).not.toBeNull();
    expect(findPaymentLabel(portals).closest('button')).toBeNull();
  });

  it.each([
    // The exchange takes the token itself, and a route swaps it first
    ['16.615724495', false, '16.62 GRAM'],
    ['27.655095', true, '27.66 DUST'],
    ['0.012345678', true, '0.012 DUST'],
  ])('reads a payment of %s short, whether a route swaps it: %s', async (amountIn, hasRoute, expected) => {
    const { route, swapDeposit, ...preview } = ROUTED_PREVIEW;
    jest.mocked(callApiWithThrow).mockResolvedValue({
      ...preview,
      ...(hasRoute ? { swapDeposit, route: { ...route!, amountIn } } : { swapDeposit: { ...swapDeposit!, amountIn } }),
    } as never);
    setForm({ [DUST]: 2000_000000000n, [GRAM]: 100_000000000n });
    if (!hasRoute) setGlobal(updatePerpsTrade(getGlobal(), { depositTokenId: GRAM }));
    TeactDOM.render(<TradeModal />, root);
    await jest.advanceTimersByTimeAsync(1000);

    expect(getPaymentRow(portals)).toBe(expected);
  });

  it('keeps every digit typed while an animation runs', async () => {
    setForm({ [DUST]: 2000_000000000n, [GRAM]: 1_000000000n });
    TeactDOM.render(<TradeModal />, root);
    await jest.advanceTimersByTimeAsync(1000);
    const field = portals.querySelector<HTMLElement>('[role="textbox"]')!;
    field.focus();
    field.textContent = '';

    await typeText(field, '12.');
    const endAnimation = beginHeavyAnimation();
    await typeText(field, '3');
    endAnimation();
    await typeText(field, '4');

    expect(field.textContent).toBe('$12.34');
    expect(getGlobal().perps.trade?.amount).toBe('12.34');
  });

  it.each([
    ['open', 'Clear', '3'],
    ['edit', 'Reset to Current Amount', '1003'],
  ] as const)('adds a digit to the amount that the %s form shows after %s, while an animation runs', async (
    kind, label, expected,
  ) => {
    setForm({ [DUST]: 2000_000000000n, [GRAM]: 1_000000000n }, kind);
    TeactDOM.render(<TradeModal />, root);
    await jest.advanceTimersByTimeAsync(1000);
    const field = portals.querySelector<HTMLElement>('[role="textbox"]')!;

    const endAnimation = beginHeavyAnimation();
    portals.querySelector<HTMLElement>(`[aria-label="${label}"], [title="${label}"]`)!.click();
    await jest.advanceTimersByTimeAsync(50);
    field.focus();
    await typeText(field, '3');
    endAnimation();
    await jest.advanceTimersByTimeAsync(50);

    expect(field.textContent).toBe(`$${expected}`);
    expect(getGlobal().perps.trade?.amount).toBe(expected);
  });

  it('stops before Review when the wallet cannot pay the network fee of the swap', async () => {
    setForm({ [DUST]: 2000_000000000n, [GRAM]: 200_000000n });
    TeactDOM.render(<TradeModal />, root);
    await jest.advanceTimersByTimeAsync(1000);

    expect(getPaymentRow(portals)).toBe('1\u202f000 DUST');
    expect(getNetworkFee(portals)).toBe('Fee ~ 0.3 GRAM');
    expect(getButton('Continue').disabled).toBe(true);
  });

  it('pays for an increase as well: the token for the dollars it adds, and the network fee of its swap', async () => {
    setForm({ [DUST]: 2000_000000000n, [GRAM]: 1_000000000n }, 'edit');
    TeactDOM.render(<TradeModal />, root);
    await jest.advanceTimersByTimeAsync(1000);

    // The token goes with its price, which buys it for the dollars added, and its payment is quoted with the estimate
    expect(callApiWithThrow).toHaveBeenCalledWith('perpsPreviewOrder', ACCOUNT_ID, expect.objectContaining({
      editing: true,
      amount: '120',
      depositFrom: {
        tokenId: DUST, symbol: 'DUST', decimals: 9, priceUsd: 0.02, blockchain: 'ton', contract: 'EQDUST',
      },
    }));
    expect(getPaymentRow(portals)).toBe('1\u202f000 DUST');
    expect(getNetworkFee(portals)).toBeUndefined();
    expect(getButton('Continue').disabled).toBe(false);
  });

  it.each([
    ['the network fee of the swap', { [DUST]: 2000_000000000n, [GRAM]: 200_000000n }, 'Fee ~ 0.3 GRAM'],
    ['the token the increase spends', { [DUST]: 500_000000000n, [GRAM]: 1_000000000n }, undefined],
  ])('stops an increase before Review when the wallet cannot pay %s', async (_, balances, shownFee) => {
    setForm(balances, 'edit');
    TeactDOM.render(<TradeModal />, root);
    await jest.advanceTimersByTimeAsync(1000);

    expect(getPaymentRow(portals)).toBe('1\u202f000 DUST');
    expect(getNetworkFee(portals)).toBe(shownFee);
    expect(getButton('Continue').disabled).toBe(true);
  });

  it('quotes the swap of an increase again every 30 seconds, and not with each change of the fill price', async () => {
    setForm({ [DUST]: 2000_000000000n, [GRAM]: 1_000000000n }, 'edit');
    TeactDOM.render(<TradeModal />, root);
    await jest.advanceTimersByTimeAsync(1000);
    const countPreviews = () => jest.mocked(callApiWithThrow).mock.calls
      .filter(([method]) => method === 'perpsPreviewOrder').length;
    expect(countPreviews()).toBe(1);

    setGlobal(updatePerpsTrade(getGlobal(), { previewBookPrice: '100100' }));
    await jest.advanceTimersByTimeAsync(11_000);
    expect(countPreviews()).toBe(1);

    await jest.advanceTimersByTimeAsync(20_000);
    expect(countPreviews()).toBe(2);
  });

  it('is offered for an edit of the position, and not for a change of its margin alone', async () => {
    setForm({ [DUST]: 2000_000000000n, [GRAM]: 1_000000000n }, 'edit');
    TeactDOM.render(<TradeModal />, root);
    await jest.advanceTimersByTimeAsync(1000);

    findEditTab(portals, 'Margin').click();
    await jest.advanceTimersByTimeAsync(1000);
    findPaymentLabel(portals).closest('button')!.click();
    await jest.advanceTimersByTimeAsync(1000);

    expect(portals.textContent).toContain('Gram');
    expect(portals.textContent).not.toContain('Dust');
  });

  it('is listed among the tokens that pay for an edit of the position', async () => {
    setForm({ [DUST]: 2000_000000000n, [GRAM]: 1_000000000n }, 'edit');
    TeactDOM.render(<TradeModal />, root);
    await jest.advanceTimersByTimeAsync(1000);

    findPaymentLabel(portals).closest('button')!.click();
    await jest.advanceTimersByTimeAsync(1000);

    expect(portals.textContent).toContain('Dust');
  });

  it('is not offered for a deposit to the Futures Balance, which only a swap deposit pays', async () => {
    setForm({ [DUST]: 2000_000000000n, [GRAM]: 1_000000000n }, 'none');
    getActions().startPerpsBalanceDeposit();
    TeactDOM.render(<TradeModal />, root);
    await jest.advanceTimersByTimeAsync(1000);
    // The list the wallet pays an open from has the token
    expect(getGlobal().perps.depositAssets).toEqual([GRAM_ASSET, DUST_ASSET]);

    findPaymentLabel(portals).closest('button')!.click();
    await jest.advanceTimersByTimeAsync(1000);

    expect(portals.textContent).toContain('Gram');
    expect(portals.textContent).not.toContain('Dust');
  });

  function getButton(text: string) {
    return Array.from(portals.querySelectorAll('button')).find((button) => button.textContent === text)!;
  }

  async function typeText(field: HTMLElement, text: string) {
    for (const key of text) {
      field.textContent += key;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await jest.advanceTimersByTimeAsync(50);
    }
  }
});

describe('Futures payment with the USDC of the Arbitrum wallet', () => {
  let root: HTMLDivElement;
  let portals: HTMLDivElement;

  beforeEach(() => {
    jest.mocked(callApiWithThrow).mockReset();
    jest.mocked(callApiWithThrow).mockImplementation(((method: string) => Promise.resolve(
      method === 'perpsPreviewOpen' ? USDC_PREVIEW : undefined,
    )) as typeof callApiWithThrow);
    jest.mocked(callApi).mockImplementation(((method: string) => (
      Promise.resolve(method === 'perpsGetDepositAssets' ? [GRAM_ASSET, DUST_ASSET] : undefined)
    )) as typeof callApi);
    root = document.createElement('div');
    portals = document.createElement('div');
    portals.id = 'portals';
    document.body.append(root, portals);
    window.dispatchEvent(new Event('focus'));
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    root.remove();
    portals.remove();
  });

  it('reads the transfer and the paymaster\'s network fee to the cent on the form', async () => {
    setForm({ [ARBITRUM_USDC]: 20_000000n });
    setGlobal(updatePerpsTrade(getGlobal(), {
      amount: '12', depositTokenId: undefined, hasSelectedFundingSource: undefined,
    }));
    TeactDOM.render(<TradeModal />, root);
    await jest.advanceTimersByTimeAsync(1000);

    expect(callApiWithThrow).toHaveBeenCalledWith('perpsPreviewOpen', ACCOUNT_ID, expect.objectContaining({
      amount: '12',
    }));
    expect(getPaymentRow(portals)).toBe('11.97 USDC');
    // It costs less than $0.50
    expect(getNetworkFee(portals)).toBeUndefined();

    portals.querySelector<HTMLElement>('[aria-label="Details"]')!.click();
    await jest.advanceTimersByTimeAsync(1000);
    const networkFeeTitle = Array.from(document.querySelectorAll('span'))
      .find(({ childNodes }) => childNodes[0]?.textContent === 'Network Fee')!;
    expect(networkFeeTitle.nextElementSibling!.textContent).toBe('0.03 USDC');
  });

  it('reads the paymaster\'s network fee of $0.50 or more to the cent on its own line', async () => {
    jest.mocked(callApiWithThrow).mockResolvedValue({
      ...USDC_PREVIEW, estimatedNetworkFeeUsdc: '0.734216', networkFeeLimit: { amount: '741559', isUsdc: true },
    } as never);
    setForm({ [ARBITRUM_USDC]: 20_000000n });
    setGlobal(updatePerpsTrade(getGlobal(), {
      amount: '12', depositTokenId: undefined, hasSelectedFundingSource: undefined,
    }));
    TeactDOM.render(<TradeModal />, root);
    await jest.advanceTimersByTimeAsync(1000);

    expect(getNetworkFee(portals)).toBe('Fee ~ 0.73 USDC');
  });
});

describe('The edit form of a position', () => {
  let root: HTMLDivElement;
  let portals: HTMLDivElement;

  beforeEach(() => {
    jest.mocked(callApiWithThrow).mockReset();
    jest.mocked(callApiWithThrow).mockResolvedValue(undefined);
    jest.mocked(callApi).mockImplementation(((method: string) => (
      Promise.resolve(method === 'perpsGetDepositAssets' ? [GRAM_ASSET, DUST_ASSET] : undefined)
    )) as typeof callApi);
    root = document.createElement('div');
    portals = document.createElement('div');
    portals.id = 'portals';
    document.body.append(root, portals);
    window.dispatchEvent(new Event('focus'));
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    root.remove();
    portals.remove();
  });

  it('pays on both tabs from the source worth the most, and then from the one the user picks', async () => {
    // $7.50 of GRAM, $5 on Arbitrum and $3 on the Futures Balance
    await openEdit({ [GRAM]: 10_000000000n, [ARBITRUM_USDC]: 5_000000n }, '3');
    expect(getGlobal().perps.trade?.depositTokenId).toBe(GRAM);
    await pressTab('Margin');
    expect(getGlobal().perps.trade).toMatchObject({ kind: 'margin', depositTokenId: GRAM });

    getActions().setPerpsTradeFundingSource({ fundingSource: 'balance' });
    await jest.advanceTimersByTimeAsync(100);
    await pressTab('Position');
    expect(getGlobal().perps.trade).toMatchObject({ kind: 'edit', fundingSource: 'balance' });
  });

  it('picks the source again once the tokens of this account are read, and keeps it for a changed amount', async () => {
    // The list from before, as of another account, lacks GRAM: $7.50 of it against $5 on Arbitrum
    await openEdit({ [GRAM]: 10_000000000n, [ARBITRUM_USDC]: 5_000000n }, '3', undefined, undefined, [DUST_ASSET]);
    expect(getGlobal().perps.trade?.depositTokenId).toBeUndefined();

    getActions().loadPerpsDepositAssets();
    await jest.advanceTimersByTimeAsync(1000);
    expect(getGlobal().perps.trade?.depositTokenId).toBe(GRAM);

    // Another chain's balance comes in while the amount is unchanged
    setBalances({ [GRAM]: 10_000000000n, [ARBITRUM_USDC]: 500_000000n });
    await jest.advanceTimersByTimeAsync(1000);
    expect(getGlobal().perps.trade).toMatchObject({ depositTokenId: undefined, fundingSource: 'bridge' });

    getActions().setPerpsTradeAmount({ amount: '125' });
    setBalances({ [GRAM]: 10_000_000000000n, [ARBITRUM_USDC]: 500_000000n });
    await jest.advanceTimersByTimeAsync(1000);
    expect(getGlobal().perps.trade).toMatchObject({ depositTokenId: undefined, fundingSource: 'bridge' });
  });

  it('pays with a token that has to be swapped first only while the source does not cover the change', async () => {
    // $200 of DUST and $1 on the Futures Balance
    await openEdit({ [DUST]: 10_000_000000000n }, '1');
    getActions().loadPerpsDepositAssets();
    await jest.advanceTimersByTimeAsync(1000);
    expect(getGlobal().perps.trade).toMatchObject({ fundingSource: 'balance', depositTokenId: undefined });

    getActions().setPerpsTradeAmount({ amount: '150' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(getGlobal().perps.trade?.depositTokenId).toBe(DUST);

    getActions().setPerpsTradeAmount({ amount: '100.5' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(getGlobal().perps.trade).toMatchObject({ fundingSource: 'balance', depositTokenId: undefined });

    // The user's own choice stays
    getActions().setPerpsTradeFundingSource({ fundingSource: 'balance' });
    getActions().setPerpsTradeAmount({ amount: '150' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(getGlobal().perps.trade).toMatchObject({ fundingSource: 'balance', depositTokenId: undefined });
  });

  it('keeps a source that covers what the change adds to the exact collateral', async () => {
    // $150 adds $49.361088 to the collateral, and $49.37 to the $100.63 on screen
    await openEdit({ [DUST]: 10_000_000000000n }, '49.361088', '100.638912');
    getActions().loadPerpsDepositAssets();
    await jest.advanceTimersByTimeAsync(1000);

    getActions().setPerpsTradeAmount({ amount: '150' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(getGlobal().perps.trade).toMatchObject({ fundingSource: 'balance', depositTokenId: undefined });

    getActions().setPerpsTradeAmount({ amount: '150.01' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(getGlobal().perps.trade?.depositTokenId).toBe(DUST);
  });

  it('pays with a token that has to be swapped first for an amount entered before the tokens load', async () => {
    await openEdit({ [DUST]: 10_000_000000000n }, '1');
    getActions().setPerpsTradeAmount({ amount: '150' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(getGlobal().perps.trade?.depositTokenId).toBeUndefined();

    getActions().loadPerpsDepositAssets();
    await jest.advanceTimersByTimeAsync(1000);
    expect(getGlobal().perps.trade?.depositTokenId).toBe(DUST);
  });

  it('keeps the token the user picks again while the tokens load, whatever comes in later', async () => {
    await openEdit({ [GRAM]: 10_000000000n, [ARBITRUM_USDC]: 5_000000n }, '3');
    expect(getGlobal().perps.trade?.depositTokenId).toBe(GRAM);

    getActions().setPerpsTradeFundingSource({ depositTokenId: GRAM });
    await jest.advanceTimersByTimeAsync(1000);
    getActions().setPerpsTradeAmount({ amount: '125' });
    await jest.advanceTimersByTimeAsync(1000);
    setBalances({ [GRAM]: 10_000000000n, [ARBITRUM_USDC]: 500_000000n });
    await jest.advanceTimersByTimeAsync(1000);
    expect(getGlobal().perps.trade?.depositTokenId).toBe(GRAM);
  });

  it.each(['Position', 'Margin'])('moves to USDC that comes in and covers the change on the %s tab', async (tab) => {
    // $75 of GRAM, $5 on Arbitrum and $3 on the Futures Balance
    await openEdit({ [GRAM]: 100_000000000n, [ARBITRUM_USDC]: 5_000000n }, '3');
    getActions().loadPerpsDepositAssets();
    await jest.advanceTimersByTimeAsync(1000);
    if (tab === 'Margin') await pressTab(tab);
    getActions().setPerpsTradeAmount({ amount: '125' });
    await jest.advanceTimersByTimeAsync(1000);

    // $20 on Arbitrum does not cover the added $25
    setBalances({ [GRAM]: 100_000000000n, [ARBITRUM_USDC]: 20_000000n });
    await jest.advanceTimersByTimeAsync(1000);
    expect(getGlobal().perps.trade?.depositTokenId).toBe(GRAM);

    setBalances({ [GRAM]: 100_000000000n, [ARBITRUM_USDC]: 30_000000n });
    await jest.advanceTimersByTimeAsync(1000);
    expect(getGlobal().perps.trade).toMatchObject({ depositTokenId: undefined, fundingSource: 'bridge' });

    // The $30 don't cover $50, and the $75 of GRAM do
    getActions().setPerpsTradeAmount({ amount: '150' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(getGlobal().perps.trade?.depositTokenId).toBe(GRAM);
  });

  it('gives Tab to the open percent menu and then back to its button', async () => {
    // jsdom lays nothing out, and only a laid out element takes the focus
    const rects = jest.spyOn(HTMLElement.prototype, 'getClientRects')
      .mockReturnValue([{}] as unknown as DOMRectList);
    try {
      await openEdit({}, '300');
      const button = portals.querySelector<HTMLButtonElement>('button[aria-label="Amount, %"]')!;
      button.focus();
      button.click();
      await jest.advanceTimersByTimeAsync(500);
      pressKey('Tab');
      expect(document.activeElement?.textContent).toBe('−25%');
      pressKey('Tab');
      expect(document.activeElement?.textContent).toBe('−5%');

      pressKey('Escape');
      await jest.advanceTimersByTimeAsync(500);
      expect(document.activeElement).toBe(button);
    } finally {
      rects.mockRestore();
    }
  });

  it('closes the percent menu once the form gives way to the review', async () => {
    await openEdit({}, '300');
    portals.querySelector<HTMLButtonElement>('button[aria-label="Amount, %"]')!.click();
    await jest.advanceTimersByTimeAsync(500);
    const isMenuOpen = () => Boolean(findButton('−25%')?.closest('.open'));
    expect(isMenuOpen()).toBe(true);

    setGlobal(updatePerpsTrade(getGlobal(), { step: 'review', quote: ROUTED_INCREASE_PREVIEW }));
    await jest.advanceTimersByTimeAsync(1000);
    expect(isMenuOpen()).toBe(false);
  });

  it('tells a minimum in coins with every digit it needs to pass', async () => {
    jest.mocked(callApiWithThrow).mockRejectedValue(
      Object.assign(new Error('PerpsAmountTooSmall'), { minimumAmount: '100.21' }),
    );
    await openEdit({}, '300');
    portals.querySelector<HTMLButtonElement>('button[aria-label="Switch Amount Currency"]')!.click();
    await jest.advanceTimersByTimeAsync(100);
    getActions().setPerpsTradeAmount({ amount: '1', typedAmount: { text: '0.00001', unit: 'coin' } });
    await jest.advanceTimersByTimeAsync(1000);
    // $100.21 at $100,000 a coin; 0.001002 BTC is worth $100.20
    expect(portals.textContent).toContain('Minimum amount: 0.0010021 BTC');
  });

  it('switches the margin to coins and back without changing it', async () => {
    await openEdit({}, '300');
    await pressTab('Margin');
    const toggle = () => portals.querySelector<HTMLButtonElement>('button[aria-label="Switch Amount Currency"]')!;
    // $100 at $100,000 a coin, while the position holds 0.01 BTC
    expect(toggle().textContent).toBe('0.001 BTC');

    toggle().click();
    await jest.advanceTimersByTimeAsync(100);
    expect(toggle().textContent).toBe('$100');
    expect(getGlobal().perps.trade).toMatchObject({ amount: '100', typedAmount: { text: '0.001', unit: 'coin' } });

    toggle().click();
    await jest.advanceTimersByTimeAsync(100);
    expect(getGlobal().perps.trade).toMatchObject({ amount: '100', typedAmount: { text: '100', unit: 'USD' } });
  });

  it('changes the amount by a percentage picked in the menu beside it', async () => {
    await openEdit({}, '300');
    portals.querySelector<HTMLButtonElement>('button[aria-label="Amount, %"]')!.click();
    await jest.advanceTimersByTimeAsync(500);
    await press('+25%');
    expect(getGlobal().perps.trade?.amount).toBe('125');
    expect(portals.querySelector('.open')).not.toBeNull();

    // The menu stays, so the next change adds to the one before
    await press('−5%');
    expect(getGlobal().perps.trade?.amount).toBe('118.75');
  });

  it('shows the same amount and its worth in coins on both tabs', async () => {
    await openEdit({}, '300', '100.638912');
    const read = () => [
      portals.querySelector('[role="textbox"]')!.textContent,
      portals.querySelector('button[aria-label="Switch Amount Currency"]')!.textContent,
    ];
    // At $100,000 a coin, whatever the leverage and the size of the position
    expect(read()).toEqual(['$100.64', '0.001006 BTC']);
    await pressTab('Margin');
    expect(read()).toEqual(['$100.64', '0.001006 BTC']);

    getActions().setPerpsTradeAmount({ amount: '125' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(read()).toEqual(['$125', '0.00125 BTC']);
    await pressTab('Position');
    expect(read()).toEqual(['$125', '0.00125 BTC']);
  });

  it('keeps what the field shows in another currency when the tab changes', async () => {
    await openEdit({}, '300', '100.638912', '1.1');
    // 100.638912 × 1.1 = 110.7028032, on Position too, though it holds whole cents of a dollar
    expect(readAmount()).toBe('€110.7');
    await pressTab('Margin');
    expect(readAmount()).toBe('€110.7');
    await pressTab('Position');
    expect(readAmount()).toBe('€110.7');
    expect(getGlobal().perps.trade).toMatchObject({ amount: '100.63', currentAmount: '100.63' });

    // A target of a button, with a part of a cent: 110.219 × 1.1 = 121.2409
    await pressTab('Margin');
    getActions().setPerpsTradeAmount({ amount: '110.219' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(readAmount()).toBe('€121.24');
    await pressTab('Position');
    expect(readAmount()).toBe('€121.24');
    expect(getGlobal().perps.trade?.amount).toBe('110.21');

    // The line names the amount that it returns
    await press('Current: €110.7');
    expect(readAmount()).toBe('€110.7');
  });

  it('switches the tabs from the keyboard', async () => {
    await openEdit({}, '300');
    const selected = () => portals.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!;
    expect(selected().textContent).toBe('Position');
    selected().focus();
    selected().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    await jest.advanceTimersByTimeAsync(1000);
    expect(selected().textContent).toBe('Margin');
    expect(getGlobal().perps.trade?.kind).toBe('margin');
  });

  it('returns to the current amount from the line that names it', async () => {
    await openEdit({}, '300');
    getActions().setPerpsTradeAmount({ amount: '125' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(portals.querySelector('.icon-reset')).toBeNull();

    await press('Current: $100');
    expect(getGlobal().perps.trade?.amount).toBe('100');
    expect(findButton('Current: $100')).toBeUndefined();
  });

  it('has the tabs in the header in place of the title and the price', async () => {
    await openEdit({}, '300');
    expect(portals.textContent).not.toContain('Edit BTC Long');
    expect(portals.querySelector('[aria-label="Edit BTC Long"]')!.textContent).toContain('PositionMargin');
  });

  it('tells what must stay as margin, and keeps the notice while the next amount is estimated', async () => {
    let estimate: (() => void) | undefined;
    jest.mocked(callApiWithThrow).mockImplementation(((method: string, _: string, draft: { amount: string }) => (
      method === 'perpsPreviewOrder' ? new Promise<unknown>((resolve) => {
        estimate = () => resolve(buildRemovalOverLimit(draft.amount));
      }) : Promise.resolve(undefined)
    )) as unknown as typeof callApiWithThrow);
    await openEdit({}, '300');
    await pressTab('Margin');
    const notice = 'Keep at least $95 as margin. You can remove up to $5.';

    getActions().setPerpsTradeAmount({ amount: '80' });
    await jest.advanceTimersByTimeAsync(1000);
    estimate!();
    await jest.advanceTimersByTimeAsync(1000);
    expect(portals.textContent).toContain(notice);
    // The sum the amount would return is not to be received
    expect(portals.textContent).toContain('You Pay or Receive');
    expect(portals.textContent).not.toContain('You Receive');

    estimate = undefined;
    getActions().setPerpsTradeAmount({ amount: '60' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(estimate).toBeDefined();
    expect(getGlobal().perps.trade?.preview).toBeUndefined();
    expect(portals.textContent).toContain(notice);
    // Nor does the row of the payment turn into a removal until the next estimate
    expect(portals.textContent).toContain('You Pay or Receive');
    expect(portals.textContent).not.toContain('You Receive');

    // The current amount breaks no limit
    await press('Current: $100');
    expect(portals.textContent).not.toContain(notice);
  });

  it('shows no loading on Review as the tabs switch with the amount unchanged', async () => {
    jest.mocked(callApiWithThrow).mockImplementation((() => new Promise(() => undefined)) as typeof callApiWithThrow);
    await openEdit({}, '300');
    await pressTab('Margin');
    await pressTab('Position');
    expect(getGlobal().perps.trade).toMatchObject({ kind: 'edit', isFundingLoading: true });
    expect(hasLoadingReview()).toBe(false);

    getActions().setPerpsTradeAmount({ amount: '125' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(hasLoadingReview()).toBe(true);
  });

  it('goes on with a smaller position while the balances of the wallet cannot be read', async () => {
    let failFunding: ((error: Error) => void) | undefined;
    jest.mocked(callApiWithThrow).mockImplementation(((method: string, _: string, draft: { amount: string }) => {
      if (method === 'perpsGetFundingRequirements') {
        return new Promise((resolve, reject) => {
          failFunding = reject;
        });
      }
      return Promise.resolve(method === 'perpsPreviewOrder' ? {
        id: '', accountId: ACCOUNT_ID, assetId: ASSET_ID, side: 'long', leverage: 10, slippage: '0.01',
        kind: Number(draft.amount) < 100 ? 'reduce' : 'increase', inputAmount: draft.amount, collateral: draft.amount,
        previousCollateral: '100', paymentAmount: '0', receiveAmount: '20', size: '0.002',
      } : undefined);
    }) as typeof callApiWithThrow);
    await openEdit({}, '0');
    await pressTab('Margin');
    await pressTab('Position');

    getActions().setPerpsTradeAmount({ amount: '80' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(getGlobal().perps.trade).toMatchObject({ preview: { kind: 'reduce' } });
    expect(hasLoadingReview()).toBe(false);
    expect(findButton('Continue')!.disabled).toBe(false);

    await press('Current: $100');
    failFunding!(new Error('Backend transport: connect timed out'));
    await jest.advanceTimersByTimeAsync(1000);
    expect(getGlobal().perps.trade?.fundingError).toBeDefined();

    getActions().setPerpsTradeAmount({ amount: '80' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(findButton('Continue')!.disabled).toBe(false);

    getActions().setPerpsTradeAmount({ amount: '120' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(findButton('Continue')!.disabled).toBe(true);
  });

  /** Continue draws its loading dots after its text */
  function hasLoadingReview() {
    return Boolean(findButton('Continue')!.querySelector('div > span'));
  }

  function buildRemovalOverLimit(collateral: string) {
    const amount = String(100 - Number(collateral));
    return {
      id: '', accountId: ACCOUNT_ID, assetId: ASSET_ID, kind: 'marginRemoval', side: 'long', leverage: 10,
      funding: 'balance', inputAmount: collateral, collateral, previousCollateral: '100', paymentAmount: amount,
      marginTopUp: {
        amount, maxMarginAmount: '0', minimumCollateral: '95', maxRemovableMargin: '5',
        error: 'PerpsInsufficientMargin',
      },
    };
  }

  function setBalances(byTokenId: Record<string, bigint>) {
    const global = getGlobal();
    setGlobal({
      ...global,
      byAccountId: { [ACCOUNT_ID]: { ...global.byAccountId[ACCOUNT_ID], balances: { byTokenId } } },
    });
  }

  function pressKey(key: string) {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  }

  function readAmount() {
    return portals.querySelector('[role="textbox"]')!.textContent;
  }

  async function openEdit(
    balances: Record<string, bigint>, spendableUsdc: string, collateral = '100', eurRate?: string,
    depositAssets?: ApiPerpsDepositAsset[],
  ) {
    const currentAmount = String(Math.floor(Number(collateral) * 100) / 100);
    setForm(balances, 'edit');
    let global = getGlobal();
    if (eurRate) {
      global = {
        ...global,
        settings: { ...global.settings, baseCurrency: 'EUR' },
        currencyRates: { ...global.currencyRates, EUR: eurRate },
      };
    }
    if (depositAssets) global = { ...global, perps: { ...global.perps, depositAssets } };
    const snapshot = global.byAccountId[ACCOUNT_ID].perps!.snapshot!;
    setGlobal(updatePerpsTrade(updatePerpsSnapshot(global, ACCOUNT_ID, {
      ...snapshot, spendableUsdcByDex: { '': spendableUsdc }, positions: [{ ...POSITION, collateral }],
    }), {
      amount: currentAmount, currentAmount, currentCollateral: collateral,
      depositTokenId: undefined, hasSelectedFundingSource: undefined,
    }));
    TeactDOM.render(<TradeModal />, root);
    await jest.advanceTimersByTimeAsync(1000);
  }

  async function pressTab(title: string) {
    findEditTab(portals, title).click();
    await jest.advanceTimersByTimeAsync(1000);
  }

  async function press(text: string) {
    findButton(text)!.click();
    await jest.advanceTimersByTimeAsync(1000);
  }

  function findButton(text: string) {
    return Array.from(portals.querySelectorAll('button')).find((button) => button.textContent === text);
  }
});

function findPaymentLabel(container: HTMLElement) {
  return Array.from(container.querySelectorAll('span'))
    .find(({ textContent }) => textContent === 'You Pay' || textContent === 'You Pay or Receive')!;
}

/** The amount and the token, as the "You Pay" row shows them */
function getPaymentRow(container: HTMLElement) {
  const [amount, symbol] = Array.from(findPaymentLabel(container).nextElementSibling!.children);

  return `${amount.textContent} ${symbol.textContent}`;
}

function getNetworkFee(container: HTMLElement) {
  return Array.from(container.querySelectorAll('div'))
    .find(({ textContent }) => textContent?.startsWith('Fee ~'))?.textContent;
}

function findEditTab(container: HTMLElement, title: string) {
  return Array.from(container.querySelectorAll<HTMLElement>('[role="group"] span'))
    .find(({ textContent }) => textContent === title)!;
}

/** The form of a new position or of an edit of the open one, paid by DUST; or no trade at all */
function setForm(balances: Record<string, bigint>, kind: 'open' | 'edit' | 'none' = 'open') {
  const asset = {
    id: ASSET_ID, symbol: 'BTC', szDecimals: 5, maxLeverage: 40, dex: '',
    context: { markPx: '100000', midPx: '100000' }, tradingAvailability: { isAvailable: true },
  } as ApiPerpsMarketAsset;
  const global = updatePerpsSnapshot(updatePerpsMarket({
    ...INITIAL_STATE,
    settings: { ...INITIAL_STATE.settings, animationLevel: 0 },
    isFuturesEnabled: true,
    currentAccountId: ACCOUNT_ID,
    accounts: {
      byId: {
        [ACCOUNT_ID]: { type: 'mnemonic', byChain: { arbitrum: { address: '0x1' }, ton: { address: 'UQ1' } } },
      },
    },
  }, buildPerpsMarketFixture([asset])), ACCOUNT_ID, {
    ...buildPerpsMarketFixture(),
    positions: kind === 'edit' ? [POSITION] : [],
    totalEquity: '0',
    totalPnl: '0',
    timestamp: Date.now(),
    unavailableDexs: [],
    tradingAvailability: { isAvailable: true },
  });
  setGlobal({
    ...global,
    byAccountId: { [ACCOUNT_ID]: { ...global.byAccountId[ACCOUNT_ID], balances: { byTokenId: balances } } },
    perps: {
      ...global.perps,
      depositAssets: [GRAM_ASSET, DUST_ASSET],
      trade: kind === 'none' ? undefined : {
        id: 'trade-1', accountId: ACCOUNT_ID, assetId: ASSET_ID, step: 'form', kind, side: 'long',
        depositTokenId: DUST, hasSelectedFundingSource: true,
        ...(kind === 'edit'
          ? { amount: '120', currentAmount: '100', currentCollateral: '100', leverage: 10 }
          : { amount: '20', leverage: 2 }),
      },
    },
  });
}

function setTokenPrice(tokenId: string, priceUsd: number) {
  const global = getGlobal();
  const { byTokenId } = global.tokenInfo;
  setGlobal({
    ...global,
    tokenInfo: { ...global.tokenInfo, byTokenId: { ...byTokenId, [tokenId]: { ...byTokenId[tokenId], priceUsd } } },
  });
}
