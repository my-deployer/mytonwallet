import type { ApiFuturesRouteQuote } from './futuresRouteOrders';
import type { ApiChain } from './misc';
import type {
  ApiPerpsBuildClosePositionRequest,
  ApiPerpsBuildModifyPositionRequest,
  ApiPerpsBuildPositionRequest,
  ApiPerpsBuildSwapModifyPositionRequest,
  ApiPerpsBuildSwapPositionRequest,
  ApiPerpsFundingSource,
  ApiPerpsLeverageChange,
  ApiPerpsLimits,
  ApiPerpsMarginTopUpPage,
  ApiPerpsMarketAsset,
  ApiPerpsMarketSection,
  ApiPerpsOnboarding,
  ApiPerpsOpenPositionRequest,
  ApiPerpsPosition,
  ApiPerpsPositionSide,
  ApiPerpsQuoteFunding,
  ApiPerpsSwapDepositSource,
  ApiPerpsTradeActivity,
  ApiPerpsTradingAvailability,
} from './perps';

export type ApiPerpsOperationKind =
  | 'open' | 'increase' | 'reduce' | 'close' | 'leverage' | 'marginTopUp' | 'marginRemoval';

export type ApiPerpsFees = {
  exchange?: string;
  service?: string;
  trading: string;
  bridge?: string;
  /** Hyperliquid's fee on the account's first outbound transfer, when a withdrawal the order makes pays it. */
  firstTransfer?: string;
  total: string;
};

export type ApiPerpsLeverageEstimate = { leverage: number; liquidationPrice?: string };

export type ApiPerpsWorstTrade = Pick<ApiPerpsFill, 'activityId' | 'coin' | 'time' | 'leverage'> & {
  assetId: string;
  side: ApiPerpsFill['positionSide'];
  /** Realized P&L during the past seven days, before fees and funding */
  realizedPnl: string;
};

/** A balance draft needs no wallet funds: its required amounts are `"0"` and no wallet balance is read. */
export type ApiPerpsFundingRequirements = {
  requiredUsdc: string;
  /** The CCTP bridge fee that `requiredUsdc` includes. `"0"` when nothing is bridged. */
  requiredBridgeFeeUsdc: string;
  /** Paymaster cost in USDC when the deposit is gasless. `"0"` when the wallet pays gas in ETH. */
  requiredGasUsdc: string;
  /** Deposit gas in ETH when the wallet pays it. `"0"` when the deposit is gasless or deposits nothing. */
  requiredEth: string;
  /** USD value of `requiredEth`. */
  requiredEthUsd: string;
  /** Arbitrum wallet USDC, or the book's spendable HyperCore USDC for a balance draft. */
  usdcBalance: string;
  /**
   * Maximum opening collateral: wallet USDC after the shared deposit bridge fee and any gasless paymaster reserve, or
   * for a balance draft the book's spendable USDC after trading-fee headroom at the draft's leverage.
   */
  availableCollateral?: string;
  /** Arbitrum wallet ETH; `"0"` for a balance draft. */
  ethBalance: string;
  needsUsdc: boolean;
  /** Missing wallet USDC, including any gas paid in USDC. */
  buyUsdc?: string;
  needsEth: boolean;
};

export type ApiPerpsReceiptDetails = {
  fees?: ApiPerpsFees;
  /** Net USDC delivered after the withdrawal bridge fee. */
  receiveAmount?: string;
  /** USDC deposited by this operation that was not allocated to the position or spent on fees. */
  remainingCollateral?: string;
  /**
   * How far the fill went from the reviewed price, as a signed fraction: negative is worse for the user.
   * Set from `PERPS_SLIPPAGE_SHOWN_FROM`.
   */
  slippage?: string;
  /** The reviewed price `slippage` is measured from. */
  reviewedPrice?: string;
};

