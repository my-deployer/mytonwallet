import type {
  ApiActivity,
  ApiChain,
  ApiCheckTransactionDraftResult,
  ApiSubmitGasfullTransferOptions,
  ApiSwapBuildTransactionRequest,
  ApiSwapCexBuildRequest,
  ApiSwapCexEstimateResponse,
  ApiSwapDexEstimateResponse,
  ApiSwapEstimateRequest,
  ApiSwapEstimateVariant,
  ApiSwapHistoryItem,
  ApiSwapRouteQuote,
  ApiSwapRouteSummary,
  ApiTransferPayload,
} from '../../../api/types';
import type { AccountState, DieselStatus, GlobalState } from '../../types';
import { ApiTransactionError } from '../../../api/types';
import { SWAP_ROUTERS_UNAVAILABLE_ERROR, URANUS_PRICE_DRIFT_ERROR } from '../../../api/types/swap';
import { MintCardState } from '../../types';
import {
  SwapErrorType,
  SwapInputSource,
  SwapState,
  SwapType,
} from '../../types';

import {
  DEFAULT_SWAP_FIRST_TOKEN_ID,
  DEFAULT_SWAP_SECOND_TOKEN_ID,
  MINT_CARD_SWAP_WAIT_MS,
  TONCOIN,
} from '../../../config';
import { Big } from '../../../lib/big.js';
import { getPendingBalanceDeposit } from '../../../util/activities';
import { bigintMax } from '../../../util/bigint';
import { getDoesUsePinPad } from '../../../util/biometrics';
import { getChainConfig, getEvmChains, getIsSupportedChain } from '../../../util/chain';
import { fromDecimal, roundDecimal, toBig, toDecimal } from '../../../util/decimals';
import {
  canAffordSwapEstimateVariant,
  canCexDepositBeGasless,
  isPaymasterSwapDiesel,
  shouldSwapBeGasless,
} from '../../../util/fee/swapFee';
import generateUniqueId from '../../../util/generateUniqueId';
import { vibrateOnError } from '../../../util/haptics';
import { mapValues, pick, unique } from '../../../util/iteratees';
import { logDebugError } from '../../../util/logs';
import { getDefaultRampCurrency } from '../../../util/rampCurrencies';
import { pause } from '../../../util/schedulers';
import { canAutoSubmitCexDeposit, shouldBlockUnsupportedNearIntentsMemo } from '../../../util/swap/cexDeposit';
import { isSwapPairInAccountScope } from '../../../util/swap/isSwapPairValid';
import { splitRateGap } from '../../../util/swap/priceImpact';
import { findNativeToken, getChainByTokenId, getIsNativeToken, getNativeToken } from '../../../util/tokens';
import { callApi, callApiWithThrow } from '../../../api';
import { resolveSwapDefaults } from '../../../api/common/swapDefaults';
import { addActionHandler, getActions, getGlobal, setGlobal } from '../..';
import { runActivityUpdateInOrder } from '../../helpers/activityUpdateQueue';
import {
  getPolledBackendSwapIds,
  selectCexSwapRefreshContextActivities,
  selectPendingBackendSwapActivities,
} from '../../helpers/cexSwapRefresh';
import { dropEnclaveSessionHold, holdEnclaveSession, withEnclaveSessionRelease } from '../../helpers/enclave';
import {
  getSwapEstimateResetParams,
  getUsableSwapHint,
  isSwapEstimateInputEqual,
  isSwapFormFilled,
  shouldAvoidSwapEstimation,
} from '../../helpers/swap';
import {
  handleTransferResult,
  isErrorTransferResult,
  prepareTransfer,
  reportErrorTransferResult,
} from '../../helpers/transfer';
import {
  applyActivitiesPatch,
  clearCurrentSwap,
  clearIsPinAccepted,
  replaceCurrentActivityId,
  replaceCurrentSwapId,
  updateCurrentSwap,
  updateLastSwapPair,
  updateMintCards,
  updateTradeAmount,
  updateTradeCounterToken,
} from '../../reducers';
import {
  selectAccount,
  selectAccountState,
  selectCurrentAccount,
  selectCurrentAccountChainDisplay,
  selectCurrentAccountId,
  selectCurrentAccountState,
  selectCurrentAccountTokenBalance,
  selectCurrentNetwork,
  selectCurrentSwapTokenIn,
  selectCurrentSwapTokenOut,
  selectIsGaslessPreferred,
  selectIsTransportEnabled,
  selectSwapByBackendId,
  selectSwapRoute,
  selectSwapType,
  selectToken,
  selectTradeCardCurrencies,
} from '../../selectors';
import { getIsAccountSwitchCurrent, switchAccount } from './auth';

const WAIT_FOR_CEX_DEPOSIT_ADDRESS = 5 * 1000;
const UNSUPPORTED_NEAR_INTENTS_MEMO_ERROR = 'Unsupported deposit memo for source chain';
/**
 * The answers of a route estimate that tell nothing of the route itself, so a refetch keeps the route the form shows
 * through them, as through a failed call, rather than drop what the user reviewed
 */
const TRANSIENT_ROUTE_ERRORS = new Set([
  SwapErrorType.QuoteUnavailable, SwapErrorType.ServiceUnavailable, SwapErrorType.UnexpectedError,
]);

const SERVER_ERRORS_MAP = {
  'Insufficient liquidity': SwapErrorType.NotEnoughLiquidity,
  'Tokens must be different': SwapErrorType.InvalidPair,
  'Asset not found': SwapErrorType.InvalidPair,
  'Pair not found': SwapErrorType.InvalidPair,
  'Too small amount': SwapErrorType.TooSmallAmount,
  'No swap quote available': SwapErrorType.QuoteUnavailable,
  [SWAP_ROUTERS_UNAVAILABLE_ERROR]: SwapErrorType.ServiceUnavailable,
};

export function buildSwapBuildRequest(global: GlobalState): ApiSwapBuildTransactionRequest {
  const {
    dexLabel,
    dexRouterLabel,
    needsBatch,
    amountIn,
    amountOut,
    quotedAmountOut,
    amountOutMin,
    inputSource,
    slippage,
    networkFee,
    swapFee,
    ourFee,
    dieselFee,
    realNetworkFee,
    routes,
  } = global.currentSwap;

  const tokenIn = selectCurrentSwapTokenIn(global)!;
  const tokenOut = selectCurrentSwapTokenOut(global)!;
  const from = tokenIn.tokenId;
  const to = tokenOut.tokenId;

  const currentAccountId = selectCurrentAccountId(global)!;
  const account = selectAccount(global, currentAccountId);
  const historyAddress = account?.byChain.ton?.address;
  if (!historyAddress) {
    throw new Error('TON history address is required to build swap transaction');
  }
  const fromAddress = getIsSupportedChain(tokenIn.chain) ? account?.byChain[tokenIn.chain]?.address : undefined;
  if (!fromAddress) {
    throw new Error('Source-chain address is required to build swap transaction');
  }
  const toAddress = getIsSupportedChain(tokenOut.chain)
    ? account?.byChain[tokenOut.chain]?.address
    : global.currentSwap.toAddress;
  const nativeTokenIn = findNativeToken(getChainByTokenId(tokenIn.tokenId));
  const nativeTokenInBalance = nativeTokenIn ? selectCurrentAccountTokenBalance(
    global,
    nativeTokenIn.tokenId,
  ) : undefined;
  const swapType = selectSwapType(global);
  const route = selectSwapRoute(global);
  return {
    from,
    to,
    fromAmount: amountIn!,
    // The estimate's own figure rather than the one in the form: they differ when the user fixed the
    // output, and it is the estimate that the routes travelling with this request were priced for.
    toAmount: quotedAmountOut ?? amountOut!,
    toMinAmount: amountOutMin!,
    swapMode: inputSource === SwapInputSource.Out ? 'exact_out' : 'exact_in',
    slippage,
    fromAddress,
    toAddress,
    historyAddress,
    shouldTryDiesel: shouldSwapBeGasless({ ...global.currentSwap, swapType, route, nativeTokenInBalance }),
    dexRouterLabel: dexRouterLabel || undefined,
    needsBatch,
    dexLabel,
    networkFee: realNetworkFee ?? networkFee,
    swapFee: swapFee!,
    ourFee: ourFee!,
    dieselFee,
    routes,
  };
}

function buildSwapEstimates(estimate: ApiSwapDexEstimateResponse): ApiSwapEstimateVariant[] {
  const bestEstimate: ApiSwapEstimateVariant = {
    ...pick(estimate, [
      'fromAmount',
      'toAmount',
      'toMinAmount',
      'impact',
      'isRateAboveMarket',
      'dexLabel',
      'networkFee',
      'realNetworkFee',
      'swapFee',
      'swapFeePercent',
      'ourFee',
      'dieselFee',
      'networkFee',
      'routes',
    ]),
  };

  return [
    bestEstimate,
    ...(estimate.other ?? []),
  ];
}

function processNativeMaxSwap(global: GlobalState) {
  const tokenIn = selectCurrentSwapTokenIn(global)!;
  let fromAmount = global.currentSwap.amountIn ?? '0';
  let isFromAmountMax = false;

  if (
    global.currentSwap.amountIn
    && selectSwapRoute(global) === 'dex'
    && global.currentSwap.inputSource === SwapInputSource.In
    && global.currentSwap.isMaxAmount
  ) {
    const tokenBalance = selectCurrentAccountTokenBalance(global, tokenIn.tokenId);
    // EVM paymaster diesel is left in the wallet; TON diesel is already inside fromAmount
    const tokenDieselFee = isPaymasterSwapDiesel(tokenIn.tokenId)
      && global.currentSwap.dieselStatus === 'available'
      ? global.currentSwap.dieselFee
      : undefined;
    const spendable = tokenDieselFee
      ? bigintMax(tokenBalance - fromDecimal(tokenDieselFee, tokenIn.decimals), 0n)
      : tokenBalance;
    fromAmount = toDecimal(spendable, tokenIn.decimals);
    // Backend max still subtracts the native fee; once diesel reserved the token, send the exact spendable
    isFromAmountMax = !tokenDieselFee;
  }
  return { fromAmount, isFromAmountMax };
}

