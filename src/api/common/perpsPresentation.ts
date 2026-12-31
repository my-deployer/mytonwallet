import type { ApiBalanceByTokenId, ApiTokenWithPrice } from '../types/misc';
import type {
  ApiPerpsCctpDeposit, ApiPerpsLimits, ApiPerpsListedAsset, ApiPerpsPosition, ApiPerpsSwapDeposit,
  ApiPerpsTradingAvailability,
} from '../types/perps';
import type {
  ApiPerpsAccountPosition, ApiPerpsBalanceWithdrawalPreview, ApiPerpsDraftRequest, ApiPerpsFundingRequirements,
  ApiPerpsOperationKind, ApiPerpsQuote, ApiPerpsTradeIntent,
} from '../types/perpsTrading';

import { ARBITRUM, ARBITRUM_USDC_MAINNET } from '../../config';
import { Big } from '../../lib/big.js';
import { getChainConfig, getIsSupportedChain } from '../../util/chain';
import { fromDecimal } from '../../util/decimals';
import {
  HYPERLIQUID_BUILDER_ORDER_FEE,
  isPerpsMarginChange,
  isPerpsSwapFunding,
  PERPS_BUILD_PRICE_TOLERANCE,
  PERPS_CCTP_FORWARD_FEE_USDC,
  PERPS_CCTP_WITHDRAW_GAS_RESERVE_USDC,
  PERPS_DEFAULT_SLIPPAGE,
  PERPS_LEVERAGE_MARGIN_HEADROOM,
  PERPS_REVIEW_PRICE_TOLERANCE,
} from './perps';
import { assertPerpsCctpDepositIntegrity } from './perpsDeposit';

const MIN_VISIBLE_NETWORK_FEE_USD = 0.5;
/** Highest Hyperliquid perps taker rate: tier 0 on a validator-operated book. */
const PERPS_MAX_TAKER_FEE_RATE = '0.00045';
/** A HIP-3 deployer's fee scale raises its book's fees to at most six times the validator-operated rate. */
const PERPS_HIP3_MAX_FEE_MULTIPLIER = 6;
/** A balance withdrawal is offered above this balance, which delivers 0.02 USDC after the reserve and the bridge fee. */
const PERPS_BALANCE_WITHDRAWAL_MIN_BALANCE = 0.25;
/** How long a reviewed trade or balance withdrawal quote stays valid for signing, in milliseconds */
export const PERPS_QUOTE_LIFETIME = 60_000;
/** How much less USDC a renewed swap may deliver for the same lots before the order is reviewed again */
const PERPS_RENEWED_CREDIT_TOLERANCE = 0.005;

type PerpsDraftAmountContext = {
  asset: ApiPerpsListedAsset;
  draft: ApiPerpsDraftRequest;
  position?: ApiPerpsAccountPosition;
  /** Wallet USDC. Required for a wallet fraction; without it, the order is not checked against the balance. */
  availableUsdc?: string;
  /** The book's spendable HyperCore USDC. Required for the fraction of a new balance-funded order. */
  spendableUsdc?: string;
  /** Paymaster USDC left in the wallet when a gasless deposit's fraction spends the rest. */
  reservedUsdc?: string;
};

/** A market without the backend's canonical exchange index cannot be traded on any book. */
export function getPerpsMarketTradingAvailability(asset: ApiPerpsListedAsset): ApiPerpsTradingAvailability {
  return asset.isDelisted || getPerpsWireAssetIndex(asset) === undefined
    ? { isAvailable: false, reason: 'PerpsTradingUnavailable' }
    : { isAvailable: true };
}

export function getPerpsWireAssetIndex(asset: ApiPerpsListedAsset): number | undefined {
  return isValidPerpsWireAssetIndex(asset.wireAssetIndex) ? asset.wireAssetIndex : undefined;
}

function isValidPerpsWireAssetIndex(index: unknown): index is number {
  return typeof index === 'number' && Number.isSafeInteger(index) && index >= 0;
}

function resolveTargetCollateral({
  asset, draft, position, availableUsdc, spendableUsdc, reservedUsdc,
}: PerpsDraftAmountContext): Big {
  const oldCollateral = Big(position?.collateral ?? 0);
  let target = Big(draft.amount || '0');
  if (draft.reset || draft.leverageOnly) target = oldCollateral;
  if (draft.fraction !== undefined) {
    if (![5, 25, 50, 100, -5, -25, -50, -100].includes(draft.fraction)) throw new Error('PerpsInvalidAmount');

    if (position) {
      target = oldCollateral.mul(Big(100).plus(draft.fraction)).div(100);
    } else {
      const available = draft.funding === 'balance'
        ? getPerpsBalanceAvailableCollateral(asset, draft.leverage, spendableUsdc!)
        : Big(availableUsdc!).minus(PERPS_CCTP_FORWARD_FEE_USDC).minus(reservedUsdc ?? 0);
      target = (available.gt(0) ? available : Big(0)).mul(draft.fraction).div(100);
    }
  }
  return draft.close ? Big(0) : target;
}

/** Whether the draft closes or reduces its position, which only frees margin and takes nothing from the wallet */
export function isPerpsDraftReleasing({ asset, draft, position }: PerpsDraftAmountContext) {
  if (!position || draft.leverageOnly) return false;

  const target = resolveTargetCollateral({ asset, draft, position });
  return target.eq(0) || target.lt(position.collateral);
}

/** The book's spendable HyperCore USDC from `spendableUsdcByDex`; a missing or malformed figure spends nothing. */
export function readPerpsSpendableUsdc(spendableUsdcByDex: Record<string, string> | undefined, dex: string): string {
  return readPositiveDecimal(spendableUsdcByDex?.[dex])?.toFixed() ?? '0';
}

/**
 * What one withdrawal can send, read from the two sources `/perps/withdraw/build` debits. `spendableUsdcByDex` plays no
 * part: it repeats the same money under each book on unified accounts and omits spot USDC on standard ones. A missing
 * or malformed source holds nothing.
 */
export function getPerpsWithdrawalBalance({ withdrawable, spotUsdcAvailable }: {
  withdrawable?: string;
  spotUsdcAvailable?: string;
}) {
  const native = readPositiveDecimal(withdrawable) ?? Big(0);
  const spot = readPositiveDecimal(spotUsdcAvailable) ?? Big(0);

  return native.gt(spot) ? native : spot;
}

export function getPerpsBalanceWithdrawalPreview(
  { withdrawable, spotUsdcAvailable, firstTransferFeeUsdc }: {
    withdrawable?: string; spotUsdcAvailable?: string; firstTransferFeeUsdc?: string;
  },
): ApiPerpsBalanceWithdrawalPreview | undefined {
  if (firstTransferFeeUsdc === undefined) return undefined;
  const balance = getPerpsWithdrawalBalance({ withdrawable, spotUsdcAvailable });
  const firstTransferFee = readPositiveDecimal(firstTransferFeeUsdc);
  const sendable = balance.minus(firstTransferFee ?? 0);
  if (!sendable.gt(PERPS_BALANCE_WITHDRAWAL_MIN_BALANCE)) return undefined;
  const amount = sendable.minus(PERPS_CCTP_WITHDRAW_GAS_RESERVE_USDC).round(6, Big.roundDown);
  return {
    balance: balance.toFixed(),
    amount: amount.toFixed(),
    bridgeFee: String(PERPS_CCTP_FORWARD_FEE_USDC),
    ...(firstTransferFee && { firstTransferFee: firstTransferFee.toFixed() }),
    receiveAmount: amount.minus(PERPS_CCTP_FORWARD_FEE_USDC).toFixed(),
  };
}

/**
 * What a reduce or close should deliver to the wallet: its share of the position's value, less the estimated trading and
 * bridge fees. Unknown without the fee estimate, and when that leaves nothing, in which case no withdrawal is made.
 */
export function getPerpsReceiveEstimate(
  { kind, equity, orderSize, previousSize, estimatedFees }: ApiPerpsQuote,
): string | undefined {
  if (kind !== 'reduce' && kind !== 'close') return undefined;
  if (!estimatedFees || !equity || !orderSize || !previousSize) return undefined;
  const share = kind === 'close' ? Big(1) : Big(orderSize).div(previousSize);
  const amount = Big(equity).mul(share).minus(estimatedFees.total);
  return amount.gt(0) ? amount.round(6, Big.roundDown).toFixed() : undefined;
}

/** A balance-funded draft needs no wallet funds, so no wallet balance is read for it. */
export function getPerpsBalanceFundingRequirements(
  asset: ApiPerpsListedAsset, leverage: number, spendableUsdc: string,
): ApiPerpsFundingRequirements {
  return {
    requiredUsdc: '0',
    requiredBridgeFeeUsdc: '0',
    requiredGasUsdc: '0',
    requiredEth: '0',
    requiredEthUsd: '0',
    usdcBalance: spendableUsdc,
    availableCollateral: getPerpsBalanceAvailableCollateral(asset, leverage, spendableUsdc).toFixed(),
    ethBalance: '0',
    needsUsdc: false,
    needsEth: false,
  };
}

