import type { LangCode } from '../../global/types';
import type { ApiEvmSwapTransactionRequest, ApiPriceHistoryPeriod } from './backend';
import type { ApiFuturesRouteOpenClaim } from './futuresRouteOrders';
import type { ApiMarketSection } from './market';
import type { ApiPerpsFees } from './perpsTrading';

export const API_PERPS_CHAINS = ['hyperliquid'] as const;

export type ApiPerpsChain = typeof API_PERPS_CHAINS[number];

/** Venue that lists and clears the perp (today equals `chain` for Hyperliquid). */
export const API_PERPS_PROVIDERS = ['hyperliquid'] as const;

export type ApiPerpsProvider = typeof API_PERPS_PROVIDERS[number];

/** Catalogue row id from `GET /perps/assets` (`hyperliquid:hl:BTC`, …). Used in all perps HTTP `asset` fields. */
export type ApiPerpsAssetId = string;

export type ApiPerpsOpenOrder = {
  oid: string;
  coin: string;
  side: 'A' | 'B';
  limitPx: string;
  sz: string;
  orderType: string;
  isTrigger: boolean;
  triggerPx: string;
  reduceOnly: boolean;
};

export type ApiPerpsPositionSide = 'long' | 'short';

/**
 * Where an open, increase or leverage change takes its margin from.
 * `bridge` (the default) bridges a CCTP deposit from Arbitrum. `balance` uses the book's `spendableUsdcByDex`.
 * `nearIntents` swaps an origin asset into Hyperliquid perps USDC through 1Click, `relay` through a Relay deposit
 * address. Both are swap deposits, which the SDK runs as one flow; it picks the source of a token from
 * `GET /perps/depositAssets` (`resolvePerpsSwapSource`).
 */
export type ApiPerpsFundingSource = 'bridge' | 'balance' | ApiPerpsSwapDepositSource;

/** The exchanges that swap a wallet token into the perps balance: the wallet pays an address, they credit USDC */
export type ApiPerpsSwapDepositSource = 'nearIntents' | 'relay';

/**
 * How a wallet token pays for an order: through a swap deposit, or, for a token none takes, through a swap to the
 * native coin of its chain, which a swap deposit then takes (`route`, a Futures route order)
 */
export type ApiPerpsDepositSource = ApiPerpsSwapDepositSource | 'route';

/** What a quote reports. A CCTP deposit is the default, so `bridge` is absent rather than a value. */
export type ApiPerpsQuoteFunding = Exclude<ApiPerpsFundingSource, 'bridge'>;

/**
 * A token that pays for an order: an origin token from `GET /perps/depositAssets`, which a Relay or Near Intents swap
 * credits to the perps balance, or a token of the swap catalogue that a Futures route order takes. `tokenId` is the
 * quote's `from` (`NewBackendId`), not a wallet slug.
 */
export type ApiPerpsDepositAsset = {
  tokenId: string;
  symbol: string;
  name: string;
  decimals: number;
  blockchain: string;
  contract?: string;
  image: string;
  priceUsd: number;
  /** Conversion for an opening budget. Dollar stablecoins use one token per unit. */
  openPriceUsd?: number;
  /**
   * The ways this token pays, the preferred first: Relay before Near Intents. A token no swap deposit takes has
   * `route` alone, and pays only for an open or an increase.
   */
  sources: ApiPerpsDepositSource[];
};

/** The figures of a swap deposit's quote, whichever source quoted it */
type ApiPerpsSwapDepositAmounts = {
  source: ApiPerpsSwapDepositSource;
  amountIn: string;
  amountOut: string;
  originAsset: string;
  destinationAsset: string;
};

export type ApiPerpsSwapDeposit = ApiPerpsSwapDepositAmounts & {
  /** The live quote Review reserved, which the build took */
  swapQuoteId?: string;
  /** Minimum USDC credit for an exact-input order. */
  minAmountOut?: string;
  /**
   * The source's id of the order: the 1Click correlation id, or Relay's request id, whose explorer page is
   * `RELAY_EXPLORER_URL` plus it
   */
  correlationId: string;
  depositAddress: string;
  /** 1Click only */
  depositMemo?: string;
  /** 1Click only */
  deadline?: string;
  /** 1Click only */
  timeWhenInactive?: string;
  /** The swap the backend keeps for the deposit, in the swap history of the TON wallet the build named. */
  swapId?: string;
};

/** A swap quote of a Futures Balance deposit. A dry quote has no deposit address. */
export type ApiPerpsBalanceDepositSwapQuote = Omit<
  ApiPerpsSwapDeposit, 'originAsset' | 'depositAddress' | 'swapQuoteId' | 'minAmountOut' | 'timeWhenInactive' | 'swapId'
> & { depositAddress?: string };

export type ApiPerpsExchangeSignature = {
  r: string;
  s: string;
  v: number;
};

export type ApiPerpsSignedExchangeAction = {
  action: Record<string, unknown>;
  nonce: number;
  signature: ApiPerpsExchangeSignature;
};

export type ApiPerpsExchangeTypedData = {
  domain: Record<string, unknown>;
  types: Record<string, Array<{ name: string; type: string }>>;
  primaryType: string;
  message: Record<string, unknown>;
};

export type ApiPerpsExchangeActionPayload = {
  hash: string;
  nonce: number;
  action: Record<string, unknown>;
  typedData: ApiPerpsExchangeTypedData;
};

export type ApiPerpsExchangeBuild = {
  /** Reference price used to construct this market IOC order. */
  marketReferencePrice?: string;
  hash: string;
  nonce: number;
  action: Record<string, unknown>;
  typedData: ApiPerpsExchangeTypedData;
};

export type ApiPerpsPermitData = {
  domain: Record<string, unknown>;
  types: Record<string, unknown>;
  values: Record<string, unknown>;
};

export type ApiPerpsCctpBurnCall = {
  amount: string;
  destinationDomain: number;
  mintRecipient: string;
  destinationCaller: string;
  maxFee: string;
  minFinalityThreshold: number;
  hookData: string;
};