/** EVM Max leaves the paymaster cost in the wallet. TON takes diesel from inside fromAmount — do not reserve again. */
function leaveGaslessDieselReserve(
  fromAmount: string,
  dieselStatus: string | undefined,
  dieselFee: string | undefined,
  decimals: number,
  tokenId: string,
) {
  if (!isPaymasterSwapDiesel(tokenId) || dieselStatus !== 'available' || !dieselFee) {
    return fromAmount;
  }

  return toDecimal(
    bigintMax(fromDecimal(fromAmount, decimals) - fromDecimal(dieselFee, decimals), 0n),
    decimals,
  );
}

addActionHandler('startSwap', (global, actions, payload) => {
  const { state, amountIn, ...rest } = payload ?? {};

  const requiredState = state || SwapState.Initial;
  const normalizedAmountIn = amountIn?.replace('-', '');

  global = updateCurrentSwap(global, {
    ...rest,
    ...fillMissingSwapToken(global, rest.tokenInId, rest.tokenOutId),
    amountIn: normalizedAmountIn,
    state: requiredState,
    swapId: generateUniqueId(),
    // Only a swap the mint opens returns to it
    mintCardType: rest.mintCardType,
    mintCardTokenId: rest.mintCardType ? rest.mintCardTokenId : undefined,
    inputSource: SwapInputSource.In,
    // A swap started over an open Buy / Sell screen ("Swap again" after a trade) is a plain swap form
    tradeDirection: undefined,
    tradeCardCurrency: undefined,
    tradeAmount: undefined,
    isTradeAmountInToken: undefined,
  });

  if (requiredState === SwapState.Initial && isSwapFormFilled(global)) {
    global = updateCurrentSwap(global, { isEstimating: true }, true);
  }

  setGlobal(global);

  if (requiredState === SwapState.Initial) {
    void checkOpenedSwapPair();
  }
});

addActionHandler('startTokenTrade', (global, actions, { tokenId, direction, buyUsdc }) => {
  const isBuy = direction === 'buy';
  // The counter token picked by hand last time comes back; otherwise the pair is resolved from the balances.
  const rememberedTokenId = !buyUsdc ? selectCurrentAccountState(global)?.tradeCounterTokenIds?.[direction] : undefined;
  const counterTokenId = getAvailableCounterTokenId(global, tokenId, rememberedTokenId);
  const tokenInId = isBuy ? counterTokenId : tokenId;
  const tokenOutId = isBuy ? tokenId : counterTokenId;

  const defaults = fillMissingSwapToken(global, tokenInId, tokenOutId, buyUsdc);
  global = clearCurrentSwap(global);
  global = updateCurrentSwap(global, {
    tokenInId: defaults?.tokenInId ?? tokenInId,
    tokenOutId: defaults?.tokenOutId ?? tokenOutId,
    state: SwapState.Initial,
    swapId: generateUniqueId(),
    inputSource: SwapInputSource.In,
    tradeDirection: direction,
  });

  if (isBuy && buyUsdc) {
    const tradeCardCurrency = defaults?.preferCard ? getDefaultRampCurrency(
      new Set(selectTradeCardCurrencies(global)), global.settings.baseCurrency, global.restrictions.countryCode,
    ) : undefined;
    global = updateCurrentSwap(global, { tradeCardCurrency, isTradeAmountInToken: true });
    global = updateTradeAmount(global, { amount: buyUsdc });
  }
  setGlobal(global);

  void checkOpenedSwapPair();
});

// Outlives the form, which an account switch clears and fills again, so an answer that comes in between is kept
let openedPairCheck: GlobalState['currentSwap']['pairCheck'];

async function checkOpenedSwapPair() {
  let global = getGlobal();
  // The form fills an empty pair with the same defaults once it renders
  const {
    tokenInId = DEFAULT_SWAP_FIRST_TOKEN_ID,
    tokenOutId = DEFAULT_SWAP_SECOND_TOKEN_ID,
  } = global.currentSwap;
  const pairCheck = { tokenInId, tokenOutId };
  openedPairCheck = pairCheck;
  setGlobal(updateCurrentSwap(global, { pairCheck }, true));

  const answer = await callApi('startSwapEstimate', { from: tokenInId, to: tokenOutId });

  if (answer?.isAvailable !== false || openedPairCheck !== pairCheck) return;

  openedPairCheck = { ...pairCheck, isUnavailable: true };

  global = getGlobal();
  if (global.currentSwap.pairCheck !== pairCheck) return;

  setGlobal(updateCurrentSwap(global, { pairCheck: openedPairCheck }, true));
}

addActionHandler('startTokenSwap', (global, actions, { tokenId }) => {
  const lastPair = selectCurrentAccountState(global)?.lastSwapPairsByTokenId?.[tokenId];
  const hasBalance = selectCurrentAccountTokenBalance(global, tokenId) > 0n;
  const isSell = hasBalance && (!lastPair || lastPair.tokenInId === tokenId);
  // For a token sold last time and bought now, this is the token itself, which `getAvailableCounterTokenId` skips
  const lastCounterTokenId = isSell ? lastPair?.tokenOutId : lastPair?.tokenInId;
  const counterTokenId = getAvailableCounterTokenId(global, tokenId, lastCounterTokenId);

  actions.startSwap(isSell
    ? { tokenInId: tokenId, tokenOutId: counterTokenId }
    : { tokenInId: counterTokenId, tokenOutId: tokenId });
});

addActionHandler('setTradeAmount', (global, actions, payload) => {
  return updateTradeAmount(global, payload);
});

addActionHandler('setTradeCardCurrency', (global, actions, { currency }) => {
  return updateCurrentSwap(global, { tradeCardCurrency: currency }, true);
});

addActionHandler('setTradeAmountUnit', (global, actions, { isInToken }) => {
  return updateCurrentSwap(global, { isTradeAmountInToken: isInToken }, true);
});

addActionHandler('switchSwapAccount', async (global, actions, { accountId }) => {
  if (accountId === selectCurrentAccountId(global)) {
    return;
  }

  // `switchAccount` clears `currentSwap`, so snapshot the user-entered draft and re-apply it afterwards
  const {
    tokenInId,
    tokenOutId,
    amountIn,
    amountOut,
    inputSource,
    isMaxAmount,
    slippage,
    tradeDirection,
    tradeCardCurrency,
    isTradeAmountInToken,
    pairCheck,
  } = global.currentSwap;

  const switchId = await switchAccount(global, accountId);
  if (!getIsAccountSwitchCurrent(switchId)) return;

  global = getGlobal();
  setGlobal(updateCurrentSwap(global, {
    state: SwapState.Initial,
    swapId: generateUniqueId(),
    tokenInId,
    tokenOutId,
    // The Buy / Sell screen starts empty on the new account: its amount was chosen against the balance of the
    // previous one
    ...(tradeDirection ? undefined : { amountIn, amountOut }),
    inputSource,
    isMaxAmount,
    slippage,
    tradeDirection,
    tradeCardCurrency,
    isTradeAmountInToken,
    pairCheck: pairCheck && openedPairCheck,
  }));
});

addActionHandler('setDefaultSwapParams', (global, actions, payload) => {
  const { withResetAmount } = payload ?? {};

  if (
    global.currentSwap.tokenInId === DEFAULT_SWAP_FIRST_TOKEN_ID
    && global.currentSwap.tokenOutId === DEFAULT_SWAP_SECOND_TOKEN_ID
    && !withResetAmount
  ) {
    return;
  }

  global = updateCurrentSwap(global, {
    tokenInId: DEFAULT_SWAP_FIRST_TOKEN_ID,
    tokenOutId: DEFAULT_SWAP_SECOND_TOKEN_ID,
    inputSource: SwapInputSource.In,
    ...(withResetAmount ? { amountIn: undefined, amountOut: undefined } : undefined),
  });
  setGlobal(global);
});

addActionHandler('cancelSwap', (global, actions, { shouldReset } = {}) => {
  global = returnToMintCard(global);

  if (shouldReset) {
    const { tokenInId, tokenOutId, isPairOutdated } = global.currentSwap;

    global = clearCurrentSwap(global);
    global = updateCurrentSwap(global, {
      tokenInId: isPairOutdated ? DEFAULT_SWAP_FIRST_TOKEN_ID : tokenInId,
      tokenOutId: isPairOutdated ? DEFAULT_SWAP_SECOND_TOKEN_ID : tokenOutId,
      amountIn: undefined,
      amountOut: undefined,
      inputSource: SwapInputSource.In,
    });

    setGlobal(global);
    return;
  }

  if (getDoesUsePinPad()) {
    global = clearIsPinAccepted(global);
  }
  global = updateCurrentSwap(global, {
    state: SwapState.None,
    swapId: undefined,
  });
  setGlobal(global);
});

/** A swap the mint opened leads back to its tier, which waits for the swapped tokens if the swap was sent */
function returnToMintCard(global: GlobalState) {
  const { mintCardType, state, activityId } = global.currentSwap;
  if (!mintCardType) return global;

  const isSent = Boolean(activityId)
    || [SwapState.WaitTokens, SwapState.Complete].includes(state);
  global = updateCurrentSwap(global, { mintCardType: undefined, mintCardTokenId: undefined });
  return updateMintCards(global, {
    state: MintCardState.Initial,
    initialType: mintCardType,
    awaitedSwapUntil: isSent ? Date.now() + MINT_CARD_SWAP_WAIT_MS : undefined,
  });
}