export function getPerpsChargedAmount(quote: ApiPerpsQuote) {
  const { estimatedBalanceCharge, paymentAmount, funding } = quote;
  if (quote.spendBudget && quote.estimatedNetworkFeeUsdc) {
    return Big(paymentAmount).plus(quote.estimatedNetworkFeeUsdc).toFixed();
  }
  if (estimatedBalanceCharge !== undefined) return estimatedBalanceCharge;

  return funding === 'balance' ? getPerpsBalanceDebit(quote) ?? paymentAmount : paymentAmount;
}

function getPerpsNativeNetworkFee(quote: ApiPerpsQuote) {
  return quote.originNetworkFee ?? (quote.spendBudget && quote.estimatedNetworkFeeEth
    ? { amount: quote.estimatedNetworkFeeEth, symbol: 'ETH' } : undefined);
}

/** The network fee of the swap of an open paid through a route, in the native coin of the token's chain */
function getPerpsRouteSwapFee({ route, swapDeposit }: ApiPerpsQuote) {
  const chain = swapDeposit?.blockchain;
  if (!route || !chain || !getIsSupportedChain(chain)) return undefined;

  const amount = route.quote.networkFeeByChain[chain];
  return amount && Big(amount).gt(0) ? { amount, symbol: getChainConfig(chain).nativeToken.symbol } : undefined;
}

/** A refresh can retain a higher reserve after the live fee falls back within the reviewed limit. */
export function isPerpsFeeWithinLimit(quote: ApiPerpsQuote, limit: NonNullable<ApiPerpsQuote['networkFeeLimit']>) {
  const chain = quote.swapDeposit?.blockchain ?? ARBITRUM.chain;
  const amount = limit.isUsdc ? quote.estimatedNetworkFeeUsdc : getPerpsNativeNetworkFee(quote)?.amount;
  if (amount === undefined || !getIsSupportedChain(chain)) return false;

  const token = limit.isUsdc ? ARBITRUM_USDC_MAINNET : getChainConfig(chain).nativeToken;
  return fromDecimal(amount, token.decimals) <= BigInt(limit.amount);
}

/**
 * The payment row shows the full Futures Balance budget or the wallet transfer excluding gas. An open paid through a
 * route sends its token: its swap deposit is of the native coin the swap delivers.
 */
export function getPerpsPaymentAmount(quote: ApiPerpsQuote) {
  if (quote.funding === 'balance') return quote.spendBudget ?? getPerpsChargedAmount(quote);
  return quote.route?.amountIn ?? quote.swapDeposit?.amountIn ?? quote.paymentAmount;
}

/** A small fee can stay in the fee details only when the wallet covers the full reserve */
export function getPerpsPaymentFee(
  quote: ApiPerpsQuote,
  balances: ApiBalanceByTokenId | undefined,
  tokens: Record<string, ApiTokenWithPrice>,
  missingFeeTokenId?: string,
) {
  const fee = getOpenNetworkFee(quote, (tokenId) => tokens[tokenId]);
  if (!fee) return undefined;

  const balance = balances && (balances[fee.tokenId] ?? 0n);
  const isInsufficient = missingFeeTokenId === fee.tokenId
    || (balance !== undefined && balance < BigInt(fee.requiredBalance));
  if (fee.canHideIfCovered && balance !== undefined && !isInsufficient) return undefined;
  return { ...fee, isInsufficient };
}

function getOpenNetworkFee(quote: ApiPerpsQuote, getToken: (tokenId: string) => ApiTokenWithPrice | undefined) {
  const { swapDeposit: swap, networkFeeLimit, estimatedNetworkFeeUsdc } = quote;
  const chain = swap?.blockchain ?? ARBITRUM.chain;
  if (!getIsSupportedChain(chain)) return undefined;

  if (quote.route) {
    // The wallet's own coin pays only for the swap: the deposit's fee comes out of what the swap delivers
    const swapFee = getPerpsRouteSwapFee(quote);
    const { tokenId, decimals } = getChainConfig(chain).nativeToken;
    const price = getToken(tokenId)?.priceUsd;
    return swapFee && {
      ...swapFee, tokenId, requiredBalance: fromDecimal(swapFee.amount, decimals).toString(),
      canHideIfCovered: Boolean(price) && isSmallNetworkFee(Big(swapFee.amount).times(price)),
    };
  }

  const fee = estimatedNetworkFeeUsdc
    ? { amount: estimatedNetworkFeeUsdc, symbol: ARBITRUM_USDC_MAINNET.symbol }
    : getPerpsNativeNetworkFee(quote);
  if (!fee || !Big(fee.amount).gt(0)) return undefined;

  const { tokenId, decimals } = estimatedNetworkFeeUsdc ? ARBITRUM_USDC_MAINNET : getChainConfig(chain).nativeToken;
  const reserve = networkFeeLimit ? BigInt(networkFeeLimit.amount) : fromDecimal(fee.amount, decimals);
  const paysInFeeToken = estimatedNetworkFeeUsdc || (swap && !swap.contract);
  const payment = paysInFeeToken ? fromDecimal(getPerpsPaymentAmount(quote), decimals) : 0n;
  const price = getToken(tokenId)?.priceUsd;
  const usd = estimatedNetworkFeeUsdc ?? quote.estimatedNetworkFeeUsd
    ?? (price ? Big(fee.amount).times(price) : undefined);
  return {
    ...fee, tokenId, requiredBalance: (payment + reserve).toString(),
    canHideIfCovered: usd !== undefined && isSmallNetworkFee(usd),
  };
}

function isSmallNetworkFee(usd: string | Big) {
  return Big(usd).lt(MIN_VISIBLE_NETWORK_FEE_USD);
}

/** A deposit leaves part of its USDC credit free. A balance-funded order leaves the unused part of the budget. */
export function getPerpsOpenBudgetBreakdown(quote: ApiPerpsQuote) {
  const { estimatedFees, estimatedNetworkFeeUsdc } = quote;
  const nativeFee = sumNativeFees(getPerpsRouteSwapFee(quote), getPerpsNativeNetworkFee(quote));
  const isFromBalance = quote.funding === 'balance';
  const hasNetworkFee = isFromBalance || Boolean(nativeFee) || estimatedNetworkFeeUsdc !== undefined;
  const feesUsdc = estimatedFees && hasNetworkFee
    ? Big(estimatedFees.total).plus(estimatedNetworkFeeUsdc ?? 0).toFixed()
    : undefined;
  const remaining = isFromBalance ? getPerpsRemainingBudget(quote) : quote.estimatedRemainingCollateral;

  return { feesUsdc, nativeFee, remaining };
}

/** The swap of an open paid through a route and the deposit after it pay their network fees in the same native coin */
function sumNativeFees(swapFee?: { amount: string; symbol: string }, depositFee?: { amount: string; symbol: string }) {
  if (!swapFee || !depositFee) return swapFee ?? depositFee;
  return { amount: Big(swapFee.amount).plus(depositFee.amount).toFixed(), symbol: depositFee.symbol };
}

function getPerpsRemainingBudget({ spendBudget, estimatedBalanceCharge }: ApiPerpsQuote) {
  return spendBudget !== undefined && estimatedBalanceCharge !== undefined
    ? Big(spendBudget).minus(estimatedBalanceCharge).toFixed() : undefined;
}

/** Keep the charge for receipts separate from the budget shown before execution */
export function getPerpsOpenPayment(
  quote: ApiPerpsQuote, getToken: (tokenId: string) => ApiTokenWithPrice | undefined,
) {
  const breakdown = getPerpsOpenBudgetBreakdown(quote);
  if (quote.funding === 'balance' && quote.spendBudget) {
    const amount = getPerpsChargedAmount(quote);
    return { amount, transferAmount: amount, balanceBudget: quote.spendBudget, breakdown };
  }

  const swap = quote.swapDeposit;
  const fee = breakdown.nativeFee;
  const transferAmount = getPerpsPaymentAmount(quote);
  const networkFee = getOpenNetworkFee(quote, getToken);
  // An open paid through a route pays the token, and the network fee of its swap beside it
  if (quote.route) return { amount: transferAmount, transferAmount, networkFee, breakdown };
  if (swap && fee && !swap.contract) {
    return { amount: Big(swap.amountIn).plus(fee.amount).toFixed(), transferAmount, networkFee, breakdown };
  }
  return { amount: swap?.amountIn ?? getPerpsChargedAmount(quote), fee, transferAmount, networkFee, breakdown };
}