/** Normalized account position with collateral and P&L separate from position notional. */
export type ApiPerpsAccountPosition = {
  id: string;
  assetId: string;
  dex: string;
  side: ApiPerpsPositionSide;
  size: string;
  collateral: string;
  equity: string;
  /** Compare live marks at or below this price for a long, at or above for a short. */
  liquidationWarningPrice?: string;
  isNearLiquidation?: boolean;
  returnOnEquity?: string;
  /** Net funding since the position opened: positive was received, negative was paid. */
  funding?: string;
  raw: ApiPerpsPosition;
};

export type ApiPerpsMarketSnapshot = {
  assets: ApiPerpsMarketAsset[];
  marketSections: ApiPerpsMarketSection[];
  limits: ApiPerpsLimits;
  /** Original catalogue fetch time; zero when freshness cannot be established. */
  assetsFetchedAt: number;
  onboarding?: ApiPerpsOnboarding;
};

/**
 * What one withdrawal can send from the HyperCore balance to the wallet. The backend debits a single source, native
 * `withdrawable` or free spot USDC, and keeps its gas reserve and any first transfer fee there.
 */
export type ApiPerpsBalanceWithdrawalPreview = {
  /** The larger source. Money in the other one takes a second withdrawal. */
  balance: string;
  /** Gross USDC sent: `balance` less the gas reserve and `firstTransferFee`. */
  amount: string;
  /** CCTP forwarding fee taken from `amount`. */
  bridgeFee: string;
  /** Hyperliquid's fee on the account's first outbound transfer, debited on top of `amount`. Absent once it is paid. */
  firstTransferFee?: string;
  /** Net USDC delivered: `amount` less `bridgeFee`. */
  receiveAmount: string;
};

export type ApiPerpsDepositPaymentAsset = {
  tokenId: string;
  chain: ApiChain;
  tokenAddress?: string;
  decimals: number;
  symbol: string;
};

/**
 * The review of crediting the Futures Balance. Arbitrum USDC pays through CCTP, another wallet asset through a swap
 * deposit, Relay or NEAR Intents.
 * Amounts are decimal strings.
 */
export type ApiPerpsBalanceDepositQuote = {
  /** Present once the quote can be submitted, together with `expiresAt` */
  id?: string;
  expiresAt?: number;
  /** The receiving Futures account */
  address: string;
  /** The USDC the Futures Balance gets */
  receiveAmount: string;
  /** The wallet asset and the exact amount it pays, `bridgeFee` included */
  source: ApiPerpsDepositPaymentAsset & { amount: string };
  /** The CCTP forwarding fee in USDC, charged only on an Arbitrum USDC payment */
  bridgeFee?: string;
  /** With `isMaximum`, the most the paymaster or the gas budget may charge */
  networkFee?: { amount: string; symbol: string; isMaximum?: true };
  /** The swap's deposit address, and the memo of a NEAR Intents one, present on a firm quote */
  depositAddress?: string;
  depositMemo?: string;
};

/**
 * `pending`: the payment may have been sent, but its result is unknown. Another one waits until it resolves.
 * `mfaRequestHash`: the payment waits for two-factor approval.
 */
export type ApiPerpsBalanceDepositResult = { error: string } | { isPending?: true; mfaRequestHash?: string };

export type ApiPerpsBalanceWithdrawalQuote = ApiPerpsBalanceWithdrawalPreview & {
  id: string;
  accountId: string;
  /** The account's Arbitrum wallet, which receives the USDC. */
  destination: string;
  expiresAt: number;
};

/** The account's positions, totals and Hyperliquid balances. Monetary values are decimal strings in USD. */
export type ApiPerpsAccountSnapshot = {
  abstractionMode?: string;
  canSwitchToUnified?: boolean;
  firstTransferFeeUsdc?: string;
  /** USDC each book (`''` is the native book) can post as margin from the HyperCore balance; missing means none. */
  spendableUsdcByDex?: Record<string, string>;
  /** Absent unless the balance exceeds the minimum a withdrawal is offered for. */
  balanceWithdrawal?: ApiPerpsBalanceWithdrawalPreview;
  /** Free USDC in the withdrawal source when it is below the minimum. */
  belowMinimumWithdrawalBalance?: string;
  /** Account signing support, independent of balances and market availability. */
  tradingAvailability?: ApiPerpsTradingAvailability;
  positions: ApiPerpsAccountPosition[];
  totalEquity: string;
  totalPnl: string;
  totalReturnOnEquity?: string;
  timestamp: number;
  unavailableDexs: string[];
};