// An EVM swap that pays its fee in the native coin is refused for that coin alone: the sold amount was checked
// on the form, and the sending path can cost more than the form knew.
function getShortNativeFeeToken(result: unknown, { from, shouldTryDiesel }: ApiSwapBuildTransactionRequest) {
  const isRefused = !!result && typeof result === 'object' && 'error' in result
    && result.error === ApiTransactionError.InsufficientBalance;
  const chain = getChainByTokenId(from);

  return isRefused && !shouldTryDiesel && getEvmChains().includes(chain)
    ? getNativeToken(chain)
    : undefined;
}

/** Returns `true` if the swap was refused for a shortage of the native coin, which has been shown to the user */
function reportShortNativeFee(result: unknown, request: ApiSwapBuildTransactionRequest) {
  const nativeToken = getShortNativeFeeToken(result, request);
  if (!nativeToken) return false;

  vibrateOnError();
  setGlobal(clearIsPinAccepted(updateCurrentSwap(getGlobal(), { isLoading: undefined })));
  getActions().showDialog({
    message: '$dapp_insufficient_network_fee_warning',
    entities: { token: nativeToken.symbol },
  });

  return true;
}

addActionHandler('submitSwap', withEnclaveSessionRelease(async (global, actions, { enclaveToken }) => {
  if (!prepareTransfer(
    0 as never, // Swap isn't available for hardware accounts yet, so this argument value doesn't matter
    updateCurrentSwap,
  )) {
    return;
  }

  let swapBuildRequest = buildSwapBuildRequest(global);
  const accountId = selectCurrentAccountId(global)!;
  const confirmedSwapId = global.currentSwap.swapId;
  let wasRetried = false;
  let buildResult = await callApi(
    'swapBuildTransfer', selectCurrentAccountId(global)!, enclaveToken, swapBuildRequest,
  );

  if (buildResult && 'error' in buildResult && buildResult.error === URANUS_PRICE_DRIFT_ERROR) {
    const isIntact = () => {
      const current = getGlobal();
      return selectCurrentAccountId(current) === accountId
        && current.currentSwap.swapId === confirmedSwapId
        && current.currentSwap.state === SwapState.Password
        && isSwapEstimateInputEqual(global, current)
        && buildSwapBuildRequest(current).to === swapBuildRequest.to;
    };
    if (!isIntact()) {
      reportErrorTransferResult({ error: 'Swap changed during price verification' }, updateCurrentSwap);
      return;
    }

    let refreshed: SwapEstimateResult;
    try {
      refreshed = await estimateSwap(global, () => !isIntact());
    } catch {
      reportErrorTransferResult({ error: 'Could not verify the updated swap price' }, updateCurrentSwap);
      return;
    }
    if (!isIntact() || !refreshed || typeof refreshed === 'string'
      || refreshed.route !== 'dex' || refreshed.errorType !== undefined
      || !refreshed.amountOutMin || !refreshed.quotedAmountOut) {
      reportErrorTransferResult({ error: 'Could not verify the updated swap price' }, updateCurrentSwap);
      return;
    }

    // The original confirmation is a lower bound for the retry, even though its quote came from the backend.
    // The second build must still pass the independent on-chain emulation before any transfer is submitted.
    const feeKeys = ['networkFee', 'realNetworkFee', 'swapFee', 'ourFee', 'dieselFee'] as const;
    let feesNotWorse: boolean;
    let quoteNotWorse: boolean;
    try {
      feesNotWorse = feeKeys.every((key) => {
        const before = global.currentSwap[key];
        const after = refreshed[key];
        return before === undefined ? after === undefined : after !== undefined && Big(after).lte(before);
      });
      quoteNotWorse = Big(refreshed.amountOutMin).gte(swapBuildRequest.toMinAmount!)
        && Big(refreshed.quotedAmountOut).gte(refreshed.amountOutMin);
    } catch {
      reportErrorTransferResult({ error: 'Could not verify the updated swap price' }, updateCurrentSwap);
      return;
    }
    const inputUnchanged = refreshed.amountIn === undefined || refreshed.amountIn === swapBuildRequest.fromAmount;
    const sameProvider = refreshed.dexLabel === global.currentSwap.dexLabel
      && refreshed.dexRouterLabel === global.currentSwap.dexRouterLabel;

    const current = getGlobal();
    const canAutoRetry = feesNotWorse && inputUnchanged && quoteNotWorse && sameProvider;
    setGlobal(updateCurrentSwap(current, {
      ...refreshed,
      isLoading: canAutoRetry ? true : undefined,
      state: canAutoRetry ? SwapState.Password : SwapState.Initial,
    }, true));
    if (!canAutoRetry) return; // The changed terms need a fresh user confirmation.

    const retryRequest = buildSwapBuildRequest(getGlobal());
    if (retryRequest.from !== swapBuildRequest.from || retryRequest.to !== swapBuildRequest.to
      || retryRequest.fromAmount !== swapBuildRequest.fromAmount
      || retryRequest.fromAddress !== swapBuildRequest.fromAddress
      || retryRequest.toMinAmount === undefined
      || Big(retryRequest.toMinAmount).lt(swapBuildRequest.toMinAmount!)) {
      reportErrorTransferResult({ error: 'Swap changed during price verification' }, updateCurrentSwap);
      return;
    }
    swapBuildRequest = retryRequest;
    wasRetried = true;
    buildResult = await callApi('swapBuildTransfer', accountId, enclaveToken, swapBuildRequest);
    if (buildResult && 'error' in buildResult && buildResult.error === URANUS_PRICE_DRIFT_ERROR) {
      setGlobal(updateCurrentSwap(getGlobal(), { state: SwapState.Initial, isLoading: undefined }));
      return; // At most one requote/rebuild. The next attempt requires the user.
    }
  }

  if (wasRetried && (selectCurrentAccountId(getGlobal()) !== accountId
    || getGlobal().currentSwap.swapId !== confirmedSwapId
    || getGlobal().currentSwap.state !== SwapState.Password
    || buildSwapBuildRequest(getGlobal()).to !== swapBuildRequest.to)) {
    reportErrorTransferResult({ error: 'Swap changed during price verification' }, updateCurrentSwap);
    return;
  }

  if (reportShortNativeFee(buildResult, swapBuildRequest)) {
    logDebugError('submitSwap:build', buildResult);
    return;
  }

  if (!handleTransferResult(buildResult, updateCurrentSwap)) {
    logDebugError('submitSwap:build', buildResult);
    return;
  }

  // `handleTransferResult` reset the loading state, but `swapSubmit` still runs before the slide changes -
  // keep it on so the confirm button doesn't flash the Back button
  setGlobal(updateCurrentSwap(getGlobal(), {
    isLoading: true,
    needsBatch: buildResult.needsBatch,
  }));

  const swapHistoryItem: ApiSwapHistoryItem = {
    id: buildResult.id,
    timestamp: Date.now(),
    status: 'pendingTrusted',
    from: swapBuildRequest.from,
    fromAddress: swapBuildRequest.fromAddress,
    fromAmount: swapBuildRequest.fromAmount,
    to: swapBuildRequest.to,
    toAmount: swapBuildRequest.toAmount!,
    networkFee: swapBuildRequest.networkFee!,
    swapFee: swapBuildRequest.swapFee!,
    ourFee: swapBuildRequest.ourFee,
    hashes: [],
    transactionIds: {},
  };

  const result = await callApi(
    'swapSubmit',
    buildResult.chain,
    selectCurrentAccountId(global)!,
    enclaveToken,
    buildResult.transfers,
    swapHistoryItem,
    swapBuildRequest.shouldTryDiesel,
    buildResult.transaction,
    buildResult.calls,
    buildResult.transactionRequest,
    buildResult.needsBatch,
  );

  if (isErrorTransferResult(result)) {
    logDebugError('submitSwap:result', result);

    if (!reportShortNativeFee(result, swapBuildRequest)) {
      reportErrorTransferResult(result, updateCurrentSwap);
    }

    return;
  }

  global = getGlobal();
  if (!result.mfaRequestHash) {
    global = updateLastSwapPair(global);
  }

  setGlobal(updateCurrentSwap(global, {
    isLoading: undefined,
    state: result.mfaRequestHash ? SwapState.ConfirmMfa : SwapState.Complete,
    activityId: result.activityId,
    swapId: result.swapId,
    mfaRequestHash: result.mfaRequestHash,
  }));
}));

