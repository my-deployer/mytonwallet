import '../../../../tests/initFakeTimers';
import '../../../global/actions/ui/misc';
import '../../../global/actions/api/perps';
import '../../../global/actions/api/perpsTrade';
import '../../../global/actions/api/swap';
import '../../../global/actions/ui/perps';

import React from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';
import { getGlobal, setGlobal, withGlobal } from '../../../global';

import type { ApiPerpsMarketAsset, ApiPerpsQuote } from '../../../api/types';

import {
  APP_TERMS_OF_USE_URL, ARBITRUM_USDC_MAINNET, FUTURES_TERMS_VERSION, TON_USDT_MAINNET,
} from '../../../config';
import { INITIAL_STATE } from '../../../global/initialState';
import { updatePerpsMarket, updatePerpsSnapshot, updatePerpsTrade } from '../../../global/reducers/perps';
import Deferred from '../../../util/Deferred';
import { buildPerpsMarketFixture } from '../../../../tests/helpers/perpsMarket';
import { callApiWithThrow } from '../../../api';

import TradeForm from './TradeForm';
import TradeReview from './TradeReview';

jest.mock('../../../api', () => ({ callApi: jest.fn(), callApiWithThrow: jest.fn(), onApiReady: jest.fn() }));

const ACCOUNT_ID = '0-mainnet';
const ASSET_ID = 'hyperliquid:hl:BTC';
const ASSET = { id: ASSET_ID, symbol: 'BTC', tradingAvailability: { isAvailable: true } } as ApiPerpsMarketAsset;

const Review = withGlobal((global) => ({
  trade: global.perps.trade!,
  isActive: global.perps.trade?.step === 'review',
}))(TradeReview);