/** Account snapshot shared by web, iOS, and Android, together with the market catalogue it was resolved against. */
export type ApiPerpsSnapshot = ApiPerpsMarketSnapshot & ApiPerpsAccountSnapshot;

export type ApiPerpsDraftRequest = {
  /** Opening budget including funding, trading and any gas paid in the payment token. */
  amountIncludesFees?: boolean;
  assetId: string;
  side: ApiPerpsPositionSide;
  amount: string;
  leverage: number;
  editing?: boolean;
  /** Change leverage while preserving the current position size. */
  leverageOnly?: boolean;
  /** Change isolated margin without trading or changing leverage. Defaults to an incremental top-up. */
  marginTopUp?: boolean;
  /** With marginTopUp, amount is the target invested USDC excluding unrealized P&L. */
  marginTarget?: boolean;
  close?: boolean;
  /** A full close withdraws its proceeds unless the user opts out */
  withdrawToWallet?: boolean;
  fraction?: number;
  reset?: boolean;
  /**
   * A margin transfer requires explicit `balance` or `bridge`. Other orders can omit `bridge` for CCTP.
   * For a swap, set only `depositFrom` and let the SDK choose the provider. Margin removals require `balance`.
   */
  funding?: ApiPerpsFundingSource;
  /**
   * Origin token of an open, increase or margin addition funded by a swap deposit. The draft amount is in dollars.
   */
  depositFrom?: ApiPerpsSwapDepositDraft;
  /**
   * How far the order may fill from the reviewed price, as a fraction of it. Defaults to `PERPS_DEFAULT_SLIPPAGE`
   * and is capped at `PERPS_REVIEW_PRICE_TOLERANCE`.
   */
  slippage?: number;
};

/** The origin token a swap deposit sends. `tokenId` is `from` on the estimate and the build. */
type ApiPerpsSwapDepositDraft = {
  /** For increases, price the USDC order alone until Review reserves the exact-output swap. */
  deferQuoteUntilReview?: boolean;
  priceUsd?: number;
  tokenId: string;
  symbol: string;
  decimals: number;
  blockchain: string;
  contract?: string;
  /**
   * With `amountIncludesFees`, the exact amount of the token a budgeted open sends, in place of the one the budget
   * buys. The network fee is then paid beside it, not out of it.
   */
  exactAmount?: string;
};

/**
 * The swap of a routed open or increase, which precedes the deposit: the token the user pays with swaps to the native
 * coin of its chain, and the quote's `swapDeposit` is the deposit of what the swap is quoted to leave for the order
 */
export type ApiPerpsQuoteRoute = {
  /** The token the user pays with, and what the swap takes of it */
  tokenId: string;
  symbol: string;
  decimals: number;
  amountIn: string;
  /** The swap, which `futuresRouteOrderStart` starts together with the order */
  quote: ApiFuturesRouteQuote;
  /**
   * The order at the least the swap may deliver, where the quote itself is the order at the quoted delivery. Present
   * on a review.
   */
  minimum?: {
    /** The native coin the order then spends */
    amountIn: string;
    /** USDC the deposit of that coin credits, which the order is held to: for less it is not sent */
    depositAmount: string;
    orderSize?: string;
    notional: string;
    collateral: string;
  };
};

/**
 * Inputs resolved against the latest account position by the SDK: the gross deposit of an open or increase, and what a
 * reduce takes off the invested collateral.
 */
export type ApiPerpsTradeIntent =
  | { kind: 'open'; assetId: string; side: ApiPerpsPositionSide; depositAmount: string; leverage: number }
  | { kind: 'increase' | 'reduce'; assetId: string; amount: string }
  | { kind: 'leverage'; assetId: string; leverage: number }
  | { kind: 'close'; assetId: string };