export type ApiPerpsCctpDeposit = {
  amountUsdc: string;
  feeUsdc: string;
  creditedAmountUsdc: string;
  burnCall: ApiPerpsCctpBurnCall;
  permitData: ApiPerpsPermitData;
  requiresPermitSignature: true;
  swap: ApiEvmSwapTransactionRequest;
};

export type ApiPerpsWithdrawPermit = {
  permitData: ApiPerpsPermitData;
  requiresPermitSignature: true;
  action: Record<string, unknown>;
  nonce: number;
  amountUsdc: string;
  forwardFeeUsdc?: string;
  destination: string;
};

export type ApiPerpsPosition = {
  coin: string;
  /** Venue-signed cumulative funding amounts, passed through unchanged; not normalized to positive income. */
  cumFunding?: { allTime: string; sinceChange: string; sinceOpen: string };
  entryPx: string | null;
  leverage: { type: string; value: number };
  liquidationPx: string | null;
  marginUsed: string;
  maxLeverage?: number;
  maxTradeSzs: [string, string];
  positionValue: string;
  returnOnEquity: string;
  szi: string;
  unrealizedPnl: string;
};

export type ApiPerpsSpotBalance = {
  coin: string;
  total?: string;
  hold?: string;
};

export type ApiPerpsSpotClearinghouseState = {
  balances?: ApiPerpsSpotBalance[];
};

export type ApiPerpsClearinghouseState = {
  address?: string;
  abstractionMode?: string;
  canSwitchToUnified?: boolean;
  /** HyperCore spot USDC total (not in perps `marginSummary.accountValue`). */
  spotUsdcTotal?: string;
  spotUsdcAvailable?: string;
  /**
   * USDC an order in each book (`''` is the native book) can post as margin without a wallet deposit: free spot USDC
   * on unified and portfolio-margin accounts, the book's own `withdrawable` on standard accounts, `"0"` otherwise.
   */
  spendableUsdcByDex?: Record<string, string>;
  /** What Hyperliquid will charge on the account's first outbound transfer. `"0"` once paid. */
  firstTransferFeeUsdc?: string;
  spotClearinghouse?: ApiPerpsSpotClearinghouseState;
  assetPositions: Array<{ position: ApiPerpsPosition; type: string }>;
  crossMaintenanceMarginUsed: string;
  crossMarginSummary: {
    accountValue: string;
    totalMarginUsed: string;
    totalNtlPos: string;
    totalRawUsd: string;
  };
  marginSummary: {
    accountValue: string;
    totalMarginUsed: string;
    totalNtlPos: string;
    totalRawUsd: string;
  };
  time: number;
  withdrawable: string;
};

export type ApiPerpsGetPositionsRequest = {
  addressByChain: Partial<Record<ApiPerpsChain, string>>;
};

export type ApiPerpsGetPositionsResult = {
  positionsByChain: Partial<Record<ApiPerpsChain, ApiPerpsClearinghouseState>>;
};

export type ApiPerpsTradeActivity = ApiPerpsAssetActivity;

export type ApiPerpsMarginTopUpActivity = {
  kind: 'marginTopUp' | 'marginRemoval';
  activityId: string;
  positionId: string;
  assetId: ApiPerpsAssetId;
  side: ApiPerpsPositionSide;
  marginAmount: string;
  leverage: number;
  collateralBefore?: string;
  collateralAfter?: string;
  status: 'pending' | 'completed' | 'failed';
  timestamp: number;
};

export type ApiPerpsMarginTopUpPage = {
  marginTopUps?: ApiPerpsMarginTopUpActivity[];
  nextMarginTopUpCursor?: string;
};

export type ApiPerpsActivityPageRequest = {
  /** Journal entries page independently of exchange trades and their time range. */
  marginTopUpLimit?: number;
  includeMarginRemovals?: boolean;
  marginTopUpCursor?: string;
  startTime?: number;
  endTime?: number;
  cursor?: string;
  limit?: number;
};

export type ApiPerpsLeverageChange = {
  kind: 'leverage';
  activityId: string;
  positionId: string;
  assetId: string;
  side: 'long' | 'short';
  fromLeverage?: number;
  toLeverage: number;
  status: 'pending' | 'completed' | 'failed';
  timestamp: number;
};

export type ApiPerpsActivitiesSnapshot = ApiPerpsMarginTopUpPage & {
  leverageChanges?: ApiPerpsLeverageChange[];
  address: string;
  activities: ApiPerpsTradeActivity[];
  nextCursor?: string;
  /**
   * Origin hashes of swap deposits from the backend journal, including a deposit whose fill is not in `activities`
   * yet. A read of Hyperliquid `/info` leaves this unset.
   */
  swapDepositTxHashes?: string[];
};

export type ApiPerpsGetActivitiesRequest = ApiPerpsActivityPageRequest & {
  /** Scope a journal-only continuation to a single market. */
  marginTopUpAsset?: ApiPerpsAssetId;
  addressByChain: Partial<Record<ApiPerpsChain, string>>;
};

export type ApiPerpsGetActivitiesResult = {
  activitiesByChain: Partial<Record<ApiPerpsChain, ApiPerpsActivitiesSnapshot>>;
};

export type ApiPerpsAssetContext = {
  percentChange24h?: number;
  fundingPercent?: string;
  fundingIntervalHours?: number;
  funding?: string;
  openInterest?: string;
  openInterestUsd?: string;
  prevDayPx?: string;
  dayNtlVlm?: string;
  premium?: string;
  oraclePx?: string;
  /** Empty while the SDK has no price. Native market snapshots require a string. */
  markPx: string;
  midPx?: string | null;
  impactPxs?: [string, string] | null;
  dayBaseVlm?: string;
};

export type ApiPerpsListedAsset = {
  id: ApiPerpsAssetId;
  index: number;
  /** Canonical exchange action index resolved by the backend for this market. */
  wireAssetIndex?: number;
  /** Hyperliquid wire `coin` (display only — position/build routes use `id`). */
  name: string;
  chain: ApiPerpsChain;
  provider: ApiPerpsProvider;
  /** HIP-3 book id; empty string is the default Hyperliquid perps book. */
  dex: string;
  /** Display ticker (`xyz:TSLA` → `TSLA`). */
  symbol: string;
  /** Verified Hyperliquid icon URL, or null when the coin has no SVG. */
  image: string | null;
  /** Market accent derived from the asset icon, independent of price direction. */
  tintColor?: string;
  szDecimals: number;
  maxLeverage: number;
  marginTableId?: number;
  onlyIsolated?: boolean;
  isDelisted?: boolean;
  marginMode?: string;
  context: ApiPerpsAssetContext;
};