describe('Futures review', () => {
  let root: HTMLDivElement;
  let portals: HTMLDivElement;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(callApiWithThrow).mockReset();
    root = document.createElement('div');
    portals = document.createElement('div');
    portals.id = 'portals';
    document.body.append(root, portals);
    window.dispatchEvent(new Event('focus'));
    setReview();
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    root.remove();
    portals.remove();
  });

  it.each([245, 244])('opens Buy for the missing USDC without quoting the order with $%i in USDT', async (balance) => {
    const global = updatePerpsTrade(getGlobal(), { step: 'form', quote: undefined, amount: '333' });
    const usdc = ARBITRUM_USDC_MAINNET.tokenId;
    const usdt = TON_USDT_MAINNET.tokenId;
    const account = global.accounts!.byId[ACCOUNT_ID];
    setGlobal({
      ...global,
      accounts: { byId: { [ACCOUNT_ID]: { ...account, byChain: { ...account.byChain, ton: { address: 'UQ1' } } } } },
      swapTokenInfo: { byTokenId: {
        [usdc]: { ...ARBITRUM_USDC_MAINNET, isPopular: true },
        [usdt]: { ...TON_USDT_MAINNET, isPopular: true },
      } },
      byAccountId: { [ACCOUNT_ID]: {
        ...global.byAccountId[ACCOUNT_ID],
        balances: { byTokenId: { [usdc]: 100_000_000n, [usdt]: BigInt(balance) * 1_000_000n } },
      } },
    });
    TeactDOM.render(<TradeForm trade={global.perps.trade!} isActive />, root);
    await jest.advanceTimersByTimeAsync(500);

    expect(getButton('Not Enough USDC', root).disabled).toBe(true);
    getButton('Buy USDC', root).click();
    await flushUi();

    expect(getGlobal().currentSwap).toMatchObject({
      tradeDirection: 'buy', tradeAmount: '233', tokenOutId: usdc,
    });
    // Buying 233 USDC with 5% for fees needs 244.65 USD
    if (balance === 245) expect(getGlobal().currentSwap.tokenInId).toBe(usdt);
    expect(getGlobal().currentSwap.tradeCardCurrency).toBe(balance === 245 ? undefined : 'USD');
    expect(getGlobal().perps.trade?.amount).toBe('333');
    expect(callApiWithThrow).not.toHaveBeenCalled();
  });

  it.each([undefined, { futures: FUTURES_TERMS_VERSION - 1 }])('asks for consent over %j', async (accepted) => {
    const global = getGlobal();
    setGlobal({ ...global, settings: { ...global.settings, acceptedTermsVersions: accepted } });
    TeactDOM.render(<Review />, root);
    await flushUi();

    getButton('Confirm', root).click();
    await flushUi();

    expect(portals.querySelector(`a[href="${APP_TERMS_OF_USE_URL}"]`)).not.toBeNull();
    expect(getGlobal().settings.acceptedTermsVersions).toEqual(accepted);
    expect(getGlobal().perps.trade?.step).toBe('review');

    // The second tap of a double tap on Confirm
    getButton('Agree and Continue', portals).click();
    await flushUi();
    expect(getGlobal().settings.acceptedTermsVersions).toEqual(accepted);

    await agree(portals);

    expect(getGlobal().settings.acceptedTermsVersions).toEqual({ futures: FUTURES_TERMS_VERSION });
    expect(getGlobal().perps.trade?.step).toBe('password');
  });

  it('pauses quote refresh while reading the risks and reviews expired prices after consent', async () => {
    const reply = new Deferred<ApiPerpsQuote>();
    jest.mocked(callApiWithThrow).mockReturnValue(reply.promise);
    TeactDOM.render(<Review />, root);
    await flushUi();
    getButton('Confirm', root).click();
    await flushUi();

    await jest.advanceTimersByTimeAsync(60_000);
    expect(callApiWithThrow).not.toHaveBeenCalled();
    expect(getGlobal().perps.trade?.step).toBe('review');

    await agree(portals);

    expect(callApiWithThrow).toHaveBeenCalledTimes(1);
    expect(getGlobal().perps.trade).toMatchObject({ step: 'review', isPreparing: true });

    reply.resolve({ ...buildQuote(), id: 'refreshed-quote', markPrice: '101' });
    await flushUi();
    expect(getGlobal().perps.trade).toMatchObject({
      step: 'review', reviewNotice: 'PerpsReviewUpdated', quote: { id: 'refreshed-quote' },
    });
    getButton('Confirm', root).click();
    await flushUi();
    expect(getGlobal().perps.trade?.step).toBe('password');
  });

  it.each(['close button', 'Escape'])('saves no consent through %s and asks again', async (method) => {
    TeactDOM.render(<Review />, root);
    await flushUi();
    getButton('Confirm', root).click();
    await flushUi();
    expect(getButton('Agree and Continue', portals)).toBeDefined();

    if (method === 'Escape') {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    } else {
      portals.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click();
    }
    await jest.advanceTimersByTimeAsync(1000);

    expect(getGlobal().settings.acceptedTermsVersions).toBeUndefined();
    expect(getGlobal().perps.trade?.step).toBe('review');
    expect(getButton('Agree and Continue', portals)).toBeUndefined();

    getButton('Confirm', root).click();
    await flushUi();
    expect(getButton('Agree and Continue', portals)).toBeDefined();
    expect(getGlobal().perps.trade?.step).toBe('review');
  });

  it('asks to confirm again when the quote changes while the risks are open', async () => {
    TeactDOM.render(<Review />, root);
    await flushUi();
    getButton('Confirm', root).click();
    await flushUi();
    setGlobal(updatePerpsTrade(getGlobal(), { quote: { ...buildQuote(), id: 'latest-quote', markPrice: '101' } }));
    await flushUi();

    await agree(portals);

    expect(getGlobal().settings.acceptedTermsVersions).toEqual({ futures: FUTURES_TERMS_VERSION });
    expect(getGlobal().perps.trade).toMatchObject({ step: 'review', quote: { id: 'latest-quote' } });

    getButton('Confirm', root).click();
    await flushUi();
    expect(getGlobal().perps.trade).toMatchObject({ step: 'password', quote: { id: 'latest-quote' } });
  });

  it('shows the slippage of the order and reviews it again with another one', async () => {
    setGlobal(updatePerpsTrade(getGlobal(), { quote: { ...buildQuote(), slippage: 0.02 } }));
    TeactDOM.render(<Review asset={ASSET} />, root);
    await flushUi();

    expect(getSlippageButton(root).textContent).toBe('2%');

    getSlippageButton(root).click();
    await flushUi();
    jest.mocked(callApiWithThrow).mockResolvedValueOnce({ ...buildQuote(), id: 'wider-quote', slippage: 0.05 });
    // The menu renders outside the review, in `document.body`
    getButton('5%', document.body).click();
    // The menu delays renders while it animates
    await jest.advanceTimersByTimeAsync(1000);

    expect(callApiWithThrow).toHaveBeenCalledWith(
      'perpsPrepareOrder', ACCOUNT_ID, expect.objectContaining({ slippage: 0.05 }),
    );
    expect(getGlobal().perps).toMatchObject({ slippage: 0.05, trade: { quote: { id: 'wider-quote' } } });
    expect(getGlobal().perps.trade?.reviewNotice).toBeUndefined();
    expect(getSlippageButton(root).textContent).toBe('5%');
  });

  it('shows no slippage for a leverage change, which places no order', async () => {
    setGlobal(updatePerpsTrade(getGlobal(), { quote: { ...buildQuote(), kind: 'leverage' } }));
    TeactDOM.render(<Review asset={ASSET} />, root);
    await flushUi();

    expect(root.textContent).not.toContain('Max. Slippage');
  });

  it('offers to refresh a review whose quote failed to update', async () => {
    jest.mocked(callApiWithThrow).mockRejectedValueOnce(new Error('PerpsUnavailable'));
    TeactDOM.render(<Review />, root);
    await flushUi();

    await jest.advanceTimersByTimeAsync(61_000);
    expect(callApiWithThrow).toHaveBeenCalledTimes(1);
    expect(getGlobal().perps.trade?.error).toBe('PerpsUnavailable');
    const refreshButton = getButton('Refresh', root);
    expect(refreshButton.disabled).toBe(false);

    jest.mocked(callApiWithThrow).mockResolvedValueOnce({ ...buildQuote(), id: 'refreshed-quote' });
    refreshButton.click();
    await flushUi();

    expect(getGlobal().perps.trade).toMatchObject({ error: undefined, quote: { id: 'refreshed-quote' } });
    expect(getButton('Confirm', root).disabled).toBe(false);
  });

  it.each([['open', 'open'], ['increase', 'edit'], ['reduce', 'edit'], ['close', 'close']] as const)(
    'shows why an order to %s was refused right above the button, which stays on the screen',
    async (quoteKind, kind) => {
      setGlobal(updatePerpsTrade(getGlobal(), { kind, quote: { ...buildQuote(), kind: quoteKind } }));
      TeactDOM.render(<Review />, root);
      await flushUi();

      setGlobal(updatePerpsTrade(getGlobal(), { error: 'PerpsUnavailable' }));
      await flushUi();

      const refreshButton = getButton('Refresh', root);
      expect(refreshButton.previousElementSibling?.textContent)
        .toBe('Futures are unavailable. Please try again later.');
    },
  );

  it.each(['open', 'close', 'reduce'] as const)('authorizes %s directly when consent is not needed', async (kind) => {
    const global = getGlobal();
    setGlobal(updatePerpsTrade({
      ...global,
      settings: {
        ...global.settings,
        acceptedTermsVersions: kind === 'open' ? { futures: FUTURES_TERMS_VERSION } : undefined,
      },
    }, { quote: { ...buildQuote(), kind } }));
    TeactDOM.render(<Review />, root);
    await flushUi();

    getButton('Confirm', root).click();
    await flushUi();

    expect(getGlobal().perps.trade?.step).toBe('password');
    expect(getButton('Agree and Continue', portals)).toBeUndefined();
  });

  it('converts an amount whose fees take all of it to no coins, which the field takes once in coins', async () => {
    const asset = {
      id: ASSET_ID, name: 'BTC', symbol: 'BTC', szDecimals: 5, context: { markPx: '100000' },
      tradingAvailability: { isAvailable: true },
    } as ApiPerpsMarketAsset;
    // The fees of the deposit take all of the amount, so the quote opens nothing
    jest.mocked(callApiWithThrow).mockResolvedValue({ ...buildQuote(), size: '0', notional: '0' });
    const global = updatePerpsTrade(
      updatePerpsMarket(getGlobal(), buildPerpsMarketFixture([asset])),
      { step: 'form', quote: undefined, amount: '1' },
    );
    setGlobal(global);
    TeactDOM.render(<TradeForm trade={global.perps.trade!} asset={asset} isActive />, root);
    await jest.advanceTimersByTimeAsync(1000);
    // The modal passes the trade with the quote of its amount, as it does once the quote arrives
    TeactDOM.render(<TradeForm trade={getGlobal().perps.trade!} asset={asset} isActive />, root);
    await flushUi();

    expect(getGlobal().perps.trade?.preview?.size).toBe('0');
    // Not the 0.00002 BTC that $1 at 2x buys at $100,000 a coin before fees
    expect(root.textContent).toContain('0 BTC');
    expect(root.textContent).not.toContain('0.00002 BTC');

    getUnitChip(root).click();
    await flushUi();
    expect(getGlobal().perps.trade?.amount).toBe('0');
  });

  it('converts an amount below one step of the market to no coins in the chip and the field', async () => {
    const asset = {
      id: ASSET_ID, name: 'BTC', symbol: 'BTC', szDecimals: 5, context: { markPx: '100000' },
      tradingAvailability: { isAvailable: true },
    } as ApiPerpsMarketAsset;
    jest.mocked(callApiWithThrow).mockRejectedValue(new Error('PerpsAmountTooSmall'));
    const global = updatePerpsTrade(
      updatePerpsMarket(getGlobal(), buildPerpsMarketFixture([asset])),
      { step: 'form', quote: undefined, amount: '0.2' },
    );
    setGlobal(global);
    TeactDOM.render(<TradeForm trade={global.perps.trade!} asset={asset} isActive />, root);
    await jest.advanceTimersByTimeAsync(1000);
    TeactDOM.render(<TradeForm trade={getGlobal().perps.trade!} asset={asset} isActive />, root);
    await flushUi();

    // $0.20 at 2x is 0.000004 BTC at $100,000, less than the market's step of 0.00001
    expect(root.textContent).toContain('0 BTC');
    expect(root.textContent).not.toContain('0.00001 BTC');

    // The field takes the same zero coins
    getUnitChip(root).click();
    await flushUi();
    expect(getGlobal().perps.trade?.amount).toBe('0');
  });

  it.each([
    [
      'counts the trading fee in a payment from the balance',
      { estimatedFees: { trading: '0.05', total: '0.05' }, estimatedBalanceCharge: '100.05' },
      '100.05 USDC',
    ],
    ['shows the margin of a payment from the balance without a fee estimate', {}, '100 USDC'],
  ])('%s', async (_, fields, payment) => {
    setGlobal(updatePerpsTrade(getGlobal(), { quote: { ...buildQuote(), funding: 'balance', ...fields } }));
    TeactDOM.render(<Review />, root);
    await flushUi();

    expect(root.textContent).toContain(payment);
    expect(root.textContent).not.toContain('≈');
  });

  function setReview() {
    const global = updatePerpsSnapshot(updatePerpsMarket({
      ...INITIAL_STATE,
      settings: { ...INITIAL_STATE.settings, animationLevel: 0 },
      isFuturesEnabled: true,
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: { arbitrum: { address: '0x1' } } } } },
    }, buildPerpsMarketFixture([
      { id: ASSET_ID, tradingAvailability: { isAvailable: true } } as ApiPerpsMarketAsset,
    ])), ACCOUNT_ID, {
      ...buildPerpsMarketFixture(),
      positions: [],
      totalEquity: '0',
      totalPnl: '0',
      timestamp: Date.now(),
      unavailableDexs: [],
      tradingAvailability: { isAvailable: true },
    });

    setGlobal({
      ...global,
      perps: {
        ...global.perps,
        trade: {
          id: 'trade-1', accountId: ACCOUNT_ID, assetId: ASSET_ID,
          step: 'review', kind: 'open', side: 'long', amount: '100', leverage: 2,
          quote: buildQuote(),
        },
      },
    });
  }
});