export type ApiPerpsQuote = {
  /** Opening budget in stablecoin units or dollars. Gas paid in a different token is separate. */
  spendBudget?: string;
  openPayment?: {
    /** Total in the payment token, plus gas only when charged in a different token. */
    amount: string;
    fee?: { amount: string; symbol: string };
    /** Full USDC budget shown on the form and Review when opening from the Futures Balance */
    balanceBudget?: string;
    /** Review estimates for a new position. The margin is estimatedCollateral. */
    breakdown?: {
      /** Total including gas paid in USDC. Absent until the fees are known. */
      feesUsdc?: string;
      nativeFee?: { amount: string; symbol: string };
      /** Unused Futures Balance budget or unallocated USDC from the deposit */
      remaining?: string;
    };
    /** The transfer alone, even when gas is paid in the same token. */
    transferAmount?: string;
    networkFee?: {
      tokenId: string;
      amount: string;
      symbol: string;
      /** Minimum wallet balance in base units, including any transfer in this token. */
      requiredBalance: string;
      /** A fee below $0.50 can be hidden only when the wallet covers the full reserve */
      canHideIfCovered: boolean;
    };
  };
  /** Maximum source-chain fee in base units of the native token or paymaster USDC. */
  networkFeeLimit?: { amount: string; isUsdc: boolean };
  /** Source network fee paid separately from a swap deposit */
  originNetworkFee?: { amount: string; symbol: string };
  id: string;
  accountId: string;
  assetId: string;
  /** Canonical exchange index pinned from the catalogue used for this review. */
  wireAssetIndex?: number;
  kind: ApiPerpsOperationKind | 'unchanged';
  side: ApiPerpsPositionSide;
  leverage: number;
  previousLeverage?: number;
  isCross: boolean;
  inputAmount: string;
  collateral: string;
  previousCollateral?: string;
  /**
   * Resulting margin. A budgeted open uses the quoted size and price before the ticket rounds to cents. A reduction
   * keeps the share of the invested collateral that its whole lots leave.
   */
  estimatedCollateral?: string;
  /**
   * Deposited USDC left free on Hyperliquid after the order's margin and estimated trading fees. Set only when the
   * margin and the fees are both estimated and the result is not negative, and never on a balance-funded quote.
   */
  estimatedRemainingCollateral?: string;
  withdrawToWallet?: boolean;
  /** Estimated proceeds after the trading fee and any withdrawal fees */
  estimatedReceiveAmount?: string;
  estimatedFees?: ApiPerpsFees;
  /**
   * The service fee Review quoted, as the order's `builder.f`. A build may carry a lower one, never a higher one.
   * Absent means the standard fee.
   */
  builderFee?: number;
  /** Arbitrum gas of the deposit userOp, in ETH. Set when the wallet pays that gas. */
  estimatedNetworkFeeEth?: string;
  /** USD value of `estimatedNetworkFeeEth`; absent while the ETH price is unknown. */
  estimatedNetworkFeeUsd?: string;
  /** Paymaster cost of the deposit, in USDC. Set when the wallet pays gas in USDC. */
  estimatedNetworkFeeUsdc?: string;
  fundingRequirements?: ApiPerpsFundingRequirements;
  previousFunding?: string;
  equity?: string;
  /** Current unrealized P&L, before execution/withdrawal fees; never the position equity. */
  profitLoss?: string;
  returnOnEquity?: string;
  size: string;
  previousSize?: string;
  orderSize?: string;
  notional: string;
  previousNotional?: string;
  markPrice: string;
  /** Limit price at `slippage` from the reviewed reference price. Signing never exceeds it. */
  worstPrice?: string;
  /** Worst price the user already confirmed, set when this quote renews a confirmed one on terms no worse than its own */
  confirmedWorstPrice?: string;
  /** Fraction of the reference price used to calculate `worstPrice` */
  slippage?: number;
  /** Average fill price for the order, or the mid when the book cannot price it */
  referencePrice?: string;
  entryPrice?: string;
  /** Current position's liquidation price, not the reviewed target position's price. */
  liquidationPrice?: string;
  /** Backend estimate of the liquidation price after the reviewed order. */
  estimatedLiquidationPrice?: string;
  /** Gross wallet deposit, or the margin a balance-funded quote takes from the HyperCore balance. */
  paymentAmount: string;
  /** What a balance-funded quote takes from the HyperCore balance: its margin and estimated trading fee. */
  estimatedBalanceCharge?: string;
  /** The book's available balance and account mode reviewed for a standalone margin change. */
  marginTopUp?: {
    /** USDC moved to or from the position, excluding the bridge fee. */
    amount?: string;
    address: string;
    abstractionMode: string;
    maxMarginAmount: string;
    maxRemovableMargin?: string;
    minimumCollateral?: string;
    removalRestricted?: boolean;
    /** A display preview can explain the limit. Executable quotes never carry an error. */
    error?: string;
  };
  /** Released margin cannot be quoted until the reduce/close has settled. */
  receiveStatus?: 'pending' | 'available';
  /**
   * CCTP forwarding fee of the quote's bridge leg: a deposit, or the withdrawal of a reduce or close. `"0"` on a
   * balance-funded quote.
   */
  bridgeFee: string;
  /**
   * `balance` posts margin already on HyperCore. `nearIntents` and `relay` post the USDC a swap deposit credits, a 1Click
   * swap or a Relay deposit address: the SDK picked the source of `swapDeposit` for its token.
   */
  funding?: ApiPerpsQuoteFunding;
  /**
   * Origin token and the amounts of a swap deposit. A reserved swap fixes the input and gives the
   * minimum USDC credit for an open or the exact credit for an increase. Exact-output estimates add
   * `PERPS_SWAP_ORIGIN_TOLERANCE` to the input as an upper bound until build.
   */
  swapDeposit?: {
    tokenId: string;
    symbol: string;
    decimals: number;
    blockchain: string;
    contract?: string;
    amountIn: string;
    amountOut: string;
  };
  /**
   * Set on an open or an increase paid by a token no swap deposit takes. Such a quote is not executed by
   * `perpsExecuteReviewedOrder`: `futuresRouteOrderStart` starts its swap with the order, which is built once the swap
   * delivered.
   */
  route?: ApiPerpsQuoteRoute;
  /** Build body of a swap-funded open. `depositAmount` is the reviewed USDC; the live quote names the origin amount. */
  openFromSwap?: ApiPerpsBuildSwapPositionRequest;
  /**
   * Build body of a swap-funded increase. `depositAmount` is the reviewed USDC added to the position.
   * The live quote names the origin amount, and the position keeps its leverage.
   */
  increaseFromSwap?: ApiPerpsBuildSwapModifyPositionRequest;
  /** The order also switches the whole Hyperliquid account to Unified. A build must agree, and the review shows it. */
  switchesToUnified?: boolean;
  expiresAt: number;
  createdAt: number;
  open?: ApiPerpsBuildPositionRequest;
  /** A balance-funded open, built through `/perps/position/open`. */
  openFromBalance?: ApiPerpsOpenPositionRequest;
  modify?: ApiPerpsBuildModifyPositionRequest;
  close?: ApiPerpsBuildClosePositionRequest;
};