/** Enabled perps markets for one chain (sorted by dex, then universe index). */
export type ApiPerpsAssetsSnapshot = ApiPerpsListedAsset[];

export type ApiPerpsTradingAvailability = {
  isAvailable: boolean;
  reason?: 'PerpsTradingUnavailable' | 'PerpsUnsupportedAccount';
};

export type ApiPerpsMarketAsset = ApiPerpsListedAsset & {
  /** SDK trading support. Absent cached values do not establish availability. */
  tradingAvailability?: ApiPerpsTradingAvailability;
  displayName?: string;
  description?: string;
  /** The English text that `description` translates, which only a market's details carry */
  originalDescription?: string;
  label?: string;
  keywords?: string[];
  /** Closed UTC days in the backend catalogue. Only Movers carry history. */
  dailyCloses?: number[];
  /** A mover's display series, including the current mark when available. */
  sparkline?: number[];
};

export type ApiPerpsMarketSection = ApiMarketSection<ApiPerpsMarketAsset>;

/** The live data of a market that clients show, which replaces the same fields of its `context` */
export type ApiPerpsLiveContext = Pick<ApiPerpsAssetContext,
  'markPx' | 'midPx' | 'percentChange24h' | 'openInterestUsd' | 'fundingPercent' | 'fundingIntervalHours' | 'dayNtlVlm'
> & {
  /** The stream has no mark for this market. Do not trigger a new warning on the fallback price. */
  isFallbackMark?: boolean;
  /** Updated only for Movers. */
  sparkline?: number[];
};

/** Venue floors from `GET /perps/assets`. */
export type ApiPerpsLimits = {
  /** Gross CCTP deposit to open. The credit after the 0.2 fee meets `minPositionMarginUsdc`. */
  minOpenDepositUsdc: string;
  /**
   * An increase must be strictly greater than this (the CCTP fee).
   * The order it buys must still be worth `minPositionMarginUsdc`, the same floor as an open.
   */
  minIncreaseDepositUsdc: string;
  /**
   * Margin an open position must still hold after a change. A partial reduce may not
   * leave less. Closing the position is the close flow.
   */
  minPositionMarginUsdc: string;
};

export type ApiPerpsOnboardingStory = {
  id: string;
  url: string;
  /** First frame of `url`, shown until the video has a frame of its own. */
  preview: string;
  /** Seconds. */
  duration: number;
  bytes: number;
};

export type ApiPerpsOnboarding = {
  stories: ApiPerpsOnboardingStory[];
};

export type ApiPerpsGetAssetsResult = {
  assetsByChain: Partial<Record<ApiPerpsChain, ApiPerpsAssetsSnapshot>>;
  /** An empty list means no market sections are shown. */
  sections: ApiPerpsMarketSection[];
  limitsByChain: Record<ApiPerpsChain, ApiPerpsLimits>;
  /** Absent from backends and cached catalogues that predate the onboarding stories. */
  onboarding?: ApiPerpsOnboarding;
};

/** Open perp on one catalogue asset. Omitted from `POST /perps/asset` when the leg is flat. */
export type ApiPerpsOpenPosition = {
  side: ApiPerpsPositionSide;
  size: string;
  leverage?: number;
  isCross: boolean;
  entryPrice?: string;
  markPrice?: string;
  liquidationPrice?: string;
  positionValue?: string;
  unrealizedPnl?: string;
  marginUsed?: string;
  returnOnEquity?: string;
};

export type ApiPerpsAssetActivityKind = 'open' | 'increase' | 'reduce' | 'close' | 'liquidation';

export type ApiPerpsAssetWithdrawalStatus = 'pending' | 'completed' | 'unavailable';

/**
 * Journal context from a matching build/execute, overlaid onto `/perps/activities` when `orderId` matches.
 * Known fields only — same controlled set as backend `PerpsActivityContext`.
 */
export type ApiPerpsActivityContext = {
  side?: ApiPerpsPositionSide;
  notional?: string;
  fundingSource?: ApiPerpsFundingSource;
  depositAmount?: string;
  creditedAmount?: string;
  depositTxHash?: string;
  /** 1Click swap id or Relay request id. The swap of the deposit shows the same value as its Swap ID. */
  correlationId?: string;
  /** Deposit address of a swap deposit. The Near Intents explorer link is built from it. */
  depositAddress?: string;
  /** A deposit memo has no documented explorer link. */
  depositMemo?: string;
  /** The swap the backend keeps for a swap deposit, when it keeps one */
  swapId?: string;
  requestedSize?: string;
  marginAmount?: string;
  leverage?: number;
  isCross?: boolean;
  fees?: {
    trading?: string;
    builder?: string;
    bridge?: string;
  };
  filledSize?: string;
  avgPrice?: string;
  /** Chain of `depositTxHash`: `arbitrum` for a CCTP burn, the origin chain for a swap deposit */
  depositChain?: string;
  /**
   * Position margin before the change, as the Hyperliquid terminal shows it.
   * Isolated `marginUsed` already includes unrealized P&L; a cross position adds it.
   */
  collateralBefore?: string;
  /** Position margin after the change, on the same basis. A close is `0`. */
  collateralAfter?: string;
  /** Exchange order id from the execute response. */
  oid?: number;
  /** Execute `status` (`filled`, `resting`, `ok`, or `error: ...`), stored so a poll does not read Hyperliquid. */
  orderStatus?: string;
  /** Set once Hyperliquid accepts the action. A pending row with this flag is not failed by the timeout. */
  isSuccess?: boolean;
  leverageBefore?: number;
  leverageAfter?: number;
  fromLeverage?: number;
  toLeverage?: number;
  sizeBefore?: string;
  sizeAfter?: string;
  releasedMargin?: string;
  withdrawAmount?: string;
  withdrawTxHash?: string;
  withdrawStatus?: ApiPerpsAssetWithdrawalStatus;
  error?: string;
};