/**
 * What a balance-funded quote takes from the book's spendable USDC: the margin and the estimated trading fee on top.
 * A leverage change places no order, so it pays no trading fee. Unknown without the backend's fee estimate.
 */
export function getPerpsBalanceDebit({
  kind, paymentAmount, estimatedFees, spendBudget, estimatedCollateral,
}: ApiPerpsQuote) {
  if (kind === 'marginRemoval') return '0';
  const tradingFee = kind === 'leverage' || kind === 'marginTopUp' ? '0' : estimatedFees?.trading;
  const margin = spendBudget ? estimatedCollateral ?? paymentAmount : paymentAmount;
  return tradingFee === undefined ? undefined : Big(margin).plus(tradingFee).toFixed();
}

/** Without a fee estimate reserve the same fee headroom the balance check uses. */
export function getPerpsBalanceReserve(quote: ApiPerpsQuote, asset: ApiPerpsListedAsset) {
  return quote.spendBudget ?? getPerpsBalanceDebit(quote)
    ?? Big(quote.paymentAmount).mul(getPerpsBalanceFeeRate(asset).mul(quote.leverage).plus(1))
      .round(6, Big.roundUp).toFixed();
}

/**
 * Refuses a balance-funded quote whose margin and estimated trading fee exceed the book's spendable USDC. Without the
 * backend's fee estimate, the margin may not exceed the most the headroom leaves.
 */
export function assertPerpsBalanceCovers(quote: ApiPerpsQuote, asset: ApiPerpsListedAsset, spendableUsdc: string) {
  if (quote.funding !== 'balance') return;
  const requiredBalance = quote.spendBudget ?? getPerpsBalanceDebit(quote);
  if (requiredBalance !== undefined
    ? Big(requiredBalance).gt(spendableUsdc)
    : Big(quote.paymentAmount).gt(getPerpsBalanceAvailableCollateral(asset, quote.leverage, spendableUsdc))) {
    throw Object.assign(new Error('PerpsInsufficientBalance'), {
      requiredBalance,
      availableBalance: spendableUsdc,
    });
  }
}

/**
 * The most a balance-funded order can post as margin from the book's spendable USDC, leaving room for its trading
 * fee on the full notional: `spendable / (1 + leverage × rate)`, rounded down to micro-USDC.
 */
function getPerpsBalanceAvailableCollateral(asset: ApiPerpsListedAsset, leverage: number, spendableUsdc: string): Big {
  const available = Big(spendableUsdc).div(getPerpsBalanceFeeRate(asset).mul(leverage).plus(1))
    .round(6, Big.roundDown);
  return available.gt(0) ? available : Big(0);
}

/**
 * Trading-fee rate the balance headroom reserves: the book's highest taker rate plus the builder fee every order
 * carries, rounded up to 0.01% so the backend's fee estimate, rounded to micro-USDC, stays within it.
 */
function getPerpsBalanceFeeRate(asset: ApiPerpsListedAsset): Big {
  const taker = Big(PERPS_MAX_TAKER_FEE_RATE).mul(asset.dex ? PERPS_HIP3_MAX_FEE_MULTIPLIER : 1);
  return taker.plus(Big(HYPERLIQUID_BUILDER_ORDER_FEE).div(100_000)).round(4, Big.roundUp);
}

/** Isolated first-tier estimate. Review gets the liquidation price for the actual fill and maintenance tier. */
export function estimatePerpsOpenLiquidationPrice(
  asset: ApiPerpsListedAsset, side: ApiPerpsQuote['side'], leverage: number,
) {
  const price = asset.context.midPx ?? asset.context.markPx;
  if (!(Number(price) > 0) || !(asset.maxLeverage > 0) || leverage < 1) return undefined;

  const direction = side === 'long' ? 1 : -1;
  const maintenance = Big(direction).div(2 * asset.maxLeverage);
  const liquidation = Big(price).mul(leverage - direction).div(leverage).div(Big(1).minus(maintenance));
  return liquidation.gt(0) ? liquidation.toFixed() : undefined;
}

/** Price the rounded lots before rounding the initial margin to the USDC precision */
export function getPerpsOpenAmounts(size: Big, price: string, leverage: number) {
  const notional = size.mul(price);
  return { notional, collateral: notional.div(leverage).round(6, Big.roundDown) };
}

/**
 * A display-only estimate from the live mid and the last wallet fee reserve. Review prices the actual depth,
 * account fee tier and any token swap. Like other previews this carries no quote ID or order to sign.
 */
export function getPerpsOpenPreview(
  asset: ApiPerpsListedAsset,
  { accountId, amount, leverage, side, fundingSource, depositTokenId, funding }: {
    accountId: string;
    amount: string;
    leverage: number;
    side: ApiPerpsQuote['side'];
    fundingSource?: ApiPerpsDraftRequest['funding'];
    depositTokenId?: string;
    funding?: ApiPerpsFundingRequirements;
  },
  slippage?: number,
): ApiPerpsQuote | undefined {
  const price = asset.context.midPx ?? asset.context.markPx;
  if (!(Number(price) > 0) || !(Number(amount) > 0) || leverage < 1) return undefined;

  // Every swap source prices a preview alike. Review asks the SDK, which names the actual one.
  const source = depositTokenId ? 'nearIntents' : fundingSource === 'balance' ? 'balance' : undefined;
  const bridgeFee = source ? '0' : String(PERPS_CCTP_FORWARD_FEE_USDC);
  const gas = source ? undefined : funding;
  const deposit = Big(amount).minus(gas?.requiredGasUsdc ?? 0);
  const credit = deposit.minus(bridgeFee);
  if (credit.lte('0.000001')) return undefined;

  const rate = getPerpsBalanceFeeRate(asset);
  const tolerance = normalizePerpsSlippage(slippage);
  const divisor = rate.mul(leverage).plus(1).mul(Big(1).plus(tolerance));
  const margin = credit.minus('0.000001').div(divisor).round(6, Big.roundDown);
  const size = margin.mul(leverage).div(price).round(asset.szDecimals, Big.roundDown);
  const { notional, collateral } = getPerpsOpenAmounts(size, price, leverage);
  const trading = notional.mul(rate).round(6);
  const charge = collateral.plus(trading);

  return {
    id: '', accountId, assetId: asset.id, kind: 'open', side, leverage, isCross: false, createdAt: 0, expiresAt: 0,
    spendBudget: amount, inputAmount: margin.toFixed(), collateral: collateral.toFixed(),
    estimatedCollateral: collateral.toFixed(), size: size.toFixed(), notional: notional.toFixed(),
    markPrice: asset.context.markPx, referencePrice: price, slippage: tolerance,
    estimatedLiquidationPrice: estimatePerpsOpenLiquidationPrice(asset, side, leverage),
    funding: source, bridgeFee, paymentAmount: source === 'balance' ? collateral.toFixed() : deposit.toFixed(),
    estimatedFees: { trading: trading.toFixed(), total: trading.plus(bridgeFee).toFixed() },
    ...(source === 'balance' && { estimatedBalanceCharge: charge.toFixed() }),
    ...(gas && {
      estimatedRemainingCollateral: credit.minus(charge).toFixed(),
      ...(Number(gas.requiredEth) > 0
        ? { estimatedNetworkFeeEth: gas.requiredEth, estimatedNetworkFeeUsd: gas.requiredEthUsd }
        : { estimatedNetworkFeeUsdc: gas.requiredGasUsdc }),
    }),
  };
}

export function getPerpsUsdcShortfall(required: string, available: string) {
  const missing = Big(required).minus(available);
  return missing.gt(0) ? missing.round(6, Big.roundUp).toFixed() : undefined;
}