export type ApiPerpsOperation = {
  id: string;
  accountId: string;
  /** `PERPS_BALANCE_ASSET_ID` for a `withdraw`, which involves no market */
  assetId: string;
  kind: ApiPerpsOperationKind | 'withdraw';
  withdrawToWallet?: boolean;
  state: 'running' | 'completed' | 'partial' | 'unknown' | 'failed';
  stage: 'preparing' | 'deposit' | 'trade' | 'withdrawal' | 'finished';
  createdAt: number;
  /** USDC set aside for a balance order while the SDK checks its outcome. */
  reservedBalance?: string;
  /** A deposit already sent or a balance order with a known reserve allows opening another market. */
  canOpenOtherMarkets?: boolean;
  /** This order of unknown outcome allows closing another market with the proceeds kept in the Futures Balance */
  canCloseOtherMarkets?: boolean;
  /** The `ApiFuturesRouteOrderOperation` this order belongs to, which clients show in place of the order */
  routeOperationId?: string;
  depositTxHash?: string;
  /** Chain of `depositTxHash`. A CCTP burn is Arbitrum; a swap deposit is the origin chain. */
  depositChain?: ApiChain;
  /** The swap deposit of the build. The receipt shows it before the history activity arrives. */
  swapDeposit?: {
    source: ApiPerpsSwapDepositSource;
    correlationId: string;
    depositAddress: string;
    depositMemo?: string;
  };
  /** Explicit user acknowledgement releases the trading lock without resolving or replaying this operation. */
  acknowledgedAt?: number;
  orderId?: number;
  /** Size of the order sent to Hyperliquid. A trade found by reconciliation is a partial fill when it is smaller. */
  submittedOrderSize?: string;
  /** Venue response retained for rejection diagnostics and read-only reconciliation. */
  orderStatus?: string;
  filledSize?: string;
  positionSize?: string;
  averagePrice?: string;
  withdrawalAmount?: string;
  /** Exact gross released by a reduction; retained for withdrawal-only recovery. */
  withdrawalRequestedAmount?: string;
  /** The figures the user reviewed for a `withdraw`. */
  balanceWithdrawal?: ApiPerpsBalanceWithdrawalQuote;
  /** Matches a balance order or margin change to its cross-device journal entry. */
  activityId?: string;
  /** Journal activity of a `withdraw`, which `perpsCheckBalanceWithdrawalBridge` reads the bridge status of. */
  bridgeActivityId?: string;
  error?: string;
};