/** One journal row from `POST /perps/enrichActivities`. `context` is the stored record. */
export type ApiPerpsActivityJournalContext = {
  /** Journal id of the row. An activity is matched by `orderId`. */
  id: string;
  journalActivityId: string;
  positionId: string;
  orderId?: number;
  context: ApiPerpsActivityContext;
};

export type ApiPerpsEnrichActivitiesResult = ApiPerpsMarginTopUpPage & {
  contexts: ApiPerpsActivityJournalContext[];
};

export type ApiPerpsAssetActivity = {
  id: string;
  orderId?: number;
  fillIds?: number[];
  /** Hyperliquid transaction of the trade. A TWAP trade has none. */
  txHash?: string;
  assetId?: ApiPerpsAssetId;
  /** Hyperliquid wire `coin` from the backend (catalogue `name`). */
  coin?: string;
  dex: string;
  kind: ApiPerpsAssetActivityKind;
  /**
   * Set on a `reduce` that a liquidation forced, so the rest of the position stays open.
   * The liquidation that ends the position has the kind `liquidation` instead.
   */
  isLiquidation?: boolean;
  side: ApiPerpsPositionSide;
  timestamp: number;
  leverage?: number;
  isCross?: boolean;
  collateralBefore?: string;
  collateralAfter?: string;
  /** Absolute position size before an increase or reduce. */
  positionSizeBefore?: string;
  /** Absolute position size after an increase or reduce. */
  positionSizeAfter?: string;
  /**
   * USDC added to the position on an increase, or withdrawn on a reduce.
   * Absent when no bridge ledger row sits on the matching side of the fill.
   */
  transferredAmount?: string;
  deposit?: {
    grossAmount: string;
    bridgeFee: string;
    creditedAmount: string;
    /** Chain `txHash` was broadcast on. `arbitrum` for a CCTP burn, the origin chain for a swap deposit. */
    chain?: string;
    txHash?: string;
    /** 1Click swap id or Relay request id. The swap of the deposit shows the same value as its Swap ID. */
    correlationId?: string;
    /** Deposit address of a swap deposit, which the Near Intents explorer link is built from. Absent for CCTP. */
    depositAddress?: string;
    /** A deposit memo has no documented explorer link, as for a Near Intents swap. */
    depositMemo?: string;
    /** The swap that paid the deposit, absent on a CCTP burn. A Relay explorer page is found by `correlationId`. */
    source?: ApiPerpsSwapDepositSource;
  };
  withdrawal?: {
    amount: string;
    bridgeFee: string;
    receivedAmount: string;
    txHash?: string;
    status: ApiPerpsAssetWithdrawalStatus;
  };
  entryPrice?: string;
  exitPrice?: string;
  size?: string;
  notional?: string;
  realizedPnl?: string;
  fees?: {
    trading?: string;
    builder?: string;
    bridge?: string;
  };
  positionOpenedAt?: number;
  /** Journal row matched by `orderId`, when we built/executed this trade. */
  journalActivityId?: string;
  positionId?: string;
  /** Full journal context (leverage, deposit/withdraw, before/after snapshots). */
  context?: ApiPerpsActivityContext;
  /** A journal row that failed and has no Hyperliquid fill. A venue fill leaves this unset. */
  status?: 'failed';
};

export type ApiPerpsGetAssetRequest = ApiPerpsActivityPageRequest & {
  address: string;
  /** Catalogue row id from `GET /perps/assets`. */
  asset: ApiPerpsAssetId;
  chain: ApiPerpsChain;
  /** Language of `asset.description`; English when omitted or when no translation exists. */
  langCode?: LangCode;
};

/** One catalogue asset, the caller's open leg on it, and that asset's activity. */
export type ApiPerpsAssetDetail = ApiPerpsMarginTopUpPage & {
  address: string;
  asset: ApiPerpsMarketAsset;
  position?: ApiPerpsOpenPosition;
  activities: ApiPerpsAssetActivity[];
  nextCursor?: string;
};

export type ApiPerpsGetAssetChartRequest = {
  asset: ApiPerpsAssetId;
  chain: ApiPerpsChain;
  period: ApiPriceHistoryPeriod;
};

/**
 * Quote for the order ticket, before `/perps/position/build` or `/perps/position/modify/build`.
 * An open or increase sends `depositAmount`: the credit after the 0.2 fee is the margin, or the whole amount with
 * `fundingSource: 'balance'`, and the order notional is that margin times leverage. A reduce sends the `size` to sell
 * and, as `depositAmount`, the margin that size frees, which is withdrawn to Arbitrum.
 */
export type ApiPerpsEstimatePositionRequest = {
  /** Review of a fixed-credit increase funded by a swap deposit only: reserve the live quote for the build */
  reserveSwapQuote?: boolean;
  /**
   * An increase paid by a swap deposit of exactly this much of `from`, in place of `depositAmount`: the estimate is of
   * the least USDC that deposit credits (`swapDeposit.minAmountOut`), and reserves no quote
   */
  originAmount?: string;
  /** Quote the exact open size without partial-reduction minimums. */
  close?: boolean;
  withdrawToWallet?: boolean;
  /** Expected average fill price, or the reference price for a leverage-only edit. */
  price: string;
  position?: Pick<ApiPerpsPosition, 'coin' | 'szi' | 'marginUsed' | 'positionValue' | 'maxLeverage'> & {
    leverage: { type: 'isolated'; value: number };
  };
  firstTransferFeeUsdc?: string;
  marginAmount?: string | number;
  chain: ApiPerpsChain;
  address: string;
  /** Catalogue row id from `GET /perps/assets`. */
  asset: ApiPerpsAssetId;
  /** Number of contracts the partial reduction takes from the order book. */
  size?: string;
  /** Required for a new position. An open position uses its own side when omitted. */
  side?: ApiPerpsPositionSide;
  /**
   * Gross USDC about to be bridged, which must exceed the CCTP fee, the margin taken from the balance, the USDC a
   * swap deposit must deliver, or the margin a reduce releases
   */
  depositAmount?: number | string;
  /** Portion of the deposit credit available to size a budgeted open. */
  orderMargin?: string;
  reduceOnly?: boolean;
  leverage?: number;
  /**
   * `balance`: an open or increase posts the whole `depositAmount` from the balance.
   * `nearIntents` or `relay`: an open or an increase asks the swap for exactly `depositAmount` of perps USDC and pays
   * the quote's `amountIn` of `from`. Neither is used with a reduce or close.
   */
  fundingSource?: ApiPerpsFundingSource;
  /** Origin token id (`NewBackendId`) when `fundingSource` is a swap deposit */
  from?: string;
  /** Refund address on the origin chain. */
  fromAddress?: string;
  /** Swap slippage in percent. The backend defaults to 1. */
  swapSlippage?: number;
  /** The account's TON wallet. Its fee discount NFTs lower the quoted service fee, as they lower the order's. */
  feeDiscountAddress?: string;
};