/** Arbitrum funding is required only for orders that deposit more collateral. */
export function getPerpsFundingRequirements(params: PerpsDraftAmountContext & {
  availableUsdc: string;
  availableEth: string;
  depositLimits: Pick<ApiPerpsLimits, 'minOpenDepositUsdc' | 'minIncreaseDepositUsdc'>;
  leverageDepositAmount?: string;
  /** Paymaster cost in USDC. Set when the deposit is gasless. */
  requiredGasUsdc?: string;
  /** Deposit gas in ETH. Set when the wallet pays that gas; `usd` is absent while the ETH price is unknown. */
  nativeFee?: { eth: string; usd?: string };
}): ApiPerpsFundingRequirements {
  const { draft, position, availableUsdc, availableEth, depositLimits } = params;
  if (draft.editing && !position) throw new Error('PerpsPositionChanged');
  // A gasless deposit's fraction leaves the paymaster cost in the wallet; ETH-paid gas reserves nothing in USDC
  const gasReserve = params.nativeFee ? '0' : readPerpsGasUsdcReserve(params.requiredGasUsdc);
  const availableCollateral = resolveTargetCollateral({
    asset: params.asset,
    availableUsdc,
    reservedUsdc: gasReserve,
    draft: { ...draft, fraction: 100, close: false },
  });
  const delta = resolveTargetCollateral({ ...params, reservedUsdc: gasReserve })
    .minus(position?.collateral ?? 0);
  const deposits = params.leverageDepositAmount !== undefined
    ? Big(params.leverageDepositAmount).gt(0) : !draft.close && (!draft.editing || delta.gt(0));
  const minimum = position
    ? depositLimits.minIncreaseDepositUsdc
    : depositLimits.minOpenDepositUsdc;
  const payment = params.leverageDepositAmount !== undefined
    ? Big(params.leverageDepositAmount) : delta.plus(PERPS_CCTP_FORWARD_FEE_USDC).round(6, Big.roundUp);
  const requiredUsdc = deposits ? (payment.gt(minimum) ? payment : Big(minimum)).toFixed() : '0';
  let requiredGasUsdc = '0';
  let requiredEth = '0';
  let requiredEthUsd = '0';
  let needsEth = false;
  if (deposits && params.nativeFee) {
    // Without an ETH price, the requirement uses a display reserve of 0.0001 ETH
    const priced = params.nativeFee.usd !== undefined ? params.nativeFee : { eth: '0.0001', usd: '0.25' };
    requiredEth = priced.eth;
    requiredEthUsd = priced.usd ?? '0';
    needsEth = Big(availableEth).lte(0);
  } else if (deposits) {
    requiredGasUsdc = gasReserve;
  }
  const buyUsdc = getPerpsUsdcShortfall(Big(requiredUsdc).plus(requiredGasUsdc).toFixed(), availableUsdc);
  return {
    requiredUsdc,
    requiredBridgeFeeUsdc: deposits ? String(PERPS_CCTP_FORWARD_FEE_USDC) : '0',
    requiredGasUsdc,
    requiredEth,
    requiredEthUsd,
    usdcBalance: availableUsdc,
    availableCollateral: availableCollateral.gt(0) ? availableCollateral.toFixed() : '0',
    ethBalance: availableEth,
    needsUsdc: Boolean(buyUsdc),
    buyUsdc,
    needsEth,
  };
}

/** Non-negative paymaster USDC to leave in the wallet when sizing a gasless deposit. */
function readPerpsGasUsdcReserve(requiredGasUsdc?: string): string {
  if (requiredGasUsdc === undefined) return '0';
  try {
    const reserve = Big(requiredGasUsdc);
    return reserve.gte(0) ? reserve.toFixed() : '0';
  } catch {
    return '0';
  }
}

export function getPerpsPositionMark(asset: ApiPerpsListedAsset, position: ApiPerpsPosition) {
  if (asset.context?.markPx) return asset.context.markPx;
  const size = Big(position.szi).abs();
  return size.gt(0) ? readPositiveDecimal(position.positionValue)?.div(size).toFixed() : undefined;
}

export function normalizePerpsPosition(
  accountId: string,
  asset: ApiPerpsListedAsset,
  raw: ApiPerpsPosition,
): ApiPerpsAccountPosition {
  const pnl = Big(raw.unrealizedPnl);
  const margin = Big(raw.marginUsed);
  const isolated = raw.leverage.type === 'isolated';
  const collateral = isolated ? margin.minus(pnl) : margin;
  const warningPrice = getLiquidationWarningPrice(raw);
  const side = Big(raw.szi).lt(0) ? 'short' : 'long';
  return {
    id: `${accountId}/${asset.id}`,
    assetId: asset.id,
    dex: asset.dex,
    side,
    size: Big(raw.szi).abs().toFixed(),
    collateral: collateral.toFixed(),
    equity: (isolated ? margin : margin.plus(pnl)).toFixed(),
    liquidationWarningPrice: warningPrice?.toFixed(),
    isNearLiquidation: isPerpsPositionNearLiquidation(getPerpsPositionMark(asset, raw), side, warningPrice),
    returnOnEquity: collateral.gt(0) ? pnl.div(collateral).toFixed() : undefined,
    funding: raw.cumFunding && Big(0).minus(raw.cumFunding.sinceOpen).toFixed(),
    raw,
  };
}

export function getPerpsOpenInterestUsd(asset: ApiPerpsListedAsset): string | undefined {
  try {
    if (!asset.context.openInterest) return undefined;
    const quantity = Big(asset.context.openInterest);
    const price = Big(asset.context.markPx);
    return quantity.gte(0) && price.gt(0) ? quantity.mul(price).toFixed() : undefined;
  } catch {
    return undefined;
  }
}

/** Warn after consuming 80% of the entry-to-liquidation price distance, in either direction. */
function getLiquidationWarningPrice(position: ApiPerpsPosition) {
  if (!position.entryPx || !position.liquidationPx) return undefined;
  try {
    const entry = Big(position.entryPx);
    const liquidation = Big(position.liquidationPx);
    const size = Big(position.szi);
    if (entry.lte(0) || liquidation.lte(0) || size.eq(0)) return undefined;
    const delta = liquidation.minus(entry);
    if (size.gt(0) ? delta.gte(0) : delta.lte(0)) return undefined;
    return entry.plus(delta.mul('0.8'));
  } catch {
    return undefined;
  }
}

function isPerpsPositionNearLiquidation(
  markPrice: string | undefined, side: ApiPerpsAccountPosition['side'], warningPrice: Big | undefined,
): boolean {
  if (!markPrice || !warningPrice) return false;
  try {
    const mark = Big(markPrice);
    return mark.gt(0) && (side === 'short' ? mark.gte(warningPrice) : mark.lte(warningPrice));
  } catch {
    return false;
  }
}

export function resolvePerpsTradeIntent(
  request: ApiPerpsDraftRequest | ApiPerpsTradeIntent, position?: ApiPerpsAccountPosition,
): ApiPerpsDraftRequest {
  if (!('kind' in request)) return request;
  if (request.kind === 'open') {
    const amount = Big(request.depositAmount).minus(PERPS_CCTP_FORWARD_FEE_USDC);
    if (amount.lte(0)) throw new Error('PerpsInvalidAmount');
    return { assetId: request.assetId, side: request.side, amount: amount.toFixed(), leverage: request.leverage };
  }
  if (!position) throw new Error('PerpsPositionChanged');
  const draft: ApiPerpsDraftRequest = {
    assetId: request.assetId, side: position.side, amount: position.collateral,
    leverage: position.raw.leverage.value, editing: true,
  };
  switch (request.kind) {
    case 'increase': {
      const credit = Big(request.amount).minus(PERPS_CCTP_FORWARD_FEE_USDC);
      if (credit.lte(0)) throw new Error('PerpsInvalidAmount');
      draft.amount = Big(position.collateral).plus(credit).toFixed();
      break;
    }
    case 'reduce': {
      const released = Big(request.amount);
      if (released.lte(0)) throw new Error('PerpsInvalidAmount');
      draft.amount = Big(position.collateral).minus(released).toFixed();
      break;
    }
    case 'leverage':
      draft.leverage = request.leverage;
      draft.leverageOnly = true;
      break;
    case 'close':
      draft.close = true;
      break;
  }
  return draft;
}

/**
 * Smallest collateral an increase must add so its rounded order is worth `floor` USDC.
 * The size is the same lot rounding the backend uses before it checks the order notional.
 */
export function minimumIncreaseCollateral(price: Big, leverage: number, szDecimals: number, floor: Big): Big {
  const lot = Big(10).pow(-szDecimals);
  let size = floor.div(price).div(lot).round(0, Big.roundUp).mul(lot);

  if (size.lte(0)) size = lot;

  while (size.mul(price).round(2).lt(floor)) {
    size = size.plus(lot);
  }

  return size.mul(price).div(leverage).round(6, Big.roundUp);
}

/**
 * A lower target takes its share of the invested collateral off the size, in whole lots rounded up. Hyperliquid frees
 * the same share of the isolated margin, which also holds the profit or loss.
 */
function getPerpsReduction(position: ApiPerpsAccountPosition, target: Big, szDecimals: number) {
  const { collateral, size: positionSize, raw } = position;
  const lotsPerCoin = Big(10).pow(szDecimals);
  const lots = Big(collateral).minus(target).mul(positionSize).mul(lotsPerCoin).div(collateral);
  // The tolerance keeps the rounding of the division from adding a lot
  const size = lots.minus('1e-8').round(0, Big.roundUp).div(lotsPerCoin);

  return { size, releasedMargin: size.mul(raw.marginUsed).div(positionSize).round(6, Big.roundDown) };
}

/**
 * Refuses a reduction that leaves less than the least margin, frees no more than the bridge fee or sells less than $10.
 * The limits hold for the margin, and are named in the invested collateral that the input edits. A limit is named only
 * if an amount in whole cents, as the input takes them, passes it and the other two.
 */