describe('Futures review amounts', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    root = document.createElement('div');
    document.body.append(root);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    root.remove();
  });

  it('shows the swap of an open paid through a route, what it keeps for the fee and the size range', async () => {
    // 1000 DUST swap to 20 GRAM and to no less than 19; 0.5 GRAM of either stays for the deposit's network fee, so the
    // order opens for $27 at the quoted delivery and for $25 at the least one. The swap costs 0.3 GRAM of network fee
    // and the deposit 0.16 GRAM.
    setAmountsReview({
      ...buildQuote(),
      spendBudget: '20',
      notional: '27',
      estimatedCollateral: '13.5',
      estimatedFees: { trading: '4.10359', total: '4.30359' },
      originNetworkFee: { amount: '0.16', symbol: 'GRAM' },
      funding: 'nearIntents',
      swapDeposit: {
        tokenId: 'ton:native', symbol: 'GRAM', decimals: 9, blockchain: 'ton', amountIn: '19.5', amountOut: '14.3',
      },
      route: {
        tokenId: 'ton:EQDUST', symbol: 'DUST', decimals: 9, amountIn: '1000',
        quote: {
          routeId: 'route-1', toAmount: '20', toMinAmount: '19', spendAmount: '19.5', spendMinAmount: '18.5',
          networkFeeByChain: { ton: '0.3' },
        },
        minimum: { amountIn: '18.5', orderSize: '0.00025', notional: '25', collateral: '12.5' },
      },
    } as ApiPerpsQuote);
    TeactDOM.render(<Review asset={ASSET} />, root);
    await flushUi();

    // The thousands are set apart by a narrow no-break space
    expect(getRowValue(root, 'You Pay')).toBe('1\u202f000 DUST');
    expect(getRowValue(root, 'Swap')).toBe('20 GRAM');
    expect(getRowValue(root, 'Kept for Network Fee')).toBe('0.5 GRAM');
    expect(getRowValue(root, 'Fees')).toBe('4.3 USDC + 0.46 GRAM');
    expect(getRowValue(root, 'Position Size')).toBe('$25 – $27');
    expect(root.textContent).toContain('DUST is swapped to GRAM first, and then the position opens. If the price of '
      + 'BTC moves by more than 5% by then, or the position would get less than shown here, the order is not sent '
      + 'and GRAM stays in your wallet.');
  });

  it.each([false, true])('shows every digit of the token it sends, whether a route swaps it: %s', async (hasRoute) => {
    const amountIn = '16.615724495';
    const token = { tokenId: 'ton:native', symbol: 'GRAM', decimals: 9, blockchain: 'ton' };
    setAmountsReview({
      ...buildQuote(),
      funding: 'nearIntents',
      swapDeposit: { ...token, amountIn: hasRoute ? '19.5' : amountIn, amountOut: '14.3' },
      ...(hasRoute && {
        route: {
          tokenId: 'ton:EQDUST', symbol: 'DUST', decimals: 9, amountIn,
          quote: {
            routeId: 'route-1', toAmount: '20', toMinAmount: '19', spendAmount: '19.5', spendMinAmount: '18.5',
            networkFeeByChain: { ton: '0.3' },
          },
        },
      }),
    } as ApiPerpsQuote);
    TeactDOM.render(<Review asset={ASSET} />, root);
    await flushUi();

    expect(getRowValue(root, 'You Pay')).toBe(`16.615724495 ${hasRoute ? 'DUST' : 'GRAM'}`);
  });

  it('shows the least an increase paid through a route adds, its swap, its fees and what stops it', async () => {
    // The position has $100 of collateral and $500 of size. 1000 DUST swap to 20 GRAM and to no less than 19, of which
    // 0.5 GRAM stay for the deposit's network fee. The quoted delivery makes $114.3 and $571.5, the least one $113.5
    // and $567.5. The swap costs 0.3 GRAM of network fee and the deposit 0.16 GRAM.
    setAmountsReview({
      ...buildQuote(),
      kind: 'increase',
      leverage: 5,
      previousCollateral: '100',
      estimatedCollateral: '114.3',
      previousNotional: '500',
      notional: '571.5',
      originNetworkFee: { amount: '0.16', symbol: 'GRAM' },
      funding: 'nearIntents',
      swapDeposit: {
        tokenId: 'ton:native', symbol: 'GRAM', decimals: 9, blockchain: 'ton', amountIn: '19.5', amountOut: '14.3',
      },
      route: {
        tokenId: 'ton:EQDUST', symbol: 'DUST', decimals: 9, amountIn: '1000',
        quote: {
          routeId: 'route-1', toAmount: '20', toMinAmount: '19', spendAmount: '19.5', spendMinAmount: '18.5',
          networkFeeByChain: { ton: '0.3' },
        },
        minimum: {
          amountIn: '18.5', depositAmount: '13.5', orderSize: '0.00135', notional: '567.5', collateral: '113.5',
        },
      },
    } as ApiPerpsQuote);
    TeactDOM.render(<Review asset={ASSET} />, root);
    await flushUi();

    // The position gets no less than these, so the quoted ones are not shown
    expect(getSummaryAmount(root)).toBe('$100→≥\u00a0$113.5');
    expect(getRowValue(root, 'Position Size')).toBe('$500→≥ $567.5');
    expect(root.textContent).not.toContain('114.3');
    expect(root.textContent).not.toContain('571.5');
    // The thousands are set apart by a narrow no-break space
    expect(getRowValue(root, 'You Pay')).toBe('1\u202f000 DUST');
    expect(getRowValue(root, 'Swap')).toBe('20 GRAM');
    expect(getRowValue(root, 'Kept for Network Fee')).toBe('0.5 GRAM');
    expect(getRowValue(root, 'Network Fee')).toBe('0.46 GRAM');
    expect(root.textContent).toContain('DUST is swapped to GRAM first, and then the position is increased. If the '
      + 'price of BTC moves by more than 5% by then, or the position would get less than shown here, the order is not '
      + 'sent and GRAM stays in your wallet.');
  });

  it('shows the opening collateral with cents, rounded half up, as Invested', async () => {
    setAmountsReview({
      ...buildQuote(),
      estimatedCollateral: '11.699',
      notional: '23.398',
      markPrice: '100.37',
      estimatedLiquidationPrice: '52.49',
      paymentAmount: '11.91',
      estimatedRemainingCollateral: '0.021',
      estimatedFees: { trading: '0.02', total: '0.22' },
    });
    TeactDOM.render(<Review asset={ASSET} />, root);
    await flushUi();

    expect(getSummaryAmount(root)).toBe('$11.7');
    expect(getRowValue(root, 'Position Size')).toBe('$23.4');
    expect(getRowValue(root, 'BTC Price')).toBe('$100.37');
    expect(getRowValue(root, 'Liquidation Price')).toBe('$52.49');
    expect(getRowValue(root, 'You Pay')).toBe('11.91 USDC');
    expect(getRowValue(root, 'Unallocated Collateral')).toBe('0.021 USDC');
    expect(root.textContent).not.toContain('≈');
  });

  it('leaves the fee to the payment and shows no fee above the confirmation', async () => {
    setAmountsReview({ ...buildQuote(), estimatedFees: { trading: '0.02', total: '0.22' } });
    TeactDOM.render(<Review asset={ASSET} />, root);
    await flushUi();

    expect(root.textContent).not.toContain('Fee: ');
    expect(getButton('Confirm', root)).toBeDefined();
  });

  it('shows the amounts before and after an increase the same way', async () => {
    setAmountsReview({
      ...buildQuote(),
      kind: 'increase',
      previousCollateral: '20.37',
      estimatedCollateral: '31.69',
      previousNotional: '40.74',
      notional: '63.38',
      liquidationPrice: '51.1',
      estimatedLiquidationPrice: '52.49',
    });
    TeactDOM.render(<Review asset={ASSET} />, root);
    await flushUi();

    expect(getSummaryAmount(root)).toBe('$20.37→$31.69');
    expect(getRowValue(root, 'Position Size')).toBe('$40.74→$63.38');
    expect(getRowValue(root, 'Liquidation Price')).toBe('$51.1→$52.49');
    expect(root.textContent).not.toContain('≈');
  });

  it('shows the network fee of an increase paid through a swap', async () => {
    setAmountsReview({
      ...buildQuote(),
      kind: 'increase',
      funding: 'nearIntents',
      originNetworkFee: { amount: '0.16', symbol: 'GRAM' },
      swapDeposit: {
        tokenId: 'ton:native', symbol: 'GRAM', decimals: 9, blockchain: 'ton', amountIn: '19.5', amountOut: '14.3',
      },
    });
    TeactDOM.render(<Review asset={ASSET} />, root);
    await flushUi();

    expect(getRowValue(root, 'You Pay')).toBe('19.5 GRAM');
    expect(getRowValue(root, 'Network Fee')).toBe('0.16 GRAM');
  });

  it('shows an amount that rounds to the same value once, without an arrow', async () => {
    setAmountsReview({
      ...buildQuote(),
      kind: 'increase',
      previousCollateral: '20.37',
      estimatedCollateral: '20.371',
      previousNotional: '40.74',
      notional: '40.742',
      liquidationPrice: '51.1',
      estimatedLiquidationPrice: '52.49',
    });
    TeactDOM.render(<Review asset={ASSET} />, root);
    await flushUi();

    expect(getSummaryAmount(root)).toBe('$20.37');
    expect(getRowValue(root, 'Position Size')).toBe('$40.74');
    expect(getRowValue(root, 'Liquidation Price')).toBe('$51.1→$52.49');
  });

  it('shows the result of a close, Invested and the prices with cents', async () => {
    setAmountsReview({
      ...buildQuote(),
      kind: 'close',
      previousCollateral: '10.4',
      equity: '15.78',
      profitLoss: '5.38',
      entryPrice: '100.37',
      markPrice: '101.52',
      estimatedReceiveAmount: '15.31',
    });
    TeactDOM.render(<Review asset={ASSET} />, root);
    await flushUi();

    expect(getSummaryAmount(root)).toBe('+\u202F$5.38');
    expect(getRowValue(root, 'Invested')).toBe('$10.4');
    expect(getRowValue(root, 'Current Value')).toBe('$15.78');
    expect(getRowValue(root, 'BTC Price when Opened')).toBe('$100.37');
    expect(getRowValue(root, 'BTC Price Now')).toBe('$101.52');
    expect(getRowValue(root, 'You Receive')).toBe('15.31 USDC');
    expect(root.textContent).not.toContain('≈');
  });
});