/**
 * Quote for `POST /perps/position/modify/estimate`, before a leverage change is signed.
 * `depositAmount` is the gross USDC to bridge. The credit after the 0.2 fee is added
 * to the isolated position as margin. `"0"` when the new leverage needs no extra margin.
 */
export type ApiPerpsEstimateModifyPositionRequest = {
  buildState?: PerpsBuildState;
  chain: ApiPerpsChain;
  address: string;
  /** Catalogue row id from `GET /perps/assets`. */
  asset: ApiPerpsAssetId;
  leverage: number;
  /** `balance`: the extra margin comes from the book's spendable balance and `marginAmount` reports it. */
  fundingSource?: ApiPerpsFundingSource;
};

export type ApiPerpsEstimateModifyPositionResult = {
  /** Estimated USDC execution/bridge fees; excludes unquoted Arbitrum ETH gas. */
  estimatedFees?: ApiPerpsFees;
  /**
   * Gross CCTP deposit. The credit after the fee is the margin added to the position.
   * `"0"` when increasing leverage needs no top-up, and always with `fundingSource: 'balance'`.
   */
  depositAmount: string;
  /** Only with `fundingSource: 'balance'`: the margin the new leverage takes from the balance, `"0"` when none. */
  marginAmount?: string;
};

/** Hyperliquid order-ticket figures for the position this order would produce. */
export type ApiPerpsEstimatePositionResult = {
  /** Estimated USDC execution/bridge fees; absent if rates are unavailable. Excludes Arbitrum ETH gas. */
  estimatedFees?: ApiPerpsFees;
  /**
   * The service fee `estimatedFees.service` is quoted at, as the order's `builder.f` in tenths of a basis point.
   * Absent from a backend without fee discounts, which quotes the standard fee.
   */
  builderFee?: number;
  /** Notional of this order at the reference price. `0` when only leverage changes. */
  orderValue: string;
  /**
   * Initial margin this order posts (`orderValue / leverage`).
   * `0` for a reduce. For a leverage-only change, the position's new initial margin.
   */
  marginRequired: string;
  /** Rounded order size, or the open size when only leverage changes. */
  size: string;
  /** Resulting position. Omitted when the order flattens it or the price cannot be resolved. */
  liquidationPrice?: string;
  /** Present when `fundingSource` is a swap deposit. The dry quote has no deposit address. */
  swapDeposit?: ApiPerpsSwapDepositAmounts & {
    swapQuoteId?: string;
    /** The least USDC the deposit credits, for an estimate of an exact `originAmount` */
    minAmountOut?: string;
  };
};

export type ApiPerpsMarginTopUpRequest = {
  fundingSource?: ApiPerpsFundingSource;
  from?: string;
  fromAddress?: string;
  reserveSwapQuote?: boolean;
  swapQuoteId?: string;
  chain: ApiPerpsChain;
  address: string;
  asset: ApiPerpsAssetId;
  marginAmount: string;
  buildState: {
    abstractionMode: string;
    spendableUsdc: string;
    position: NonNullable<PerpsBuildState['position']> & Pick<ApiPerpsPosition, 'liquidationPx' | 'maxLeverage'>;
  };
};

export type ApiPerpsMarginTopUpEstimate = Pick<ApiPerpsEstimatePositionResult, 'swapDeposit'> & {
  marginAmount: string;
  maxMarginAmount: string;
  maxRemovableMargin?: string;
  removalRestricted?: boolean;
  collateralBefore: string;
  collateralAfter: string;
  liquidationPriceBefore?: string;
  liquidationPrice?: string;
  estimatedFees?: ApiPerpsFees;
};

export type ApiPerpsMarginTopUpBuild = Pick<ApiPerpsBuildModifyPositionResult,
  'address' | 'positionId' | 'activityId' | 'deposit' | 'spotToPerp' | 'swapDeposit'
> & {
  updateIsolatedMargin: ApiPerpsExchangeActionPayload;
};

type PerpsBuildState = {
  intentId?: string;
  abstractionMode: string;
  canSwitchToUnified?: boolean;
  spendableUsdc?: string;
  position?: Pick<
    ApiPerpsPosition, 'coin' | 'szi' | 'leverage' | 'marginUsed' | 'positionValue' | 'entryPx' | 'unrealizedPnl'
  >;
};

export type ApiPerpsBuildPositionRequest = {
  chain: ApiPerpsChain;
  address: string;
  asset: ApiPerpsAssetId;
  side: ApiPerpsPositionSide;
  /**
   * Gross USDC burned on Arbitrum via CCTP. The floor is `limitsByChain.minOpenDepositUsdc`.
   * The credit after the 0.2 fee is the margin; the order notional is that margin times `leverage`.
   */
  depositAmount: number | string;
  /** Portion of the deposit credit available to size a budgeted open. */
  orderMargin?: string;
  /**
   * The price the order is expected to fill at, which the backend sizes the order at and sets its limit `slippage`
   * from. Without it the backend builds at its own mid.
   */
  price?: string;
  slippage?: number;
  needsBuilderApproval?: boolean;
  buildState?: PerpsBuildState;
  leverage: number;
  isCross: boolean;
};

/**
 * Open funded by a swap deposit. `depositAmount` is the USDC that must arrive.
 * A budgeted open fixes the origin amount. Other opens buy the requested USDC credit.
 */