function assertPerpsReduction(
  quote: ApiPerpsQuote, asset: ApiPerpsListedAsset, position: ApiPerpsAccountPosition,
  reduction: ReturnType<typeof getPerpsReduction>, minPositionMargin: Big,
) {
  const { collateral, size: positionSize, raw: { marginUsed } } = position;
  const { szDecimals } = asset;
  // Hyperliquid refuses a reduce-only order worth under the same $10 at its limit, which the build sets within the room
  // to the worst price
  const limit = getPerpsReviewedLimitPrice(
    Big(quote.referencePrice!), szDecimals, isPerpsQuoteBuying(quote), getPerpsBuildSlippage(quote, asset),
  );
  const getError = ({ size, releasedMargin }: typeof reduction) => {
    if (Big(positionSize).minus(size).mul(marginUsed).lt(minPositionMargin.mul(positionSize))) return 'margin';
    if (releasedMargin.lte(PERPS_CCTP_FORWARD_FEE_USDC)) return 'fee';
    return size.mul(limit).lt(minPositionMargin) ? 'order' : undefined;
  };
  const isAccepted = (target: Big) => !getError(getPerpsReduction(position, target, szDecimals));
  // The size of `margin` at the position's share, in whole lots rounded up
  const getSize = (margin: Big) => margin.mul(positionSize).div(marginUsed).round(szDecimals, Big.roundUp);
  const getCollateral = (size: Big) => size.mul(collateral).div(positionSize);

  const error = getError(reduction);
  if (!error) return;

  if (error === 'margin') {
    const minimumAmount = getCollateral(getSize(minPositionMargin));
    throw Object.assign(new Error('PerpsAmountTooSmall'), isAccepted(minimumAmount.round(2, Big.roundUp))
      && { minimumAmount: minimumAmount.toFixed(), isMinimumExclusive: false });
  }

  // The released margin is rounded down to 6 digits, so this is the least that exceeds the fee
  const feeSize = getSize(Big(PERPS_CCTP_FORWARD_FEE_USDC).plus('0.000001'));
  if (error === 'order' || feeSize.mul(limit).lt(minPositionMargin)) throw new Error('PerpsOrderTooSmall');

  const refusedSize = feeSize.minus(Big(10).pow(-szDecimals));
  const refusedAmount = Big(collateral).minus(getCollateral(refusedSize)).round(2, Big.roundUp);
  throw Object.assign(new Error('PerpsAmountTooSmall'), isAccepted(refusedAmount.minus('0.01'))
    && { minimumReduction: Big(collateral).minus(refusedAmount).round(2, Big.roundUp).toFixed() });
}

/** Resolve target collateral into the backend's gross USDC resize intent. */
export function resolvePerpsDraft(params: {
  accountId: string;
  address: string;
  asset: ApiPerpsListedAsset;
  draft: ApiPerpsDraftRequest;
  position?: ApiPerpsAccountPosition;
  requestedKind?: ApiPerpsOperationKind;
  /** Wallet USDC. Display previews omit it unless the draft is a wallet fraction, and skip the balance check. */
  availableUsdc?: string;
  /** The book's spendable HyperCore USDC, which a balance draft's fraction shares. */
  spendableUsdc?: string;
  /** Paymaster USDC left in the wallet when a gasless deposit's fraction spends the rest. */
  reservedUsdc?: string;
  /** `limitsByChain` for this asset's chain from `GET /perps/assets`. */
  depositLimits: ApiPerpsLimits;
  openBudget?: { orderMargin: string; depositAmount: string };
  now: number;
  id: string;
}): ApiPerpsQuote {
  const { accountId, address, asset, draft, position, now, id } = params;
  const price = Big(asset.context.markPx);
  if (price.lte(0)) throw new Error('PerpsMarketUnavailable');
  if (draft.editing && !position) throw new Error('PerpsPositionChanged');
  if (draft.leverageOnly && (!draft.editing || !position)) throw new Error('PerpsPositionChanged');
  if (!draft.editing && position) throw new Error('PerpsPositionExists');
  const keepsLeverage = position && draft.leverage === position.raw.leverage.value && !draft.leverageOnly;
  if (!Number.isInteger(draft.leverage) || draft.leverage < 1
    || (!keepsLeverage && draft.leverage > asset.maxLeverage)) {
    throw new Error('PerpsInvalidLeverage');
  }
  if (position && !draft.close && draft.leverageOnly === false && draft.leverage !== position.raw.leverage.value) {
    throw new Error('PerpsPositionChanged');
  }
  const leverage = draft.leverage;
  const side = position?.side ?? draft.side;
  const oldCollateral = position ? Big(position.collateral) : Big(0);
  const oldSize = position ? Big(position.raw.szi).abs() : Big(0);
  const fee = Big(PERPS_CCTP_FORWARD_FEE_USDC);
  const budget = params.openBudget;
  const target = budget ? Big(budget.orderMargin) : resolveTargetCollateral(params);
  if ((target.lt(0) && !params.requestedKind) || (!position && target.lte(0))) {
    throw new Error('PerpsInvalidAmount');
  }
  if (position && oldCollateral.lte(0) && !draft.close
    && (!params.requestedKind || params.requestedKind === 'reduce')) {
    throw new Error('PerpsPositionChanged');
  }
  const delta = target.minus(oldCollateral);
  const requestedKind = params.requestedKind === 'leverage' && leverage === position?.raw.leverage.value
    ? 'unchanged' : params.requestedKind;
  const kind = requestedKind ?? (!position
    ? 'open'
    : target.eq(0)
      ? 'close'
      : delta.gt(0)
        ? 'increase'
        : delta.lt(0)
          ? 'reduce'
          : leverage !== position.raw.leverage.value
            ? 'leverage'
            : 'unchanged');
  if (position && position.raw.leverage.type !== 'isolated' && kind !== 'close' && kind !== 'unchanged') {
    throw new Error('PerpsMarketUnavailable');
  }
  if (position && kind !== 'leverage' && kind !== 'close' && leverage !== position.raw.leverage.value) {
    throw new Error('PerpsChangeLeverageSeparately');
  }
  const reducing = kind === 'reduce' || kind === 'close';
  const shouldKeepProceeds = kind === 'close' && draft.withdrawToWallet === false;
  const fromBalance = draft.funding === 'balance' && (kind === 'open' || kind === 'increase' || kind === 'leverage');
  const depositFee = fromBalance ? Big(0) : fee;
  const deposit = budget && !fromBalance ? Big(budget.depositAmount) : delta.plus(depositFee).round(6, Big.roundUp);
  const payment = kind === 'open' || kind === 'increase' ? deposit : Big(0);
  const reduction = position && kind === 'reduce' ? getPerpsReduction(position, target, asset.szDecimals) : undefined;
  let tradeSize: Big;
  if (kind === 'close') {
    tradeSize = oldSize;
  } else if (reduction) {
    tradeSize = reduction.size;
  } else {
    tradeSize = payment.gt(0)
      ? (budget ? target : payment.minus(depositFee)).mul(leverage).div(price).round(asset.szDecimals, Big.roundDown)
      : Big(0);
  }
  if (!fromBalance && params.availableUsdc !== undefined && payment.gt(params.availableUsdc)) {
    throw new Error('PerpsInsufficientUsdc');
  }

  const minPositionMargin = Big(params.depositLimits.minPositionMarginUsdc);
  const targetMargin = position ? Big(position.raw.marginUsed).plus(delta) : target;
  // Deposit minimums are bridge limits; an order paid from the balance bridges nothing
  const isDepositTooSmall = !fromBalance && (
    (kind === 'open' && payment.lt(params.depositLimits.minOpenDepositUsdc))
    || (kind === 'increase' && !payment.gt(params.depositLimits.minIncreaseDepositUsdc))
  );
  const isMarginTooSmall = (kind === 'open' || kind === 'increase') && targetMargin.lt(minPositionMargin);
  // An increase's own order has the same $10 notional floor as an open.
  const orderNotional = tradeSize.mul(price).round(2);
  const isOrderTooSmall = kind === 'increase' && orderNotional.lt(minPositionMargin);
  if (isDepositTooSmall || isMarginTooSmall || isOrderTooSmall) {
    // The input edits invested collateral; the margin minimum also accounts for unrealized profit or loss
    let minimumAmount = position
      ? oldCollateral.plus(minPositionMargin).minus(position.raw.marginUsed) : minPositionMargin;
    let isMinimumExclusive = false;

    if (!fromBalance && (kind === 'open' || kind === 'increase')) {
      const depositMinimum = oldCollateral.plus(kind === 'open'
        ? params.depositLimits.minOpenDepositUsdc
        : params.depositLimits.minIncreaseDepositUsdc).minus(depositFee);

      if (depositMinimum.gte(minimumAmount)) {
        minimumAmount = depositMinimum;
        isMinimumExclusive = kind === 'increase';
      }
    }

    if (isOrderTooSmall) {
      const orderMinimum = oldCollateral.plus(
        minimumIncreaseCollateral(price, leverage, asset.szDecimals, minPositionMargin),
      );

      if (orderMinimum.gte(minimumAmount)) {
        minimumAmount = orderMinimum;
        isMinimumExclusive = false;
      }
    }

    throw Object.assign(new Error('PerpsAmountTooSmall'), {
      minimumAmount: minimumAmount.toFixed(), isMinimumExclusive,
    });
  }
  const targetSize
    = kind === 'leverage' || kind === 'unchanged'
      ? oldSize : reducing ? oldSize.minus(tradeSize) : oldSize.plus(tradeSize);
  const quote: ApiPerpsQuote = {
    id,
    accountId,
    assetId: asset.id,
    wireAssetIndex: getPerpsWireAssetIndex(asset),
    kind,
    side,
    leverage,
    previousLeverage: position?.raw.leverage.value,
    isCross: position?.raw.leverage.type === 'cross',
    ...(budget && { spendBudget: draft.amount }),
    inputAmount: target.round(6, Big.roundDown).toFixed(),
    collateral: target.toFixed(),
    previousCollateral: position?.collateral,
    ...(reduction && { estimatedCollateral: oldCollateral.mul(targetSize).div(oldSize).round(6).toFixed() }),
    previousFunding: position?.funding,
    equity: position?.equity,
    profitLoss: position?.raw.unrealizedPnl,
    returnOnEquity: position?.returnOnEquity,
    size: targetSize.toFixed(),
    orderSize: tradeSize.toFixed(),
    previousSize: position ? oldSize.toFixed() : undefined,
    notional: targetSize.mul(price).toFixed(),
    previousNotional: position ? oldSize.mul(price).toFixed() : undefined,
    markPrice: price.toFixed(),
    entryPrice: position?.raw.entryPx ?? undefined,
    liquidationPrice: position?.raw.liquidationPx ?? undefined,
    paymentAmount: payment.toFixed(),
    receiveStatus: reducing ? 'pending' : undefined,
    ...(shouldKeepProceeds && { withdrawToWallet: false }),
    bridgeFee: !fromBalance && !shouldKeepProceeds && (payment.gt(0) || reducing) ? fee.toFixed() : '0',
    createdAt: now,
    expiresAt: now + PERPS_QUOTE_LIFETIME,
  };
  if (fromBalance) quote.funding = 'balance';
  applyPerpsWorstPrice(quote, asset, draft.slippage);
  if (position && reduction) assertPerpsReduction(quote, asset, position, reduction, minPositionMargin);
  // Execution narrows this to the room left before `quote.worstPrice`
  const common = { chain: asset.chain, address, asset: asset.id, slippage: Number(PERPS_BUILD_PRICE_TOLERANCE) };
  const funding = fromBalance ? { fundingSource: 'balance' as const } : undefined;
  if (kind === 'open' && fromBalance) {
    quote.openFromBalance = {
      ...common, side, amount: budget?.depositAmount ?? payment.toFixed(), leverage, isCross: false,
      ...(budget && { orderMargin: budget.orderMargin }),
    };
  } else if (kind === 'open') {
    quote.open = {
      ...common,
      side,
      depositAmount: payment.toFixed(),
      ...(budget && { orderMargin: budget.orderMargin }),
      leverage,
      isCross: false,
    };
  } else if (kind === 'close') {
    quote.close = { ...common };
  } else if (kind === 'leverage') {
    quote.modify = { ...common, leverage, ...funding };
  } else if (kind !== 'unchanged') {
    quote.modify = {
      ...common,
      depositAmount: (reduction?.releasedMargin ?? payment).toFixed(),
      reduceOnly: reducing,
      ...(reduction && { size: tradeSize.toFixed() }),
      ...funding,
    };
  }
  return quote;
}