addActionHandler('submitSwapCex', withEnclaveSessionRelease(async (global, actions, { enclaveToken }) => {
  if (!prepareTransfer(
    0 as never, // Swap isn't available for hardware accounts yet, so this argument value doesn't matter
    updateCurrentSwap,
  )) {
    return;
  }

  global = getGlobal();

  const currentAccountId = selectCurrentAccountId(global)!;
  const confirmedSwapId = global.currentSwap.swapId;
  const account = selectCurrentAccount(global);
  const tokenIn = global.swapTokenInfo.byTokenId[global.currentSwap.tokenInId!];
  const tokenOut = global.swapTokenInfo.byTokenId[global.currentSwap.tokenOutId!];
  const isFromWallet = !!account?.byChain[tokenIn.chain as ApiChain];
  const isToWallet = !!account?.byChain[tokenOut.chain as ApiChain];
  let toAddress: string;

  if (isToWallet) {
    toAddress = account.byChain[tokenOut.chain as ApiChain]!.address;
  } else {
    if (!global.currentSwap.toAddress) {
      // Should be set by the `SwapBlockchain` screen
      throw new Error('toAddress is not set');
    }
    toAddress = global.currentSwap.toAddress;
  }

  const {
    amountIn, amountOut, quotedAmountOut, inputSource, networkFee, realNetworkFee, swapFee, currentCexLabel,
    currentCexQuoteSlippage,
  } = global.currentSwap;
  const swapTransactionRequest: ApiSwapCexBuildRequest = {
    from: tokenIn.tokenId,
    to: tokenOut.tokenId,
    fromAmount: amountIn!,
    toAmount: quotedAmountOut ?? amountOut!,
    ...(currentCexQuoteSlippage !== undefined && { slippage: currentCexQuoteSlippage }),
    swapMode: inputSource === SwapInputSource.Out ? 'exact_out' : 'exact_in',
    networkFee: realNetworkFee ?? networkFee,
    swapFee,
    cexLabel: currentCexLabel,
    toAddress,
  };

  const isGaslessPreferred = selectIsGaslessPreferred(global);
  const dieselFeeCap = isFromWallet ? getCexDepositDieselFeeCap(global) : undefined;

  // An order is created on the exchange for good, so whatever can refuse the deposit has to speak before it
  if (dieselFeeCap !== undefined) {
    const depositCheck = await callApi('swapCexCheckGaslessDeposit', tokenIn.chain as ApiChain, {
      accountId: currentAccountId,
      amount: fromDecimal(amountIn!, tokenIn.decimals),
      tokenAddress: tokenIn.tokenAddress,
      ...(isGaslessPreferred && { isGaslessPreferred }),
    }, dieselFeeCap);

    if (isErrorTransferResult(depositCheck)) {
      setGlobal(clearIsPinAccepted(getGlobal()));
      reportErrorTransferResult(depositCheck, updateConfirmedSwap);
      return;
    }
  }

  const swapItem = await callApi('swapCexCreateTransaction', currentAccountId, enclaveToken, swapTransactionRequest);

  const swapItemError = (swapItem as { error?: unknown } | undefined)?.error;
  if (isErrorTransferResult(swapItem) && swapItemError === UNSUPPORTED_NEAR_INTENTS_MEMO_ERROR) {
    showUnsupportedNearIntentsMemoError(updateConfirmedSwap);
    return;
  }

  if (!handleTransferResult(swapItem, updateConfirmedSwap)) {
    return;
  }

  const memo = swapItem.swap.cex!.payinExtraId;

  if (shouldBlockUnsupportedNearIntentsMemo(swapItem.swap.cexLabel, tokenIn.chain, memo)) {
    logDebugError('submitSwapCex: unsupported Near Intents deposit memo', {
      cexLabel: swapItem.swap.cexLabel,
      chain: tokenIn.chain,
    });

    showUnsupportedNearIntentsMemoError(updateConfirmedSwap);
    return;
  }

  const canAutoSubmit = isFromWallet && canAutoSubmitCexDeposit(tokenIn.chain, memo);
  const isManualDepositRequired = isFromWallet && !canAutoSubmit;
  global = updateLastSwapPair(getGlobal());
  global = updateConfirmedSwap(global, {
    ...(canAutoSubmit
      ? { isLoading: true }
      : { state: SwapState.WaitTokens }),
    activityId: swapItem.activity.id,
    payinAddress: swapItem.swap.cex!.payinAddress,
    payoutAddress: swapItem.swap.cex!.payoutAddress,
    payinExtraId: memo,
    isManualDepositRequired,
  });
  setGlobal(global);

  if (canAutoSubmit) {
    const payload = memo ? { type: 'comment', text: memo } satisfies ApiTransferPayload : undefined;
    const transferOptions: ApiSubmitGasfullTransferOptions = {
      enclaveToken,
      accountId: currentAccountId,
      fee: fromDecimal(swapItem.swap.networkFee, getNativeToken(tokenIn.chain as ApiChain).decimals),
      amount: fromDecimal(swapItem.swap.fromAmount, tokenIn.decimals),
      toAddress: swapItem.swap.cex!.payinAddress,
      tokenAddress: tokenIn.tokenAddress,
      payload,
    };

    await pause(WAIT_FOR_CEX_DEPOSIT_ADDRESS);

    const transferResult = await callApi(
      'swapCexSubmit',
      tokenIn.chain as ApiChain,
      transferOptions,
      swapItem.swap.id,
      dieselFeeCap,
      ...(isGaslessPreferred ? [true] as const : []),
    );

    if (isErrorTransferResult(transferResult)) {
      reportErrorTransferResult(transferResult, updateConfirmedSwap);
      return;
    }

    global = getGlobal();
    if ('mfaRequestHash' in transferResult && transferResult.mfaRequestHash) {
      const isSwapClosed = selectCurrentAccountId(global) === currentAccountId
        && global.currentSwap.state === SwapState.None;
      if (!isCurrentSwap(global) && !isSwapClosed) return;

      setGlobal(updateCurrentSwap(global, {
        isLoading: undefined,
        state: SwapState.ConfirmMfa,
        swapId: 'swapId' in transferResult ? transferResult.swapId : swapItem.swap.id,
        mfaRequestHash: transferResult.mfaRequestHash,
      }));
    } else {
      setGlobal(updateConfirmedSwap(global, {
        isLoading: undefined,
        state: SwapState.Complete,
      }));
    }
  }

  function updateConfirmedSwap(current: GlobalState, update: Partial<GlobalState['currentSwap']>) {
    return isCurrentSwap(current) ? updateCurrentSwap(current, update) : current;
  }

  function isCurrentSwap(current: GlobalState) {
    return selectCurrentAccountId(current) === currentAccountId && current.currentSwap.swapId === confirmedSwapId;
  }
}));

/** The most the relayer may take in the token for the deposit, or nothing when the wallet pays the fee itself */
function getCexDepositDieselFeeCap(global: GlobalState) {
  const { tokenInId, dieselFee } = global.currentSwap;
  const tokenIn = global.swapTokenInfo.byTokenId[tokenInId!];
  const isGasless = shouldSwapBeGasless({
    ...global.currentSwap,
    swapType: selectSwapType(global),
    route: 'cex',
    nativeTokenInBalance: selectCurrentAccountTokenBalance(global, getNativeToken(tokenIn.chain as ApiChain).tokenId),
    isGaslessPreferred: selectIsGaslessPreferred(global),
  });

  return isGasless && dieselFee ? fromDecimal(dieselFee, tokenIn.decimals) : undefined;
}

function showUnsupportedNearIntentsMemoError(updateSwap: typeof updateCurrentSwap) {
  const global = clearIsPinAccepted(getGlobal());
  setGlobal(updateSwap(global, {
    state: SwapState.Initial,
    isLoading: undefined,
    errorType: SwapErrorType.UnexpectedError,
    payinAddress: undefined,
    payoutAddress: undefined,
    payinExtraId: undefined,
    isManualDepositRequired: undefined,
  }));
}

addActionHandler('updateSwapMfaRequestStatus', async (global) => {
  const { mfaRequestHash, swapId } = global.currentSwap;
  if (!mfaRequestHash || !swapId) return;

  const result = await callApi('fetchMfaRequest', mfaRequestHash);
  if (!result?.isConfirmed) return;

  const accountId = selectCurrentAccountId(getGlobal());
  if (!accountId) return;

  try {
    await callApi('confirmSwapMfaRequest', accountId, swapId, result.txHash);
  } catch (err) {
    logDebugError('updateSwapMfaRequestStatus:confirmSwapMfaRequest', err);
  }

  global = updateLastSwapPair(getGlobal());
  global = updateCurrentSwap(global, {
    state: SwapState.Complete,
    mfaRequestHash: undefined,
  });
  setGlobal(global);
});

addActionHandler('switchSwapTokens', (global) => {
  const {
    tokenInId, tokenOutId, amountIn, amountOut,
  } = global.currentSwap;

  global = updateCurrentSwap(global, {
    isMaxAmount: false,
    amountIn: amountOut,
    amountOut: amountIn,
    tokenInId: tokenOutId,
    tokenOutId: tokenInId,
    inputSource: SwapInputSource.In,
    maxAmountFromBackend: undefined,
  });
  setGlobal(global);
});

addActionHandler('setSwapTokenIn', (global, actions, { tokenId: newTokenInTokenId }) => {
  const {
    amountIn,
    amountOut,
    tokenInId,
    tokenOutId,
  } = global.currentSwap;
  const newTokenIn = global.swapTokenInfo.byTokenId[newTokenInTokenId];
  const adjustedAmountIn = amountIn ? roundDecimal(amountIn, newTokenIn.decimals) : amountIn;

  // Don't set the same token in both inputs
  const newTokenOutTokenId = newTokenInTokenId === tokenOutId ? tokenInId : tokenOutId;
  const newTokenOut = newTokenOutTokenId ? global.swapTokenInfo.byTokenId[newTokenOutTokenId] : undefined;
  const adjustedAmountOut = amountOut && newTokenOut ? roundDecimal(amountOut, newTokenOut.decimals) : amountOut;

  global = updateCurrentSwap(global, {
    amountIn: adjustedAmountIn === '0' ? undefined : adjustedAmountIn,
    amountOut: adjustedAmountOut === '0' ? undefined : adjustedAmountOut,
    tokenInId: newTokenInTokenId,
    tokenOutId: newTokenOutTokenId,
    maxAmountFromBackend: undefined,
  });
  if (global.currentSwap.tradeDirection === 'buy') {
    global = updateTradeCounterToken(global, 'buy', newTokenInTokenId);
  }
  setGlobal(global);
});

addActionHandler('setSwapTokenOut', (global, actions, { tokenId: newTokenOutTokenId }) => {
  const {
    amountIn,
    amountOut,
    tokenInId,
    tokenOutId,
  } = global.currentSwap;
  const newTokenOut = global.swapTokenInfo.byTokenId[newTokenOutTokenId];
  const adjustedAmountOut = amountOut ? roundDecimal(amountOut, newTokenOut.decimals) : amountOut;

  // Don't set the same token in both inputs
  const newTokenInTokenId = newTokenOutTokenId === tokenInId ? tokenOutId : tokenInId;
  const newTokenIn = newTokenInTokenId ? global.swapTokenInfo.byTokenId[newTokenInTokenId] : undefined;
  const adjustedAmountIn = amountIn && newTokenIn ? roundDecimal(amountIn, newTokenIn.decimals) : amountIn;

  global = updateCurrentSwap(global, {
    amountOut: adjustedAmountOut === '0' ? undefined : adjustedAmountOut,
    amountIn: adjustedAmountIn === '0' ? undefined : adjustedAmountIn,
    tokenOutId: newTokenOutTokenId,
    tokenInId: newTokenInTokenId,
    maxAmountFromBackend: undefined,
  });
  if (global.currentSwap.tradeDirection === 'sell') {
    global = updateTradeCounterToken(global, 'sell', newTokenOutTokenId);
  }
  setGlobal(global);
});