export type ApiPerpsBuildSwapPositionRequest = {
  chain: ApiPerpsChain;
  address: string;
  asset: ApiPerpsAssetId;
  side: ApiPerpsPositionSide;
  /** Exact origin token amount for a budgeted open. */
  originAmount?: string;
  /** Single-use handle for the live swap reserved on Review. */
  swapQuoteId?: string;
  /** Minimum USDC credit with a fixed input, exact credit otherwise. */
  depositAmount: number | string;
  /** Portion of the deposit credit available to size a budgeted open. */
  orderMargin?: string;
  /**
   * The price the order is expected to fill at, which the backend sizes the order at and sets its limit `slippage`
   * from. Without it the backend builds at its own mid.
   */
  price?: string;
  slippage?: number;
  needsBuilderApproval?: boolean;
  buildState?: PerpsBuildState;
  leverage: number;
  isCross: boolean;
  fundingSource: ApiPerpsSwapDepositSource;
  /** Origin token id (`NewBackendId`). */
  from: string;
  /** Refund address on the origin chain. */
  fromAddress: string;
  /** Swap slippage in percent. The backend defaults to 1. */
  swapSlippage?: number;
  /** The order of a Futures route this build opens, which the build claims at the backend */
  operation?: ApiFuturesRouteOpenClaim;
};

export type ApiPerpsBuildPositionResult = ApiPerpsExchangeBuild & {
  address: string;
  /** Journal row created on build; pass to execute and `/perps/position/attachTx`. */
  positionId: string;
  activityId: string;
  /** Absent when a swap deposit funds the open. That build carries `swapDeposit` instead. */
  deposit?: ApiPerpsCctpDeposit;
  /** Live swap deposit. The client sends `amountIn` here, then execute waits for `amountOut` on the perps balance. */
  swapDeposit?: ApiPerpsSwapDeposit;
  approveBuilderFee?: ApiPerpsExchangeActionPayload;
  /**
   * Sign when present: CCTP often credits HyperCore spot; execute relays `usdClassTransfer`
   * before the perps order when the bridge credit is detected on spot.
   */
  spotToPerp?: ApiPerpsExchangeActionPayload;
  /**
   * Present when the order switches the account to Unified first: it never chose a mode and holds nothing the switch
   * could affect. Signed for this account only, and only when the reviewed quote has `switchesToUnified`. Execute
   * submits it once the deposit lands; `spotToPerp` still moves a deposit credited on spot if the switch is refused.
   */
  setAbstraction?: ApiPerpsExchangeActionPayload;
  /** Sign and submit before the open order (pairs with `leverage` / `isCross` on build). */
  updateLeverage: ApiPerpsExchangeActionPayload;
};

/**
 * Increase funded by a swap deposit. `depositAmount` is the USDC added to the position, as a bridge increase's
 * credit. The build quotes how much of `from` to send and keeps the position's leverage.
 */
export type ApiPerpsBuildSwapModifyPositionRequest = {
  swapQuoteId?: string;
  chain: ApiPerpsChain;
  address: string;
  asset: ApiPerpsAssetId;
  /**
   * USDC that must arrive on the perps balance. The quote names the origin amount to send. With `originAmount`, the
   * least USDC the deposit must credit.
   */
  depositAmount: number | string;
  /**
   * The exact amount of `from` the deposit sends, as the increase of a Futures route order spends what its swap left.
   * The order is then sized from the least USDC the deposit credits, and no quote is reserved for it.
   */
  originAmount?: string;
  price?: string;
  slippage?: number;
  needsBuilderApproval?: boolean;
  buildState?: PerpsBuildState;
  fundingSource: ApiPerpsSwapDepositSource;
  /** Origin token id (`NewBackendId`). */
  from: string;
  /** Refund address on the origin chain. */
  fromAddress: string;
  /** Swap slippage in percent. The backend defaults to 1. */
  swapSlippage?: number;
  /** The order of a Futures route this build places, which the build claims at the backend */
  operation?: ApiFuturesRouteOpenClaim;
};

/** The wallet checks Unified mode before requesting the CCTP burn and refuses any `spotToPerp` action */
export type ApiPerpsBuildDepositRequest = {
  buildState: { abstractionMode: 'unifiedAccount' };
  chain: ApiPerpsChain;
  address: string;
  /** Gross USDC. Must exceed the 0.2 CCTP fee. The credit lands on HyperCore. */
  amount: number | string;
};

export type ApiPerpsBuildDepositResult = {
  address: string;
  deposit: ApiPerpsCctpDeposit;
  spotToPerp?: ApiPerpsExchangeActionPayload;
};

/**
 * USDC from the HyperCore balance back to the account wallet. No position.
 * Sign `typedData` and submit `action`, `nonce` and the signature through
 * `/perps/position/execute`.
 */
export type ApiPerpsBuildBalanceWithdrawRequest = {
  buildState: { withdrawable: string; spotUsdcAvailable: string; firstTransferFeeUsdc: string };
  chain: ApiPerpsChain;
  address: string;
  /** Gross USDC to send. Must exceed the 0.2 CCTP fee and leave the gas reserve. */
  amount: number | string;
};

export type ApiPerpsBuildBalanceWithdrawResult = ApiPerpsExchangeActionPayload & {
  address: string;
};

/**
 * Open from USDC already on the perps balance. `/perps/position/build` is the open
 * that arrives together with a wallet deposit. This one has no `deposit` and no `spotToPerp`.
 */
export type ApiPerpsOpenPositionRequest = {
  /** Portion of the available USDC budget used to size an open. */
  orderMargin?: string;
  chain: ApiPerpsChain;
  address: string;
  asset: ApiPerpsAssetId;
  side: ApiPerpsPositionSide;
  /** USDC margin taken from the free perps balance. Notional is this times `leverage`. */
  amount: number | string;
  /**
   * The price the order is expected to fill at, which the backend sizes the order at and sets its limit `slippage`
   * from. Without it the backend builds at its own mid.
   */
  price?: string;
  slippage?: number;
  needsBuilderApproval?: boolean;
  buildState?: PerpsBuildState;
  leverage: number;
  isCross: boolean;
};

export type ApiPerpsOpenPositionResult = ApiPerpsExchangeBuild & {
  address: string;
  /** Journal row created on build; pass to execute. */
  positionId: string;
  activityId: string;
  approveBuilderFee?: ApiPerpsExchangeActionPayload;
  updateLeverage: ApiPerpsExchangeActionPayload;
};