/**
 * Gross USDC from `/perps/position/modify/estimate`, which the deposit covers with headroom. `"0"` leaves the position
 * size unchanged. Without `availableUsdc` (display previews), the deposit is not checked against the wallet balance.
 */
export function applyPerpsLeverageChangeDeposit(
  quote: ApiPerpsQuote,
  depositAmount: string,
  availableUsdc?: string,
) {
  if (quote.kind !== 'leverage' || quote.modify?.leverage === undefined) {
    throw new Error('PerpsReviewChanged');
  }

  const trimmed = depositAmount.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(trimmed)) throw new Error('PerpsInvalidAmount');
  const needed = Big(trimmed);
  if (needed.eq(0)) {
    quote.modify = { ...quote.modify, depositAmount: '0' };
    quote.paymentAmount = '0';
    quote.bridgeFee = '0';
    return;
  }

  const fee = Big(PERPS_CCTP_FORWARD_FEE_USDC);
  if (needed.lte(fee)) throw new Error('PerpsAmountTooSmall');
  if (availableUsdc !== undefined && needed.gt(availableUsdc)) throw new Error('PerpsInsufficientUsdc');

  const deposit = addPerpsLeverageMarginHeadroom(quote, needed, availableUsdc);
  quote.paymentAmount = deposit.toFixed();
  quote.bridgeFee = fee.toFixed();
  quote.collateral = Big(quote.collateral).plus(deposit.minus(fee)).toFixed();
  quote.modify = { ...quote.modify, depositAmount: deposit.toFixed() };
}

/**
 * Margin a balance-funded leverage change takes from the book's spendable USDC: `marginAmount` from
 * `/perps/position/modify/estimate` with headroom. Its build sends no `depositAmount`.
 */
export function applyPerpsLeverageChangeMargin(quote: ApiPerpsQuote, marginAmount: string, availableUsdc?: string) {
  if (quote.kind !== 'leverage' || quote.modify?.leverage === undefined || quote.funding !== 'balance') {
    throw new Error('PerpsReviewChanged');
  }
  const trimmed = marginAmount.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(trimmed)) throw new Error('PerpsInvalidAmount');
  const needed = Big(trimmed);
  const margin = needed.gt(0) ? addPerpsLeverageMarginHeadroom(quote, needed, availableUsdc) : needed;
  quote.paymentAmount = margin.toFixed();
  quote.collateral = Big(quote.collateral).plus(margin).toFixed();
}

/** A display preview reads the wallet after quoting, and what it holds limits the headroom as it does at Review. */
export function limitPerpsLeverageChangeDeposit(quote: ApiPerpsQuote, neededAmount: string, availableUsdc: string) {
  const deposit = Big(quote.paymentAmount);
  const limited = limitPerpsLeverageMargin(deposit, Big(neededAmount), availableUsdc);
  quote.paymentAmount = limited.toFixed();
  quote.collateral = Big(quote.collateral).minus(deposit.minus(limited)).toFixed();
  quote.modify = { ...quote.modify!, depositAmount: limited.toFixed() };
}

/**
 * What a leverage decrease needs moves with the price, so its review adds headroom for a move against the position.
 * The surplus stays in the position's margin.
 */
function addPerpsLeverageMarginHeadroom(quote: ApiPerpsQuote, needed: Big, availableUsdc?: string) {
  const reviewed = needed.plus(Big(quote.notional).mul(PERPS_LEVERAGE_MARGIN_HEADROOM)).round(2, Big.roundUp);
  return availableUsdc !== undefined ? limitPerpsLeverageMargin(reviewed, needed, availableUsdc) : reviewed;
}

/** Funds that cover the need but not the headroom limit it, to the micro-USDC that can be signed. */
function limitPerpsLeverageMargin(reviewed: Big, needed: Big, availableUsdc: string) {
  return reviewed.gt(availableUsdc) && needed.lte(availableUsdc)
    ? Big(availableUsdc).round(6, Big.roundDown)
    : reviewed;
}

/** A review's slippage, within `(0, PERPS_REVIEW_PRICE_TOLERANCE]`. Anything else reads as the default. */
export function normalizePerpsSlippage(slippage?: number) {
  if (slippage === undefined || !Number.isFinite(slippage) || slippage <= 0) return PERPS_DEFAULT_SLIPPAGE;
  return Math.min(slippage, Number(PERPS_REVIEW_PRICE_TOLERANCE));
}

function isSameAmount(before?: string, after?: string) {
  return before !== undefined && after !== undefined && Big(before).eq(after);
}

export function isSameReviewedPosition(previous: ApiPerpsQuote, quote: ApiPerpsQuote) {
  return previous.accountId === quote.accountId && previous.assetId === quote.assetId
    && previous.kind === quote.kind && previous.side === quote.side
    && (!isPerpsMarginChange(quote.kind) || previous.entryPrice === quote.entryPrice)
    && previous.previousLeverage === quote.previousLeverage && previous.isCross === quote.isCross
    && (previous.previousSize === quote.previousSize || isSameAmount(previous.previousSize, quote.previousSize));
}