addActionHandler('setSwapAmountIn', (global, actions, { amount, isMaxAmount = false }) => {
  global = updateCurrentSwap(global, {
    amountIn: amount,
    isMaxAmount,
    inputSource: SwapInputSource.In,
  });
  setGlobal(global);
});

addActionHandler('setSwapAmountOut', (global, actions, { amount }) => {
  global = updateCurrentSwap(global, {
    amountOut: amount,
    isMaxAmount: false,
    inputSource: SwapInputSource.Out,
  });
  setGlobal(global);
});

addActionHandler('setSlippage', (global, actions, { slippage }) => {
  return updateCurrentSwap(global, { slippage });
});

addActionHandler('estimateSwap', async () => {
  await estimateSwapConcurrently(async (global, shouldStop) => {
    const { tokenInId, tokenOutId } = global.currentSwap;
    const accountChains = selectCurrentAccount(global)?.byChain ?? {};

    if (tokenInId && tokenOutId && !isSwapPairInAccountScope(tokenInId, tokenOutId, accountChains)) {
      return {
        ...getSwapEstimateResetParams(global),
        errorType: SwapErrorType.InvalidPair,
      };
    }

    if (!isSwapFormFilled(global)) {
      return getSwapEstimateResetParams(global);
    }

    const result = await estimateSwap(global, shouldStop);

    return typeof result === 'object' ? { ...result, pairCheck: undefined } : result;
  });

  // The estimate has answered for the pair, so a later answer to the opening does not count
  if (!getGlobal().currentSwap.pairCheck) openedPairCheck = undefined;
});

export async function estimateSwap(global: GlobalState, shouldStop: () => boolean): Promise<SwapEstimateResult> {
  const tokenIn = global.swapTokenInfo.byTokenId[global.currentSwap.tokenInId!];
  const tokenOut = global.swapTokenInfo.byTokenId[global.currentSwap.tokenOutId!];

  const swapType = selectSwapType(global);
  const isOnChain = swapType === SwapType.OnChain;
  const canUseBackendDexRoute = isOnChain || swapType === SwapType.CrosschainInsideWallet;

  // A pair already quoted as a route has no quote of its own, so a refetch asks for the route alone. The quote is
  // dropped once the pair changes, and a pair the route no longer serves is asked for again as a pair.
  const isQuotedAsRoute = canUseBackendDexRoute && Boolean(global.currentSwap.swapRoute);
  // Why no route serves the pair, for a tester, shown with the pair's own refusal
  let routeDebugSummary: string | undefined;
  if (isQuotedAsRoute) {
    const routeEstimate = await estimateSwapRoute(global, shouldStop, true);
    if (routeEstimate.result !== undefined || shouldStop()) return routeEstimate.result;
    routeDebugSummary = routeEstimate.unservedDebugSummary;
    global = getGlobal();
  }

  const from = tokenIn.tokenId;
  const to = tokenOut.tokenId;

  let estimateRequest: ApiSwapEstimateRequest;
  let shouldTryDiesel: boolean | undefined;
  let isFromAmountMax: boolean | undefined;
  let toncoinBalance: bigint | undefined;

  if (canUseBackendDexRoute) {
    const account = selectCurrentAccount(global)!;
    const chain = tokenIn.chain as ApiChain;
    const address = account.byChain[chain]!.address;
    const nativeTokenIn = getNativeToken(chain);
    const { fromAmount, isFromAmountMax: isMax } = processNativeMaxSwap(global);

    isFromAmountMax = isMax;

    const toAmount = global.currentSwap.amountOut ?? '0';
    const estimateAmount = global.currentSwap.inputSource === SwapInputSource.In ? { fromAmount } : { toAmount };

    const nativeBalance = selectCurrentAccountTokenBalance(global, nativeTokenIn.tokenId);
    const isNativeFeeShort = nativeBalance
      < fromDecimal(global.currentSwap.networkFee ?? '0', nativeTokenIn.decimals);

    if (chain === 'ton') {
      toncoinBalance = nativeBalance;
      shouldTryDiesel = isNativeFeeShort;
    } else if (getEvmChains().includes(chain)) {
      shouldTryDiesel = isNativeFeeShort;
    }

    // Same-chain quotes race DEX and CEX. CEX needs the payout address; the provider is left unset so the
    // backend can pick the winner. Exact-out is priced by DEX alone.
    estimateRequest = {
      ...estimateAmount,
      from,
      to,
      slippage: global.currentSwap.slippage,
      fromAddress: address,
      toAddress: getIsSupportedChain(tokenOut.chain)
        ? account.byChain[tokenOut.chain]?.address
        : global.currentSwap.toAddress,
      shouldTryDiesel,
      isFromAmountMax,
      toncoinBalance: toncoinBalance !== undefined
        ? toDecimal(toncoinBalance ?? 0n, TONCOIN.decimals)
        : undefined,
    };
  } else {
    const account = selectCurrentAccount(global);
    const fromAddress = getIsSupportedChain(tokenIn.chain)
      ? account?.byChain[tokenIn.chain]?.address
      : undefined;
    const toAddress = getIsSupportedChain(tokenOut.chain)
      ? account?.byChain[tokenOut.chain]?.address ?? global.currentSwap.toAddress
      : global.currentSwap.toAddress;
    const shouldForceChangelly = swapType === SwapType.CrosschainToWallet && !fromAddress;

    estimateRequest = {
      fromAmount: global.currentSwap.amountIn ?? '0',
      from,
      to,
      fromAddress,
      toAddress,
      cexLabel: shouldForceChangelly ? 'changelly' : global.currentSwap.currentCexLabel,
    };
  }

  if (swapType !== SwapType.CrosschainToWallet && estimateRequest.fromAddress && getIsSupportedChain(tokenIn.chain)) {
    const { tokenId, decimals } = getNativeToken(tokenIn.chain);
    const balance = selectCurrentAccountState(global)?.balances?.byTokenId[tokenId];
    if (balance !== undefined) estimateRequest.nativeBalance = toDecimal(balance, decimals);
  }

  estimateRequest.langCode = global.settings.langCode;
  const estimate = await callApi('swapEstimate', selectCurrentAccountId(global)!, estimateRequest);

  if (shouldStop()) return undefined;

  global = getGlobal();

  if (!estimate || 'error' in estimate) {
    if (estimate?.error.includes('requests limit')) {
      return 'rateLimited';
    }

    const errorText = estimate?.error;
    // A refusal worded in a way the map does not know still means the backend has no quote; only a failed call is
    // unexpected.
    const errorType = errorText === undefined
      ? SwapErrorType.UnexpectedError
      : SERVER_ERRORS_MAP[errorText as keyof typeof SERVER_ERRORS_MAP] ?? SwapErrorType.QuoteUnavailable;

    // A pair no provider quotes may still be quoted as a route through native coins
    if (errorType === SwapErrorType.InvalidPair && canUseBackendDexRoute && !isQuotedAsRoute) {
      const routeEstimate = await estimateSwapRoute(global, shouldStop);
      if (routeEstimate.result !== undefined || shouldStop()) return routeEstimate.result;
      routeDebugSummary = routeEstimate.unservedDebugSummary;
      global = getGlobal();
    }

    logDebugError('estimateSwap', errorText, estimate);

    const pairDebugSummary = estimate && 'debug' in estimate ? estimate.debug?.summary : undefined;
    return {
      ...getSwapEstimateResetParams(global),
      // Keep the fee that enabled diesel; otherwise the next poll falls back to gasfull and oscillates.
      ...(shouldTryDiesel ? { networkFee: global.currentSwap.networkFee } : undefined),
      errorType,
      swapHint: estimate && 'hint' in estimate ? getUsableSwapHint(global, estimate.hint) : undefined,
      estimateDebugSummary: [pairDebugSummary, routeDebugSummary].filter(Boolean).join('\n\n') || undefined,
    };
  }

  const { hint } = estimate;
  const swapQuoteHint = hint?.type === 'oneToOneOffer' || hint?.type === 'oneToOneUnavailable'
    || hint?.type === 'oneToOne' || hint?.type === 'betterRate' || hint?.type === 'betterRateMinimum'
    ? hint : undefined;

  if (estimate.route === 'dex') {
    if (!canUseBackendDexRoute) {
      logDebugError('estimateSwap', 'Unexpected DEX estimate response', estimate);

      return {
        ...getSwapEstimateResetParams(global),
        errorType: SwapErrorType.UnexpectedError,
        estimateDebugSummary: estimate.debug?.summary,
      };
    }

    const dexEstimate = estimate;
    const errorType = dexEstimate.toAmount === '0' && shouldTryDiesel
      ? SwapErrorType.NotEnoughForFee
      : undefined;

    const estimates = buildSwapEstimates(dexEstimate);
    const currentEstimate = chooseSwapEstimate(global, estimates, dexEstimate.dexLabel);

    return {
      ...getSwapEstimateResetParams(global),
      ...(global.currentSwap.inputSource === SwapInputSource.In
        ? { amountOut: currentEstimate.toAmount }
        : { amountIn: currentEstimate.fromAmount }
      ),
      quotedAmountOut: currentEstimate.toAmount,
      ...(isFromAmountMax ? {
        amountIn: leaveGaslessDieselReserve(
          currentEstimate.fromAmount,
          dexEstimate.dieselStatus,
          currentEstimate.dieselFee,
          tokenIn.decimals,
          tokenIn.tokenId,
        ),
        maxAmountFromBackend: currentEstimate.fromAmount,
      } : undefined),
      amountOutMin: currentEstimate.toMinAmount,
      ...splitRateGap(currentEstimate.impact, currentEstimate.isRateAboveMarket),
      dexRouterLabel: dexEstimate.dexRouterLabel || undefined,
      needsBatch: dexEstimate.needsBatch,
      errorType,
      dieselStatus: dexEstimate.dieselStatus,
      dexLabel: currentEstimate.dexLabel,
      routes: currentEstimate.routes,
      networkFee: currentEstimate.networkFee,
      realNetworkFee: currentEstimate.realNetworkFee,
      swapFee: currentEstimate.swapFee,
      swapFeePercent: currentEstimate.swapFeePercent,
      ourFee: currentEstimate.ourFee,
      ourFeePercent: dexEstimate.ourFeePercent,
      dieselFee: currentEstimate.dieselFee,
      route: 'dex',
      swapQuoteHint,
      estimateDebugSummary: estimate.debug?.summary,
    };
  }

  if (estimate.route === 'cex') {
    const cexEstimate: ApiSwapCexEstimateResponse = estimate;
    const fromAmount = global.currentSwap.amountIn ?? '0';

    let networkFee: string | undefined;
    let realNetworkFee: string | undefined;
    let dieselStatus: DieselStatus = 'not-available';
    let dieselFee: string | undefined;
    let amountIn = cexEstimate.fromAmount;
    let isNetworkFeeUnknown = false;

    if (swapType !== SwapType.CrosschainToWallet) {
      if (!getIsSupportedChain(tokenIn.chain)) {
        throw new Error(`Unexpected chain ${tokenIn.chain}`);
      }

      const tokenInBalance = selectCurrentAccountTokenBalance(global, tokenIn.tokenId);
      const draftAmount = getIsNativeToken(tokenIn.tokenId)
        ? global.currentSwap.isMaxAmount ? tokenInBalance : fromDecimal(fromAmount, tokenIn.decimals)
        : undefined;

      const txDraft = await callApi('checkTransactionDraft', tokenIn.chain, {
        accountId: selectCurrentAccountId(global)!,
        toAddress: getChainConfig(tokenIn.chain).feeCheckAddress,
        tokenAddress: tokenIn.tokenAddress,
        amount: draftAmount,
      });

      if (txDraft) {
        ({ networkFee, realNetworkFee } = convertTransferFeesToSwapFees(txDraft, tokenIn.chain));
      }

      // An unpriced transfer may exceed the wallet's gas and would only fail at submit, so the button is blocked here.
      isNetworkFeeUnknown = networkFee === undefined;

      const nativeTokenIn = getNativeToken(tokenIn.chain);
      const isNativeFeeShort = networkFee !== undefined
        && selectCurrentAccountTokenBalance(global, nativeTokenIn.tokenId)
        < fromDecimal(networkFee, nativeTokenIn.decimals);
      const isGaslessPreferred = selectIsGaslessPreferred(global);

      if ((isNativeFeeShort || isGaslessPreferred) && canCexDepositBeGasless(tokenIn.tokenId)) {
        const diesel = await callApi('swapCexEstimateGaslessDeposit', tokenIn.chain, {
          accountId: selectCurrentAccountId(global)!,
          tokenAddress: tokenIn.tokenAddress,
          // The relayer charges a share of the amount it moves, and the whole balance bounds what Max can deposit
          amount: global.currentSwap.isMaxAmount ? tokenInBalance : fromDecimal(fromAmount, tokenIn.decimals),
          ...(isGaslessPreferred && { isGaslessPreferred }),
        });

        if (diesel) {
          dieselStatus = diesel.status;
          dieselFee = toDecimal(diesel.feeCap, tokenIn.decimals);
        }
      }

      // Auto-adjust amountIn for crosschain swaps when fee becomes known
      if (global.currentSwap.isMaxAmount && networkFee && getIsNativeToken(tokenIn.tokenId)) {
        const tokenBalance = selectCurrentAccountTokenBalance(global, tokenIn.tokenId);
        const amountInBigint = tokenBalance - fromDecimal(networkFee, tokenIn.decimals);

        amountIn = toDecimal(amountInBigint, tokenIn.decimals);
      }

      // The relayer takes its fee in the token on top of the deposit, which must match the exchange order
      if (global.currentSwap.isMaxAmount && dieselFee) {
        const amountInBigint = bigintMax(tokenInBalance - fromDecimal(dieselFee, tokenIn.decimals), 0n);

        amountIn = toDecimal(amountInBigint, tokenIn.decimals);
      }
    }

    return {
      ...getSwapEstimateResetParams(global),
      amountOut: cexEstimate.toAmount === '0' ? undefined : cexEstimate.toAmount,
      amountIn,
      limits: {
        fromMin: cexEstimate.fromMin,
        fromMax: cexEstimate.fromMax,
      },
      currentCexLabel: cexEstimate.cexLabel,
      currentCexQuoteSlippage: estimateRequest.slippage,
      currentCexProviderName: cexEstimate.providerName,
      currentCexTermsOfUseUrl: cexEstimate.termsOfUseUrl,
      currentCexPrivacyPolicyUrl: cexEstimate.privacyPolicyUrl,
      currentCexAmlKycPolicyUrl: cexEstimate.amlKycPolicyUrl,
      swapFee: cexEstimate.swapFee,
      networkFee,
      realNetworkFee,
      ourFee: cexEstimate.ourFee ?? '0',
      ourFeePercent: cexEstimate.ourFeePercent ?? 0,
      dieselStatus,
      dieselFee,
      amountOutMin: cexEstimate.toAmount,
      route: 'cex',
      swapQuoteHint,
      errorType: Big(fromAmount).lt(cexEstimate.fromMin)
        ? SwapErrorType.ChangellyMinSwap
        : Big(fromAmount).gt(cexEstimate.fromMax)
          ? SwapErrorType.ChangellyMaxSwap
          : isNetworkFeeUnknown
            ? SwapErrorType.UnexpectedError
            : undefined,
      estimateDebugSummary: estimate.debug?.summary,
    };
  }

  logDebugError('estimateSwap', 'Unexpected estimate response route', estimate);

  return {
    ...getSwapEstimateResetParams(global),
    errorType: SwapErrorType.UnexpectedError,
  };
}