export type ApiPerpsFill = {
  /** Backend grouped-trade id from `/perps/activities` (`trade.id`). */
  activityId: string;
  assetId?: string;
  leverage?: number;
  collateralBefore?: string;
  collateralAfter?: string;
  deposit?: ApiPerpsTradeActivity['deposit'];
  withdrawal?: ApiPerpsTradeActivity['withdrawal'];
  bridgeFee?: string;
  receiptFees?: ApiPerpsFees;
  coin: string;
  oid?: number;
  /** Hyperliquid transaction of the trade, which the explorer opens. A TWAP trade has none. */
  txHash?: string;
  time: number;
  px?: string;
  size?: string;
  closedPnl?: string;
  fee?: string;
  feeToken: string;
  eventKind: 'opened' | 'increased' | 'reduced' | 'closed' | 'liquidated';
  /** A `reduced` trade that a liquidation forced. The rest of the position stays open, unlike after `liquidated`. */
  isPartialLiquidation?: boolean;
  positionSide: 'long' | 'short';
  netPnl?: string;
  /** Executed quantity × fill price; this is trade notional, not collateral. */
  notional?: string;
  sizeBefore?: string;
  sizeAfter?: string;
  /** Before/after sizes valued at this execution's price, not historical margin. */
  notionalBefore?: string;
  notionalAfter?: string;
  entryPrice?: string;
  positionOpenedAt?: number;
  /** A journal row that failed and has no Hyperliquid fill. A venue fill leaves this unset. */
  status?: 'failed';
};

export type ApiPerpsReplayCandle = {
  /** Candle start in epoch milliseconds */
  time: number;
  open: string;
  high: string;
  low: string;
  close: string;
};

export type ApiPerpsFillReplay = {
  fill: ApiPerpsFill;
  intervalMs: number;
  /** Only candles that ended before the execution */
  before: ApiPerpsReplayCandle[];
  /** The execution candle once closed, then the following completed candles */
  reveal: ApiPerpsReplayCandle[];
};

export type ApiPerpsActivityHistory = ApiPerpsMarginTopUpPage & {
  leverageChanges?: ApiPerpsLeverageChange[];
  fills: ApiPerpsFill[];
  nextCursor?: string;
  /** Includes trades without a catalogue match and standalone margin additions. */
  hasActivity: boolean;
};