export function didNetworkFeeIncrease(
  before: ApiPerpsQuote['networkFeeLimit'], after: ApiPerpsQuote['networkFeeLimit'],
) {
  return before && after && before.isUsdc === after.isUsdc && BigInt(after.amount) > BigInt(before.amount);
}

/**
 * The worst price a confirmation of `previous` authorizes for the open that renews it, or `undefined` when the user has
 * to review again. Consent carries over only for the same lots, funding route and price protection with no higher fee.
 */
export function getPerpsConfirmedWorstPrice(previous: ApiPerpsQuote, quote: ApiPerpsQuote): string | undefined {
  const confirmed = previous.confirmedWorstPrice ?? previous.worstPrice;
  if (quote.kind !== 'open' || !quote.spendBudget || !quote.worstPrice || !confirmed) return undefined;

  const isBuying = isPerpsQuoteBuying(quote);
  const needsCap = isBuying ? Big(quote.worstPrice).gt(confirmed) : Big(quote.worstPrice).lt(confirmed);
  // The start of a routed order takes no price from the confirmation
  if (needsCap && (quote.route || !quote.referencePrice
    || (isBuying ? Big(quote.referencePrice).gte(confirmed) : Big(quote.referencePrice).lte(confirmed)))) {
    return undefined;
  }

  const didPaymentIncrease = Big(getPerpsPaymentAmount(quote)).gt(getPerpsPaymentAmount(previous));
  const before = previous.swapDeposit;
  const after = quote.swapDeposit;
  // The first renewal can use up the tolerance, so a later one of the same confirmation has none
  const tolerance = previous.confirmedWorstPrice ? 0 : PERPS_RENEWED_CREDIT_TOLERANCE;
  const didSwapWorsen = before && after && (Big(after.amountIn).gt(before.amountIn)
    || Big(after.amountOut).lt(Big(before.amountOut).mul(1 - tolerance)));
  // The start of a routed order holds it to the least its last quote promises
  const least = quote.route?.minimum;
  const didGuaranteeWorsen = previous.route?.minimum && (!least
    || Big(least.depositAmount).lt(previous.route.minimum.depositAmount)
    || Big(least.orderSize ?? 0).lt(previous.route.minimum.orderSize ?? 0));
  const didServiceFeeIncrease = (quote.builderFee ?? HYPERLIQUID_BUILDER_ORDER_FEE)
    > (previous.builderFee ?? HYPERLIQUID_BUILDER_ORDER_FEE);
  if (didPaymentIncrease || didSwapWorsen || didGuaranteeWorsen || didServiceFeeIncrease
    || didNetworkFeeIncrease(previous.networkFeeLimit, quote.networkFeeLimit)
    || !isSameAmount(previous.orderSize, quote.orderSize) || !isSameReviewedPosition(previous, quote)
    || quote.funding !== previous.funding || quote.spendBudget !== previous.spendBudget
    || quote.leverage !== previous.leverage || quote.slippage !== previous.slippage
    || quote.networkFeeLimit?.isUsdc !== previous.networkFeeLimit?.isUsdc
    || quote.switchesToUnified !== previous.switchesToUnified || quote.wireAssetIndex !== previous.wireAssetIndex
    || quote.swapDeposit?.tokenId !== previous.swapDeposit?.tokenId) return undefined;

  return needsCap ? confirmed : quote.worstPrice;
}

/** Whether the quote's order buys: an open or increase of a long, or a reduce or close of a short. */
export function isPerpsQuoteBuying(quote: Pick<ApiPerpsQuote, 'kind' | 'side'>) {
  const reducing = quote.kind === 'reduce' || quote.kind === 'close';
  return reducing ? quote.side === 'short' : quote.side === 'long';
}

/**
 * Reject an order once the market reaches the reviewed worst price. A reduction is priced from the current mid,
 * so its slippage can use only the room left between that mid and the reviewed limit.
 */
export function getPerpsBuildSlippage(quote: ApiPerpsQuote, asset: ApiPerpsListedAsset): number | undefined {
  if (quote.worstPrice === undefined) return undefined;
  const market = Big(asset.context.midPx ?? asset.context.markPx);
  if (market.lte(0)) throw new Error('PerpsMarketUnavailable');
  const room = Big(quote.worstPrice).div(market).minus(1).mul(isPerpsQuoteBuying(quote) ? 1 : -1);
  if (room.lte(0)) throw new Error('PerpsReviewChanged');
  const share = Big(PERPS_BUILD_PRICE_TOLERANCE).div(PERPS_REVIEW_PRICE_TOLERANCE);
  return Math.min(Number(room.mul(share).toPrecision(6)), Number(PERPS_BUILD_PRICE_TOLERANCE));
}

export function getPerpsReviewedLimitPrice(
  price: Big, szDecimals: number, buying: boolean, slippage: number | string = PERPS_REVIEW_PRICE_TOLERANCE,
): string {
  const limit = price.mul(Big(1).plus(Big(slippage).mul(buying ? 1 : -1)));
  if (!limit.gt(0)) throw new Error('PerpsMarketUnavailable');
  // The backend's five significant digits within the asset's price decimals, rounded toward the mid.
  const decimals = Math.min(Math.max(0, 6 - szDecimals), 4 - limit.e);
  return limit.round(decimals, buying ? Big.roundDown : Big.roundUp).toFixed();
}

/**
 * A market order's worst price, `slippage` from the asset's mid. The quote keeps that mid, so its build is checked
 * against the same one. A leverage change places no order.
 */
export function applyPerpsWorstPrice(quote: ApiPerpsQuote, asset: ApiPerpsListedAsset, slippage?: number) {
  if (quote.kind === 'leverage' || quote.kind === 'unchanged') return;
  const reference = asset.context.midPx ?? asset.context.markPx;
  quote.slippage = normalizePerpsSlippage(slippage);
  quote.worstPrice = getPerpsReviewedLimitPrice(
    Big(reference), asset.szDecimals, isPerpsQuoteBuying(quote), quote.slippage,
  );
  quote.referencePrice = reference;
}

/** Check position changes against the current mid as well as the reviewed worst price */
function getPerpsOrderReference(quote: ApiPerpsQuote, asset: ApiPerpsListedAsset) {
  const mid = asset.context.midPx ?? asset.context.markPx;
  return Big(quote.kind === 'open' ? quote.referencePrice ?? mid : mid);
}

/**
 * Bounds the signed or estimated quantity by the reviewed collateral intent, including one lot of rounding. A reduction
 * sells exactly the reviewed size.
 */
export function validatePerpsOrderSize(quote: ApiPerpsQuote, asset: ApiPerpsListedAsset, quantity: string) {
  const size = Big(quantity);
  if (size.lte(0)) throw new Error('PerpsAmountTooSmall');
  if (quote.kind === 'close' || quote.kind === 'leverage') {
    if (!quote.previousSize || !size.eq(quote.previousSize)) throw new Error('PerpsReviewChanged');
    return;
  }
  if (quote.kind === 'reduce') {
    if (!quote.orderSize || !quote.previousSize || !size.eq(quote.orderSize) || size.gte(quote.previousSize)) {
      throw new Error('PerpsReviewChanged');
    }
    return;
  }
  // Balance and swap deposits post the whole payment. A CCTP deposit posts its credit after the bridge fee.
  const postsFullMargin = quote.funding === 'balance' || isPerpsSwapFunding(quote.funding);

  const collateral = quote.spendBudget ? Big(quote.inputAmount)
    : Big(quote.paymentAmount).minus(postsFullMargin ? 0 : PERPS_CCTP_FORWARD_FEE_USDC);

  const reference = getPerpsOrderReference(quote, asset);
  const referenceSize = collateral.mul(quote.leverage).div(reference);
  const slippage = Big(PERPS_REVIEW_PRICE_TOLERANCE);
  const lot = Big(10).pow(-asset.szDecimals);
  const minimum = referenceSize.div(Big(1).plus(slippage)).minus(lot);
  const maximum = referenceSize.div(Big(1).minus(slippage));
  if (collateral.lte(0) || size.lt(minimum) || size.gt(maximum)) throw new Error('PerpsReviewChanged');
}

type PerpsWireOrder = {
  a?: unknown;
  b?: unknown;
  p?: unknown;
  r?: unknown;
  s?: unknown;
  t?: { limit?: { tif?: unknown } };
};

/** A positive decimal string. Anything else, including a number, reads as absent. */
export function readPositiveDecimal(value: unknown): Big | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const decimal = Big(value);
    return decimal.gt(0) ? decimal : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The single IOC limit order of a market build, in the expected direction, with a positive size and price.
 * Signing then requires canonical decimals, the `na` grouping and the service builder fee.
 */