function setAmountsReview(quote = buildQuote()) {
  const global = updatePerpsSnapshot(updatePerpsMarket({
    ...INITIAL_STATE,
    settings: { ...INITIAL_STATE.settings, animationLevel: 0 },
    isFuturesEnabled: true,
    currentAccountId: ACCOUNT_ID,
    accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: { arbitrum: { address: '0x1' } } } } },
  }, buildPerpsMarketFixture([ASSET])), ACCOUNT_ID, {
    ...buildPerpsMarketFixture(),
    positions: [],
    totalEquity: '0',
    totalPnl: '0',
    timestamp: Date.now(),
    unavailableDexs: [],
    tradingAvailability: { isAvailable: true },
  });

  setGlobal({
    ...global,
    perps: {
      ...global.perps,
      trade: {
        id: 'trade-1', accountId: ACCOUNT_ID, assetId: ASSET_ID,
        step: 'review', kind: 'open', side: 'long', amount: '100', leverage: 2,
        quote,
      },
    },
  });
}

function buildQuote(): ApiPerpsQuote {
  return {
    id: 'quote-1', accountId: ACCOUNT_ID, assetId: ASSET_ID,
    kind: 'open', side: 'long', leverage: 2, isCross: false,
    inputAmount: '100', collateral: '100', notional: '200', markPrice: '100',
    size: '2', paymentAmount: '100', bridgeFee: '0', createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
  };
}

function getUnitChip(container: HTMLElement) {
  return container.querySelector<HTMLButtonElement>('button[aria-label="Switch Amount Currency"]')!;
}

function getButton(text: string, container: HTMLElement) {
  return Array.from(container.querySelectorAll('button')).find((button) => button.textContent === text)!;
}

function getSummaryAmount(container: HTMLElement) {
  return container.querySelector('.rounded-font')!.textContent;
}

function getRowValue(container: HTMLElement, label: string) {
  const labelElement = Array.from(container.querySelectorAll('span'))
    .find((span) => span.firstChild?.textContent === label);

  return labelElement?.nextElementSibling?.textContent;
}

function getSlippageButton(container: HTMLElement) {
  const label = Array.from(container.querySelectorAll('span'))
    .find((span) => span.firstChild?.textContent === 'Max. Slippage');

  return label!.nextElementSibling!.querySelector('button')!;
}

async function agree(portals: HTMLDivElement) {
  await jest.advanceTimersByTimeAsync(500);
  getButton('Agree and Continue', portals).click();
  await flushUi();
}

async function flushUi() {
  await jest.advanceTimersByTimeAsync(100);
}