addActionHandler('setSwapScreen', (global, actions, { state }) => {
  if (state === SwapState.Initial) {
    global = updateCurrentSwap(global, { swapId: generateUniqueId() });
  }
  global = updateCurrentSwap(global, { state });
  setGlobal(global);
});

addActionHandler('clearSwapError', (global) => {
  global = updateCurrentSwap(global, { error: undefined, swapHint: undefined });
  setGlobal(global);
});

addActionHandler('setSwapCexAddress', (global, actions, { toAddress }) => {
  global = updateCurrentSwap(global, { toAddress });
  setGlobal(global);
});

addActionHandler('updatePendingSwaps', async (global, actions, payload) => {
  const accountId = selectCurrentAccountId(global);
  if (!accountId) return;

  await runActivityUpdateInOrder(accountId, async () => {
    global = getGlobal();
    if (selectCurrentAccountId(global) !== accountId) return;

    const { activities } = selectAccountState(global, accountId) ?? {};
    // The transport pushes swap rows. A standalone Futures deposit is tracked on its outgoing transfer.
    const hasTransport = selectIsTransportEnabled(global);
    const pendingSwaps = hasTransport ? [] : selectPendingBackendSwapActivities(global, accountId);
    // The history of an account without a TON wallet has only the swaps the backend finds by its other addresses
    const chain = selectAccount(global, accountId)?.byChain.ton ? 'ton' as const : undefined;
    const items = hasTransport || !activities ? [] : getPolledBackendSwapIds(activities, pendingSwaps)
      .map((id) => ({ id, chain }));
    const context = getPendingSwapsContext(activities, items.length > 0, pendingSwaps, payload?.contextActivities);
    if (!items.length && !context.some(getPendingBalanceDeposit)) return;

    await refreshSwaps(accountId, items, context, payload?.forceProviderRefresh);
  });
});

/**
 * Reads the swaps of a route's hops the store does not hold, into the store. The rows of the hops stay hidden while the
 * route shows as one swap, and only its details look at them.
 */
addActionHandler('fetchSwapRouteHops', async (global, actions, { id }) => {
  const accountId = selectCurrentAccountId(global);
  if (!accountId) return;

  await runActivityUpdateInOrder(accountId, async () => {
    global = getGlobal();
    const { activities } = selectAccountState(global, accountId) ?? {};
    const activity = activities?.byId[id];
    if (activity?.kind !== 'swap' || !activity.route) return;

    await refreshUnheldRouteHops(global, accountId, [activity.route]);
  });
});

/** Reads the swaps the routes name and the store does not hold */
async function refreshUnheldRouteHops(global: GlobalState, accountId: string, routes: ApiSwapRouteSummary[]) {
  const { activities } = selectAccountState(global, accountId) ?? {};
  if (!activities) return;

  const chain = selectAccount(global, accountId)?.byChain.ton ? 'ton' as const : undefined;
  const swapIds = unique(routes.flatMap(({ hops }) => hops.flatMap(({ swapId }) => swapId ?? [])));
  const items = swapIds.flatMap((id) => (selectSwapByBackendId(activities, id) ? [] : [{ id, chain }]));
  if (!items.length) return;

  await refreshSwaps(accountId, items, selectCexSwapRefreshContextActivities(activities, []), undefined, true);
}

/**
 * Reads the swaps as the backend has them now and applies what is new, in the queue of the activity updates. A route
 * that comes stopped may name a hop made since the last read. Its swap shows as a row of its own from then on, and no
 * later read asks for it, as the route is followed no more, so it is read at once (`isOfRouteHops` is that read).
 */