export function readPerpsMarketOrder(
  action: Record<string, unknown> | undefined, buying: boolean, reducing: boolean,
): { order: PerpsWireOrder; size: Big; price: Big } {
  const orders = action?.orders;
  const order = Array.isArray(orders) && orders.length === 1 ? orders[0] as PerpsWireOrder | undefined : undefined;
  const size = readPositiveDecimal(order?.s);
  const price = readPositiveDecimal(order?.p);
  if (
    !order?.t?.limit
    || !size
    || !price
    || order.b !== buying
    || order.r !== reducing
    || order.t.limit.tif !== 'Ioc'
    || Object.keys(order.t).length !== 1
    || Object.keys(order.t.limit).length !== 1
  ) {
    throw new Error('PerpsReviewChanged');
  }
  return { order, size, price };
}

export function validatePerpsReviewedBuild(
  quote: ApiPerpsQuote,
  asset: ApiPerpsListedAsset,
  build: {
    marketReferencePrice?: string;
    action?: Record<string, unknown>;
    deposit?: ApiPerpsCctpDeposit;
    swapDeposit?: Pick<ApiPerpsSwapDeposit, 'source' | 'depositAddress'>;
    spotToPerp?: { action: Record<string, unknown> };
    setAbstraction?: { action: Record<string, unknown> };
    updateLeverage?: { action: Record<string, unknown> };
    updateIsolatedMargin?: { action: Record<string, unknown> };
  },
) {
  if (quote.kind === 'unchanged') throw new Error('PerpsUnchanged');
  if (quote.expiresAt < Date.now()) throw new Error('PerpsQuoteExpired');
  const wireAssetIndex = getPerpsWireAssetIndex(asset);
  if (asset.id !== quote.assetId || quote.wireAssetIndex !== wireAssetIndex) {
    throw new Error('PerpsReviewChanged');
  }
  const isFromBalance = quote.funding === 'balance';
  const isFromSwap = isPerpsSwapFunding(quote.funding);
  if (isFromBalance && (build.deposit || build.spotToPerp)) throw new Error('PerpsReviewChanged');

  if (isFromSwap && (
    build.deposit
    || build.spotToPerp
    || !build.swapDeposit?.depositAddress
    || build.swapDeposit.source !== quote.funding
  )) {
    throw new Error('PerpsReviewChanged');
  }

  if (Boolean(build.setAbstraction) !== Boolean(quote.switchesToUnified)) throw new Error('PerpsReviewChanged');
  if (isPerpsMarginChange(quote.kind)) {
    if (quote.isCross || wireAssetIndex === undefined || build.action || build.updateLeverage || build.setAbstraction
      || (quote.kind === 'marginRemoval' && !isFromBalance) || (!isFromSwap && build.swapDeposit)) {
      throw new Error('PerpsReviewChanged');
    }
    const amount = Big(quote.paymentAmount).minus(quote.bridgeFee);
    if (!isFromBalance && !isFromSwap) {
      if (!build.deposit || !quote.marginTopUp || !Big(quote.bridgeFee).eq(PERPS_CCTP_FORWARD_FEE_USDC)) {
        throw new Error('PerpsReviewChanged');
      }
      assertPerpsCctpDepositIntegrity(build.deposit, quote.marginTopUp.address, quote.paymentAmount);
    } else if (!Big(quote.bridgeFee).eq(0)) {
      throw new Error('PerpsReviewChanged');
    }
    if (!amount.gt(0) || !amount.eq(amount.round(6))
      || (quote.marginTopUp?.amount !== undefined && !amount.eq(quote.marginTopUp.amount))) {
      throw new Error('PerpsReviewChanged');
    }
    assertPerpsIsolatedMarginChange(
      build.updateIsolatedMargin?.action, wireAssetIndex, amount, quote.kind === 'marginRemoval',
    );
    return;
  }
  const leverageAction = build.updateLeverage?.action;
  if (quote.kind === 'open' && !leverageAction) throw new Error('PerpsReviewChanged');
  if (
    leverageAction
    && (leverageAction.asset !== wireAssetIndex
      || leverageAction.leverage !== quote.leverage
      || leverageAction.isCross !== quote.isCross)
  ) {
    throw new Error('PerpsReviewChanged');
  }
  if (quote.kind === 'leverage') {
    if (!leverageAction || build.action || wireAssetIndex === undefined) throw new Error('PerpsReviewChanged');
    if (isFromBalance) {
      const margin = Big(quote.paymentAmount);
      // A cross position margins the new leverage from the balance itself; only an isolated one is topped up.
      if (quote.isCross || margin.eq(0)) {
        if (build.updateIsolatedMargin) throw new Error('PerpsReviewChanged');
        return;
      }
      assertPerpsIsolatedMarginChange(build.updateIsolatedMargin?.action, wireAssetIndex, margin);
      return;
    }
    const depositAmount = String(quote.modify?.depositAmount ?? '0');
    const needsDeposit = Big(depositAmount).gt(0);
    if (!needsDeposit) {
      if (build.deposit || build.updateIsolatedMargin) throw new Error('PerpsReviewChanged');
      return;
    }
    if (!Big(quote.paymentAmount).eq(depositAmount)) throw new Error('PerpsReviewChanged');
    const address = quote.modify?.address;
    if (!build.deposit || !address) throw new Error('PerpsReviewChanged');
    assertPerpsCctpDepositIntegrity(build.deposit, address, depositAmount);
    assertPerpsIsolatedMarginChange(
      build.updateIsolatedMargin?.action, wireAssetIndex, Big(depositAmount).minus(PERPS_CCTP_FORWARD_FEE_USDC),
    );
    return;
  }
  const marginAction = build.updateIsolatedMargin?.action;
  const reducing = quote.kind === 'reduce' || quote.kind === 'close';
  const buying = reducing ? quote.side === 'short' : quote.side === 'long';
  const { order, size, price } = readPerpsMarketOrder(build.action, buying, reducing);
  // A build lower than the quoted service fee is fine; signing checks the form of the fee
  const builderFee = (build.action?.builder as { f?: unknown } | undefined)?.f;
  if (typeof builderFee === 'number' && builderFee > (quote.builderFee ?? HYPERLIQUID_BUILDER_ORDER_FEE)) {
    throw new Error('PerpsReviewChanged');
  }
  if (build.marketReferencePrice === undefined) throw new Error('PerpsReviewChanged');
  const marketReference = getPerpsOrderReference(quote, asset);
  const reference = Big(build.marketReferencePrice);
  if (reference.lte(0) || marketReference.lte(0)) throw new Error('PerpsMarketUnavailable');
  if (reference.div(marketReference).minus(1).abs().gt(PERPS_REVIEW_PRICE_TOLERANCE)) {
    throw new Error('PerpsReviewChanged');
  }
  const limit = Big(getPerpsReviewedLimitPrice(reference, asset.szDecimals, buying));
  if (
    order.a !== wireAssetIndex
    || (marginAction && marginAction.asset !== order.a)
    || (buying ? price.gt(limit) : price.lt(limit))
    || (quote.worstPrice !== undefined && (buying ? price.gt(quote.worstPrice) : price.lt(quote.worstPrice)))
  ) {
    throw new Error('PerpsReviewChanged');
  }
  validatePerpsOrderSize(quote, asset, size.toFixed());
  if (quote.kind === 'open' && (quote.spendBudget ? !size.eq(quote.size) : size.gt(quote.size))) {
    throw new Error('PerpsReviewChanged');
  }

  if (isFromBalance || isFromSwap) return;

  if (quote.kind === 'open' || quote.kind === 'increase') {
    const address = quote.open?.address ?? quote.modify?.address;

    if (!build.deposit || !address) {
      throw new Error('PerpsReviewChanged');
    }

    assertPerpsCctpDepositIntegrity(build.deposit, address, quote.paymentAmount);
  } else if (build.deposit) throw new Error('PerpsReviewChanged');
}

function assertPerpsIsolatedMarginChange(
  marginAction: Record<string, unknown> | undefined,
  assetIndex: number,
  margin: Big,
  isRemoval = false,
) {
  const ntli = margin.mul(isRemoval ? -1_000_000 : 1_000_000).round(0, Big.roundHalfUp);
  if (
    marginAction?.type !== 'updateIsolatedMargin'
    || marginAction.asset !== assetIndex
    || marginAction.isBuy !== true
    || typeof marginAction.ntli !== 'number'
    || !Number.isSafeInteger(marginAction.ntli) || !margin.gt(0) || !marginAction.ntli
    || !ntli.eq(marginAction.ntli)
  ) {
    throw new Error('PerpsReviewChanged');
  }
}