export type ApiPerpsBuildModifyPositionRequest = {
  chain: ApiPerpsChain;
  address: string;
  asset: ApiPerpsAssetId;
  /**
   * Gross USDC. On an increase, a CCTP deposit strictly above `limitsByChain.minIncreaseDepositUsdc`:
   * the credit after the 0.2 fee is added margin, and the order is that margin times the position leverage.
   * The position must still hold `limitsByChain.minPositionMarginUsdc`.
   * On a reduce, the margin that `size` frees and the gross USDC withdrawn to Arbitrum (must exceed the
   * 0.2 fee), which the build does not receive. With `leverage`, the gross from `/perps/position/modify/estimate`: a positive amount
   * is bridged and added to the isolated position before `updateLeverage`. `"0"` needs no top-up.
   */
  depositAmount?: number | string;
  /** The USDC reviewed for a leverage change with `fundingSource: 'balance'`, added to an isolated position. */
  marginAmount?: string;
  reduceOnly?: boolean;
  /** Only with `reduceOnly`: the reviewed contracts to sell. The signed order must have exactly this size. */
  size?: string;
  price?: string;
  slippage?: number;
  needsBuilderApproval?: boolean;
  buildState?: PerpsBuildState;
  /** New leverage. Keeps the position's cross/isolated mode. Pair with the estimate `depositAmount`. */
  leverage?: number;
  /**
   * `balance`: nothing is bridged. An increase takes `depositAmount` from the book's spendable balance in full as
   * margin; a leverage change sends no `depositAmount`, and an isolated position's top-up is `updateIsolatedMargin`.
   * Not used with `reduceOnly`.
   */
  fundingSource?: ApiPerpsFundingSource;
};

export type ApiPerpsBuildModifyPositionResult = {
  address: string;
  /** Journal row created on build; pass to execute and `/perps/position/attachTx`. */
  positionId: string;
  activityId: string;
  /** Absent when a swap deposit funds the increase. That build carries `swapDeposit` instead. */
  deposit?: ApiPerpsCctpDeposit;
  /** Live swap deposit of an increase. The client sends `amountIn`; the monitor waits for `amountOut`. */
  swapDeposit?: ApiPerpsSwapDeposit;
  approveBuilderFee?: ApiPerpsExchangeActionPayload;
  spotToPerp?: ApiPerpsExchangeActionPayload;
  /** Present when `leverage` is set on build. */
  updateLeverage?: ApiPerpsExchangeActionPayload;
  /**
   * Adds margin to the isolated position: the CCTP credit of a leverage decrease funded from the wallet, or the
   * top-up a balance-funded one takes from the balance. Sign and pass to execute with `updateLeverage`.
   */
  updateIsolatedMargin?: ApiPerpsExchangeActionPayload;
} & Partial<ApiPerpsExchangeBuild>;

export type ApiPerpsBuildClosePositionRequest = {
  withdrawToWallet?: boolean;
  chain: ApiPerpsChain;
  address: string;
  asset: ApiPerpsAssetId;
  price?: string;
  slippage?: number;
  needsBuilderApproval?: boolean;
  buildState?: PerpsBuildState;
};

export type ApiPerpsBuildWithdrawalRequest = {
  chain: ApiPerpsChain;
  address: string;
  asset: ApiPerpsAssetId;
  /** Original gross reduction amount. Omit only for recovery of a full close. */
  amountUsdc?: string;
};

export type ApiPerpsBuildWithdrawalResult = {
  address: string;
  withdraw?: ApiPerpsWithdrawPermit;
};

/** Signed HL wire action from close/build — `{ type: 'order', orders, grouping }`. */
export type ApiPerpsCloseOrderAction = {
  type: 'order';
  orders: unknown[];
  grouping: string;
};

export type ApiPerpsCloseWithdrawAction = {
  type: 'sendToEvmWithData';
};

export type ApiPerpsBuildClosePositionResult = ApiPerpsExchangeBuild & {
  address: string;
  /** Journal row created on build; pass to close/execute. */
  positionId: string;
  activityId: string;
  action: ApiPerpsCloseOrderAction & Record<string, unknown>;
  /** Sign and send with `close/execute` while the account has not approved the builder fee. */
  approveBuilderFee?: ApiPerpsExchangeActionPayload;
};

/**
 * After the deposit broadcast succeeds, while the monitor is still waiting for the credit.
 * Writes `depositTxHash` (and optionally `withdrawTxHash`) onto the journal activity.
 */
export type ApiPerpsAttachTxRequest = {
  chain: ApiPerpsChain;
  address: string;
  positionId: string;
  activityId: string;
  /** Hash of the deposit broadcast: an Arbitrum burn, a TON message hash, or a Solana signature. */
  depositTxHash?: string;
  /** Confirmed broadcast identifier for 1Click, including the original external message hash on TON. */
  nearIntentsTxHash?: string;
  /** Optional client-supplied Arb mint hash; normally filled after CCTP credit lands. */
  withdrawTxHash?: string;
};

export type ApiPerpsAttachTxResult = {
  address: string;
  positionId: string;
  activityId: string;
  context: ApiPerpsActivityContext;
};