async function refreshSwaps(
  accountId: string,
  items: { id: string; chain?: ApiChain }[],
  context: ApiActivity[],
  forceProviderRefresh?: boolean,
  isOfRouteHops?: boolean,
) {
  const result = await callApi('fetchSwaps', accountId, items, context, { forceProviderRefresh });
  const patch = result?.patch;
  if (!patch || (!patch.upsert.length && !patch.removeIds.length)) return;

  let global = getGlobal();
  if (selectCurrentAccountId(global) !== accountId) return;

  // The SDK patch is authoritative for both stored rows and their explicit visibility.
  global = applyActivitiesPatch(global, accountId, patch);
  global = replaceCurrentSwapId(global, patch.replacedIds);
  global = replaceCurrentActivityId(global, accountId, patch.replacedIds);

  setGlobal(global);

  if (isOfRouteHops) return;

  const stoppedRoutes = patch.upsert.flatMap((activity) => (
    activity.kind === 'swap' && activity.route?.state === 'stopped' ? [activity.route] : []
  ));
  if (stoppedRoutes.length) await refreshUnheldRouteHops(global, accountId, stoppedRoutes);
}

/** The rows `fetchSwaps` reads: those of the polled swaps, or with no swap to poll, the Futures deposits */
function getPendingSwapsContext(
  activities: AccountState['activities'],
  hasItems: boolean,
  pendingSwaps: ApiActivity[],
  contextActivities?: ApiActivity[],
) {
  if (!activities) return [];
  if (!hasItems) return Object.values(activities.byId).filter((row) => row.extra?.perpsDeposit);

  return selectCexSwapRefreshContextActivities(activities, pendingSwaps, contextActivities);
}

function convertTransferFeesToSwapFees(
  txDraft: Pick<ApiCheckTransactionDraftResult, 'explainedFee'>,
  chain: ApiChain,
) {
  const nativeToken = getNativeToken(chain);
  let networkFee: string | undefined;
  let realNetworkFee: string | undefined;

  const fullFee = txDraft?.explainedFee?.fullFee?.nativeSum;
  const realFee = txDraft?.explainedFee?.realFee?.nativeSum;

  if (fullFee !== undefined) {
    networkFee = toDecimal(fullFee, nativeToken.decimals);
  }
  if (realFee !== undefined) {
    realNetworkFee = toDecimal(realFee, nativeToken.decimals);
  }

  return { networkFee, realNetworkFee };
}

export type SwapEstimateResult = Partial<GlobalState['currentSwap']> | 'rateLimited' | undefined;

/** A route's estimate; with no `result`, `unservedDebugSummary` tells a tester why no route serves the pair */
interface SwapRouteEstimateResult {
  result: SwapEstimateResult;
  unservedDebugSummary?: string;
}

/**
 * Quotes a pair no provider quotes as a route through native coins. Undefined when there is no such route, so the
 * caller keeps the pair's own refusal. The form then shows the whole route, with the fees of its first hop. A refetch
 * of a route the form shows keeps it when the call fails or answers an error that tells nothing of the route
 * (`isRouteShown`), as for a rate limit, and asks again: only the backend's refusal of the route lets the pair be
 * quoted on its own, and a refusal such as too small an amount is shown as the form's error. The backend's diagnostics
 * of the search, given to a tester wallet alone, are shown as a pair's estimate shows its own
 */
async function estimateSwapRoute(
  global: GlobalState, shouldStop: () => boolean, isRouteShown = false,
): Promise<SwapRouteEstimateResult> {
  const { amountIn, inputSource, isMaxAmount, slippage } = global.currentSwap;
  const tokenIn = selectCurrentSwapTokenIn(global);
  const tokenOut = selectCurrentSwapTokenOut(global);
  const accountId = selectCurrentAccountId(global);

  if (
    !tokenIn || !tokenOut || !accountId || !amountIn
    // A route is quoted by its input, and the most of a native coin depends on the first hop's fee
    || inputSource !== SwapInputSource.In
    || (isMaxAmount && getIsNativeToken(tokenIn.tokenId))
    || !getIsSupportedChain(tokenIn.chain)
    || !getIsSupportedChain(tokenOut.chain)
  ) {
    return { result: undefined };
  }

  const quote = await callApi('swapRouteEstimate', accountId, {
    from: tokenIn.tokenId, to: tokenOut.tokenId, fromAmount: amountIn, slippage,
    nativeBalances: selectNativeBalances(global),
  });
  if (shouldStop()) return { result: undefined };
  if (!quote) return { result: isRouteShown ? 'rateLimited' : undefined };

  if ('error' in quote) {
    if (quote.error.includes('requests limit')) return { result: 'rateLimited' };
    const errorType = SERVER_ERRORS_MAP[quote.error as keyof typeof SERVER_ERRORS_MAP]
      ?? SwapErrorType.QuoteUnavailable;
    if (errorType === SwapErrorType.InvalidPair) {
      return { result: undefined, unservedDebugSummary: quote.debug?.summary };
    }
    if (isRouteShown && TRANSIENT_ROUTE_ERRORS.has(errorType)) return { result: 'rateLimited' };
    logDebugError('estimateSwapRoute', quote.error);
    return {
      result: { ...getSwapEstimateResetParams(getGlobal()), errorType, estimateDebugSummary: quote.debug?.summary },
    };
  }

  // The diagnostics are shown, not kept with the quote the swap starts from
  const { debug, ...routeQuote } = quote;

  const { estimate: firstHop } = routeQuote.hops[0];
  // The user accepts the terms of an exchange a hop goes through, as of any swap on it
  const cexHop = routeQuote.hops.find(({ estimate }) => estimate.route === 'cex')?.estimate;
  // The wallet pays only the first hop's fee up front: a later hop on the same chain pays from what the first delivers.
  // An exchange deposit is priced by the wallet's own transfer, as a direct exchange swap is, and a check that could not
  // price it leaves the fee unknown rather than the route's estimate
  let networkFee = firstHop.route === 'dex' ? firstHop.networkFee : undefined;
  let realNetworkFee = firstHop.route === 'dex' ? firstHop.realNetworkFee : undefined;
  if (firstHop.route === 'cex') {
    const txDraft = await callApi('checkTransactionDraft', tokenIn.chain, {
      accountId,
      toAddress: getChainConfig(tokenIn.chain).feeCheckAddress,
      tokenAddress: tokenIn.tokenAddress,
      amount: getIsNativeToken(tokenIn.tokenId) ? fromDecimal(amountIn, tokenIn.decimals) : undefined,
    });
    if (shouldStop()) return { result: undefined };
    if (txDraft) ({ networkFee, realNetworkFee } = convertTransferFeesToSwapFees(txDraft, tokenIn.chain));
  }

  const result: SwapEstimateResult = {
    ...getSwapEstimateResetParams(getGlobal()),
    amountOut: routeQuote.toAmount,
    quotedAmountOut: routeQuote.toAmount,
    amountOutMin: routeQuote.toMinAmount,
    ...splitRateGap(routeQuote.impact, routeQuote.isRateAboveMarket),
    route: firstHop.route,
    dieselStatus: 'not-available',
    networkFee,
    realNetworkFee,
    swapFee: firstHop.swapFee,
    swapFeePercent: firstHop.route === 'dex' ? firstHop.swapFeePercent : undefined,
    ourFee: firstHop.ourFee ?? '0',
    ourFeePercent: firstHop.ourFeePercent ?? 0,
    ...(cexHop?.route === 'cex' && {
      currentCexLabel: cexHop.cexLabel,
      currentCexProviderName: cexHop.providerName,
      currentCexTermsOfUseUrl: cexHop.termsOfUseUrl,
      currentCexPrivacyPolicyUrl: cexHop.privacyPolicyUrl,
      currentCexAmlKycPolicyUrl: cexHop.amlKycPolicyUrl,
    }),
    // An unpriced first hop may cost more gas than the wallet has, which would show only once the route runs
    errorType: networkFee === undefined ? SwapErrorType.UnexpectedError : undefined,
    estimateDebugSummary: debug?.summary,
    swapRoute: firstHop.route === 'cex' && networkFee !== undefined
      ? withDepositFee(routeQuote, tokenIn.chain, networkFee)
      : routeQuote,
  };
  return { result };
}

/**
 * The route with the fee of an exchange deposit its first hop makes, which the wallet prices itself, among the fees by
 * chain the confirmation shows: the backend counts there only the fees of DEX hops
 */
function withDepositFee(quote: ApiSwapRouteQuote, chain: ApiChain, fee: string): ApiSwapRouteQuote {
  const chainFee = quote.networkFeeByChain[chain];
  return {
    ...quote,
    networkFeeByChain: { ...quote.networkFeeByChain, [chain]: Big(chainFee ?? 0).plus(fee).toString() },
  };
}

/** The account's native coins by chain, decimal, of the chains whose balances are known */
function selectNativeBalances(global: GlobalState) {
  const byChain = selectCurrentAccount(global)?.byChain ?? {};
  const byTokenId = selectCurrentAccountState(global)?.balances?.byTokenId;
  const balances: Partial<Record<ApiChain, string>> = {};

  for (const chain of Object.keys(byChain) as ApiChain[]) {
    if (!getIsSupportedChain(chain)) continue;
    const { tokenId, decimals } = getNativeToken(chain);
    const balance = byTokenId?.[tokenId];
    if (balance !== undefined) balances[chain] = toDecimal(balance, decimals);
  }

  return balances;
}

/**
 * Starts the route the form shows. The SDK keeps the authorization for the hops that follow the first, so the session
 * is not released here; progress shows on the operation's banner.
 */
addActionHandler('submitSwapRoute', async (global, actions, { enclaveToken }) => {
  const { swapRoute } = global.currentSwap;
  const accountId = selectCurrentAccountId(global);
  if (!swapRoute || !accountId) {
    actions.releaseEnclaveSession({ enclaveToken });
    return;
  }

  // The user may close the form and open another swap while the route starts, whose draft its answer must leave alone
  const isFormIntact = () => {
    const current = getGlobal();
    return selectCurrentAccountId(current) === accountId
      && current.currentSwap.swapRoute?.routeId === swapRoute.routeId;
  };

  holdEnclaveSession(enclaveToken);
  setGlobal(updateCurrentSwap(global, { isLoading: true, error: undefined }));
  try {
    await callApiWithThrow('swapRouteStart', accountId, enclaveToken, swapRoute);
  } catch (err) {
    if (dropEnclaveSessionHold(enclaveToken)) actions.releaseEnclaveSession({ enclaveToken });
    if (!isFormIntact()) return;
    setGlobal(updateCurrentSwap(getGlobal(), {
      isLoading: undefined, error: err instanceof Error ? err.message : String(err),
    }));
    return;
  }

  dropEnclaveSessionHold(enclaveToken);
  if (!isFormIntact()) return;
  setGlobal(updateLastSwapPair(updateCurrentSwap(getGlobal(), { isLoading: undefined })));
  actions.cancelSwap({ shouldReset: true });
});

/** Opens how a swap route goes, as a tap on its banner asks */
addActionHandler('openSwapRoute', async (global, actions, { operationId, accountId }) => {
  const operation = selectAccountState(global, accountId)?.operations?.find(({ id }) => id === operationId);
  if (operation?.kind !== 'swapRoute' || !await switchToRouteAccount(global, accountId)) return;
  setGlobal(updateCurrentSwap(getGlobal(), {
    state: SwapState.RouteProgress,
    routeOperationId: operationId,
    isLoading: undefined,
    error: undefined,
  }));
});

/**
 * Opens the authorization of the steps a route has left, as its banner asks once the SDK holds no authorization: the
 * hops of a swap route, or the swap, the deposit and the order of a Futures route order
 */
addActionHandler('startSwapRouteFinish', async (global, actions, { operationId, accountId }) => {
  const operation = selectAccountState(global, accountId)?.operations?.find(({ id }) => id === operationId);
  if ((operation?.kind !== 'swapRoute' && operation?.kind !== 'futuresRouteOrder')
    || !await switchToRouteAccount(global, accountId)) return;
  setGlobal(updateCurrentSwap(getGlobal(), {
    state: SwapState.RouteFinish,
    routeOperationId: operationId,
    routeHopsLeft: operation.steps.filter(({ state }) => state !== 'done').length,
    isLoading: undefined,
    error: undefined,
  }));
});

/**
 * Makes the route's wallet the open one. False when the switch failed or a later one took its place, as the screen of
 * the route would then open over another wallet.
 */
async function switchToRouteAccount(global: GlobalState, accountId: string) {
  if (selectCurrentAccountId(global) === accountId) return true;
  const switchId = await switchAccount(global, accountId);
  return getIsAccountSwitchCurrent(switchId) && selectCurrentAccountId(getGlobal()) === accountId;
}

addActionHandler('finishSwapRoute', async (global, actions, { enclaveToken }) => {
  const { routeOperationId } = global.currentSwap;
  if (!routeOperationId) {
    actions.releaseEnclaveSession({ enclaveToken });
    return;
  }
  // As for a start: a form the user moved on from meanwhile is left as it is
  const isFormIntact = () => getGlobal().currentSwap.routeOperationId === routeOperationId;

  holdEnclaveSession(enclaveToken);
  setGlobal(updateCurrentSwap(global, { isLoading: true, error: undefined }));
  try {
    await callApiWithThrow('operationsResume', routeOperationId, enclaveToken);
  } catch (err) {
    if (dropEnclaveSessionHold(enclaveToken)) actions.releaseEnclaveSession({ enclaveToken });
    if (!isFormIntact()) return;
    setGlobal(updateCurrentSwap(getGlobal(), {
      isLoading: undefined, error: err instanceof Error ? err.message : String(err),
    }));
    return;
  }

  // The SDK keeps the authorization for the hops that are left
  dropEnclaveSessionHold(enclaveToken);
  if (!isFormIntact()) return;
  actions.cancelSwap({ shouldReset: true });
});

let isEstimatingSwap = false;

/**
 * A boilerplate of swap estimation, ensuring consistent behavior in concurrent usage scenarios.
 * This function is expected to be called periodically, and you may call it as often as you like.
 *
 * You may call the `shouldStop` function to check whether it makes sense to continue estimating (because the result
 * is likely to be ignored). If `shouldStop` returns true, `estimate` may return any value (it will be ignored).
 */
export async function estimateSwapConcurrently(
  estimate: (
    global: GlobalState,
    shouldStop: () => boolean,
  ) => SwapEstimateResult | Promise<SwapEstimateResult>,
) {
  const initialGlobal = getGlobal();

  if (shouldAvoidSwapEstimation(initialGlobal)) return;

  // There should be only 1 swap estimation at a time. A timer in SwapInitial will trigger another estimation attempt.
  if (isEstimatingSwap) {
    return;
  }

  try {
    isEstimatingSwap = true;

    const isEstimateInputIntact = isSwapEstimateInputEqual.bind(undefined, initialGlobal);

    const swapUpdate = await estimate(initialGlobal, () => {
      const currentGlobal = getGlobal();
      return shouldAvoidSwapEstimation(currentGlobal) || !isEstimateInputIntact(currentGlobal);
    });

    const finalGlobal = getGlobal();

    // If the dependencies were changed during the estimation, the estimation result should be ignored and the loading
    // indicator should stay (in order to avoid showing the outdated fee). A timer in SwapInitial will trigger another
    // estimation attempt to get the up-to-date fee.
    if (!isEstimateInputIntact(finalGlobal)) {
      return;
    }

    // If the swap estimation request has been rate-limited, we should keep showing the loading indicator
    if (swapUpdate === 'rateLimited') {
      return;
    }

    setGlobal(updateCurrentSwap(finalGlobal, {
      isEstimating: false,
      ...(shouldAvoidSwapEstimation(finalGlobal) ? undefined : swapUpdate),
    }));
  } finally {
    isEstimatingSwap = false;
  }
}

function chooseSwapEstimate(
  global: GlobalState,
  newEstimates: ApiSwapEstimateVariant[],
  proposedBestDexLabel: ApiSwapDexEstimateResponse['dexLabel'],
) {
  if (newEstimates.length === 0) {
    throw new Error('Unexpected empty `newEstimates` array');
  }

  const { tokenInId } = global.currentSwap;

  const tokenIn = tokenInId ? global.swapTokenInfo.byTokenId[tokenInId] : undefined;
  const tokenInBalance = tokenInId ? selectCurrentAccountTokenBalance(global, tokenInId) : undefined;
  const nativeTokenIn = tokenInId ? findNativeToken(getChainByTokenId(tokenInId)) : undefined;
  const nativeTokenInBalance = nativeTokenIn && selectCurrentAccountTokenBalance(global, nativeTokenIn.tokenId);
  let availableEstimates = newEstimates.filter((variant) => canAffordSwapEstimateVariant({
    variant,
    tokenIn,
    tokenInBalance,
    nativeTokenInBalance,
  }));

  if (availableEstimates.length === 0) {
    availableEstimates = newEstimates;
  }

  return availableEstimates.find(({ dexLabel }) => dexLabel === proposedBestDexLabel)
    ?? availableEstimates[0];
}

/**
 * When a swap is opened with only one token, the other one is picked from the account balances by
 * `resolveSwapDefaults`, the same logic the native apps use to prefill their swap screen.
 *
 * The missing token falls back to the default swap pair when there is nothing to pick. This happens when
 * `tokenInfo` lacks the given token, or when the account has a single chain without a stablecoin, such as
 * a Bitcoin private key import. The swap form must not open with one token unset: it would display
 * the default token in the empty slot, but `isSwapFormFilled` would stay false and the swap would never
 * be estimated.
 */
function fillMissingSwapToken(global: GlobalState, tokenInId?: string, tokenOutId?: string, buyUsdc?: string) {
  if (!tokenInId === !tokenOutId) {
    return undefined;
  }

  const givenTokenId = (tokenInId || tokenOutId)!;
  const givenToken = selectToken(global, givenTokenId);
  const balancesByTokenId = selectCurrentAccountState(global)?.balances?.byTokenId ?? {};
  const defaults = givenToken ? resolveSwapDefaults({
    tokenIn: tokenInId ? givenToken : undefined,
    tokenOut: tokenOutId ? givenToken : undefined,
    buyUsdc,
    accountChains: selectCurrentAccountChainDisplay(global)?.orderedChains ?? [],
    network: selectCurrentNetwork(global),
    balancesUsdByTokenId: mapValues(balancesByTokenId, (balance, tokenId) => {
      const token = selectToken(global, tokenId);
      return token ? toBig(balance, token.decimals).mul(token.priceUsd).toNumber() : 0;
    }),
  }) : undefined;
  const fallbackTokenId = givenTokenId === DEFAULT_SWAP_FIRST_TOKEN_ID
    ? DEFAULT_SWAP_SECOND_TOKEN_ID
    : DEFAULT_SWAP_FIRST_TOKEN_ID;

  return {
    tokenInId: tokenInId || defaults?.tokenIn?.tokenId || fallbackTokenId,
    tokenOutId: tokenOutId || defaults?.tokenOut?.tokenId || fallbackTokenId,
    ...(defaults?.preferCard && { preferCard: true }),
  };
}

// A remembered counter token is dropped only once the swap tokens are loaded and it is not among them
function getAvailableCounterTokenId(global: GlobalState, tokenId: string, counterTokenId?: string) {
  const { swapTokenInfo } = global;

  return counterTokenId && counterTokenId !== tokenId
    && (!swapTokenInfo.isLoaded || swapTokenInfo.byTokenId[counterTokenId])
    ? counterTokenId
    : undefined;
}