export type ApiPerpsExecutePositionRequest = {
  chain: ApiPerpsChain;
  address: string;
  /**
   * Journal ids from the matching build. Required for open/modify/leverage executes;
   * omitted for HyperCore balance withdraw (`sendToEvmWithData`) and a plain balance deposit.
   */
  positionId?: string;
  activityId?: string;
  /** Omitted for a leverage change or standalone isolated margin top-up. */
  action?: Record<string, unknown>;
  nonce?: number;
  signature?: ApiPerpsExchangeSignature;
  approveBuilderFee?: ApiPerpsSignedExchangeAction;
  /**
   * Gross Arb CCTP deposit from build, or the USDC credit of a swap deposit. An open or an increase
   * stores the signed order and returns `accepted`; the monitor waits for the credit, then submits it.
   * Omit when opening from the perps balance, when the leverage estimate is `"0"`, for
   * reduce-only, and for a HyperCore balance withdrawal.
   */
  depositAmount?: number | string;
  /** Signed `spotToPerp` from build — required on execute when CCTP credits spot USDC. */
  spotToPerp?: ApiPerpsSignedExchangeAction;
  /** Signed `setAbstraction` from build — submitted once the deposit lands, before anything else. */
  setAbstraction?: ApiPerpsSignedExchangeAction;
  /** Signed `updateLeverage` from build — submit before the open order when leverage was set on build. */
  updateLeverage?: ApiPerpsSignedExchangeAction;
  /**
   * Signed isolated-margin top-up, alone from the balance or before a leverage change.
   */
  updateIsolatedMargin?: ApiPerpsSignedExchangeAction;
  /**
   * `balance`: the build took its margin from the HyperCore balance. Nothing is bridged, so
   * `depositAmount` and `spotToPerp` are refused.
   * `nearIntents` or `relay`: `depositAmount` is the minimum or exact USDC credit. An open or an increase returns
   * `accepted` and a monitor waits for that credit. An open sends `setAbstraction` when the
   * build returned it. `spotToPerp` is refused.
   * `bridge` is the default when `depositAmount` is set: an open or an increase returns `accepted`
   * the same way.
   */
  fundingSource?: ApiPerpsFundingSource;
};

export type ApiPerpsCctpCreditSurface = 'perps_withdrawable' | 'spot_usdc';

export type ApiPerpsExecuteDepositWait = {
  status: 'credited';
  grossDepositAmountUsdc: string;
  creditedAmountUsdc: string;
  baselineWithdrawableUsdc: string;
  /** Snapshot at execute start; deposit wait compares `spotUsdcTotal` delta to this. */
  baselineSpotUsdc: string;
  /** Where the bridge credit was observed (`spot_usdc` is normal on unified accounts). */
  creditSurface: ApiPerpsCctpCreditSurface;
  waitedMs: number;
};

/**
 * `POST /perps/position/execute`. An open or an increase that still needs a bridge or swap
 * credit returns `status: 'accepted'` and `activityId` at once. The fill fields are present when
 * execute itself finished the order.
 */
export type ApiPerpsExecutePositionResult = {
  address: string;
  /**
   * Journal activity this execute belongs to. Poll `POST /perps/checkActivityStatus` with it
   * while `status` is `accepted`. Absent for a HyperCore balance withdraw, which has no journal row.
   */
  activityId?: string;
  oid?: number;
  /**
   * `accepted`: a deposit-funded operation whose credit is still arriving. The order is
   * submitted when the perps balance shows it; the activity status is how the client learns
   * the outcome. `ok` is an execute that already finished.
   */
  status: string;
  filledSize?: string;
  avgPrice?: string;
  approveBuilderFee?: Record<string, unknown>;
  updateLeverage?: Record<string, unknown>;
  updateIsolatedMargin?: Record<string, unknown>;
  depositStatus?: ApiPerpsCheckActivityStatusResult['depositStatus'];
  /** Present when execute waited for CCTP before touching Hyperliquid. */
  depositWait?: ApiPerpsExecuteDepositWait;
  rawResponse: Record<string, unknown>;
};

/** `POST /perps/checkActivityStatus`. `activityStatus` says whether to keep polling. */
export type ApiPerpsCheckActivityStatusResult = {
  /** `pending` while the monitor is still working. Polling stops at `completed` or `failed`. */
  activityStatus: 'inited' | 'pending' | 'completed' | 'failed';
  oid?: number;
  /** The wallet's transfer alone does not establish a credit on HyperCore. */
  depositStatus?: 'credited' | 'refunded' | 'failed' | 'unconfirmed';
  /** Order result: `filled`, `resting`, `ok`, or `error: ...`. Absent until the monitor stores it. */
  status?: string;
  filledSize?: string;
  avgPrice?: string;
  /** Bridge delivery of a withdrawal's USDC to the wallet. Absent while the backend does not track it. */
  withdrawStatus?: ApiPerpsAssetWithdrawalStatus;
};

export type ApiPerpsExecuteClosePositionRequest = {
  chain: ApiPerpsChain;
  address: string;
  /** Journal ids from the matching close/reduce build. Required for the order phase. */
  positionId?: string;
  activityId?: string;
  /** Required for phase 1 (`action.type === 'order'` from close/build). Omit for CCTP withdraw. */
  asset?: ApiPerpsAssetId;
  action: Record<string, unknown>;
  nonce: number;
  signature: ApiPerpsExchangeSignature;
  /** Arb recipient for CCTP after close; defaults to `address` on the backend. */
  destination?: string;
  /** Partial reduce from modify/build — skip flat wait before optional CCTP withdraw. */
  skipPositionFlatWait?: boolean;
  approveBuilderFee?: ApiPerpsSignedExchangeAction;
};

export type ApiPerpsExecuteClosePhase = 'awaiting_withdraw_signature' | 'completed' | 'withdraw_unavailable';

export type ApiPerpsExecuteCloseSettleWait = {
  status: 'position_flat';
  asset: ApiPerpsAssetId;
  waitedMs: number;
};

export type ApiPerpsExecuteCloseWithdrawWait = {
  surface: ApiPerpsCctpCreditSurface;
  amountUsdc: string;
  waitedMs: number;
};

export type ApiPerpsExecuteClosePositionResult = {
  address: string;
  phase: ApiPerpsExecuteClosePhase;
  /** Phase 1: signed close or reduce order submitted to Hyperliquid. */
  close?: ApiPerpsExecutePositionResult;
  /** Phase 1: CCTP withdraw permit after the order settled on HyperCore. */
  withdraw?: ApiPerpsWithdrawPermit;
  /** Phase 1: full close only — wait until the perp leg is flat before withdraw. */
  closeSettleWait?: ApiPerpsExecuteCloseSettleWait;
  /** Phase 1: time to read HyperCore for the CCTP amount and source before answering. */
  closeWithdrawWait?: ApiPerpsExecuteCloseWithdrawWait;
  /** Phase 2: CCTP withdraw relay result. */
  withdrawResult?: ApiPerpsExecutePositionResult;
};

export type ApiPerpsModifyPositionResult =
  | (ApiPerpsExecutePositionResult & { depositTxHash?: string })
  | { error: string };
