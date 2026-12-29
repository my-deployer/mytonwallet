import { onFullyIdle } from '../../../lib/teact/heavyAnimation';

import type {
  ApiBalanceByTokenId,
  ApiPerpsAccountPosition,
  ApiPerpsDraftRequest,
  ApiPerpsMarketAsset,
  ApiPerpsOperation,
  ApiPerpsOperationKind,
  ApiPerpsPositionSide,
  ApiPerpsQuote,
} from '../../../api/types';
import type { ActionPayloads, GlobalState, PerpsTradeState, PerpsTradeStep } from '../../types';

import { IS_PERPS_SUPPORTED } from '../../../config';
import { Big } from '../../../lib/big.js';
import { requestMeasure } from '../../../lib/fasterdom/fasterdom';
import { areDeepEqual } from '../../../util/areDeepEqual';
import { fromDecimal, toDecimal } from '../../../util/decimals';
import generateUniqueId from '../../../util/generateUniqueId';
import { getTranslation } from '../../../util/langProvider';
import { callApi, callApiWithThrow } from '../../../api';
import {
  isPerpsMarginChange, isPerpsRouteDepositAsset, isPerpsSwapFunding, PERPS_BALANCE_ASSET_ID, PERPS_DEFAULT_SLIPPAGE,
} from '../../../api/common/perps';
import {
  didNetworkFeeIncrease,
  getPerpsConfirmedWorstPrice,
  getPerpsPaymentFee,
  isPerpsFeeWithinLimit,
  isSameReviewedPosition,
  PERPS_QUOTE_LIFETIME,
} from '../../../api/common/perpsPresentation';
import { dropEnclaveSessionHold, holdEnclaveSession, withEnclaveSessionRelease } from '../../helpers/enclave';
import {
  buildPerpsBalanceTrade,
  buildPerpsDraft,
  getDoesPerpsOperationNeedRiskDisclosure,
  getIsPerpsAccountDisabled,
  getIsPerpsTradeSending,
  getPerpsErrorCode,
  getPerpsErrorDetails,
  getPerpsErrorKey,
  getPerpsUncertainStep,
  isPerpsAmountEqual,
  isPerpsNumber,
  isPerpsOperationStopped,
  isPerpsOrderCompleted,
  isPerpsTradeFilled,
  PERPS_AMOUNT_DECIMALS,
  PERPS_DEFAULT_LEVERAGE,
  PERPS_OUTDATED_QUOTE_ERRORS,
  PERPS_POSITION_CHANGED_ERRORS,
} from '../../helpers/perps';
import { endPerpsFeedbackOf, finishPerpsFeedback } from '../../helpers/perpsFeedback';
import {
  executingOperationIds,
  getPerpsBalanceTradeAccountId,
  getPerpsOperationAfterSubmissionError,
  isSameOperation,
  isSameWithdrawal,
  persistPerpsSubmission,
  updateCurrentPerpsTrade,
} from '../../helpers/perpsSubmission';
import { addActionHandler, type getActions, getGlobal, getPromiseActions, setGlobal } from '../../index';
import {
  addPerpsReceipt,
  clearPerpsTrade,
  hidePerpsOperationBanner,
  prunePerpsReceipts,
  setPerpsDepositAssets,
  setPerpsTrade,
  updatePerpsTrade,
} from '../../reducers';
import {
  isPerpsSnapshotStale,
  selectAccountPerpsOperation,
  selectAreProviderTermsAccepted,
  selectCanReadPerps,
  selectCurrentAccount,
  selectCurrentAccountId,
  selectCurrentAccountPerps,
  selectCurrentAccountPerpsOperation,
  selectCurrentAccountPerpsPosition,
  selectCurrentAccountState,
  selectIsFuturesEnabled,
  selectIsPerpsBalanceEnough,
  selectNetworkAccounts,
  selectPerpsBlockingOperation,
  selectPerpsMarketAsset,
  selectPerpsOperations,
  selectPerpsTradeBlockReason,
} from '../../selectors';
import { switchAccount } from './auth';

let depositAssetsRequestId = 0;
let previewRequestId = 0;
let fundingRequestId = 0;
let prepareRequestId = 0;
let pendingReviewRefresh: { tradeId: string; quoteId: string; confirmWhenReady: boolean } | undefined;

addActionHandler('loadPerpsDepositAssets', async (_global, actions) => {
  if (!IS_PERPS_SUPPORTED) return;

  // The tokens that pay through a route depend on the account, which signs their order once the swap delivered
  const accountId = _global.perps.trade?.accountId ?? selectCurrentAccountId(_global);
  const requestId = ++depositAssetsRequestId;
  const assets = await callApi('perpsGetDepositAssets', accountId);
  if (requestId !== depositAssetsRequestId || !assets) return;

  const current = getGlobal();
  const { trade } = current.perps;
  let next = setPerpsDepositAssets(current, assets);
  const nextTrade = next.perps.trade;
  if (nextTrade && nextTrade.accountId === accountId && !nextTrade.hasLoadedDepositAssets) {
    next = updatePerpsTrade(next, { hasLoadedDepositAssets: true });
  }
  if (next === current) return;

  const isOpeningReview = trade?.kind === 'open' && trade.step === 'review';
  const isFirstQuote = trade?.kind === 'open' && trade.step === 'form' && trade.isPreparing;
  const previousDeposit = isFirstQuote && readSwapDeposit(trade);
  setGlobal(next);
  if (trade?.depositTokenId && !next.perps.trade?.depositTokenId) {
    // Never replace the selected payment token with USDC on Review
    if (isOpeningReview) actions.setPerpsTradeStep({ step: 'form' });
    actions.loadPerpsFundingRequirements();
  } else if (isFirstQuote && !areDeepEqual(previousDeposit, readSwapDeposit(trade))) {
    // The form must prepare the order at the new origin price.
    updateCurrentPerpsTrade(trade.id, { isPreparing: undefined });
    actions.preparePerpsTrade();
  }
});

addActionHandler('startPerpsTrade', (global, actions, payload) => startPerpsTrade(global, actions, payload));

async function startPerpsTrade(
  global: GlobalState,
  actions: ReturnType<typeof getActions>,
  payload: ActionPayloads['startPerpsTrade'],
  retryOperation?: ApiPerpsOperation,
) {
  const accountId = selectCurrentAccountId(global);
  const { assetId, kind } = payload;
  const prefill = payload.kind === 'open' ? payload.prefill : undefined;
  const positionLink = 'positionLink' in payload ? payload.positionLink : undefined;
  const link = prefill ?? positionLink;
  // Editing starts without a direction. The reviewed quote checks the actual change again.
  const orderKind = kind === 'edit'
    ? (selectPerpsBlockingOperation(global, assetId, 'reduce') ? 'increase' : 'reduce')
    : kind === 'margin' ? 'marginTopUp' : kind;
  if (link) {
    if (link.accountId !== accountId || !selectCanReadPerps(global)) {
      actions.showError({ error: 'This action is no longer available.' });
      return;
    }
    // Positions can change on another device while the chat is open.
    if (positionLink || isPerpsSnapshotStale(selectCurrentAccountPerps(global)?.snapshot)
      || !selectPerpsMarketAsset(global, assetId)) {
      await getPromiseActions().loadPerpsSnapshot();
      global = getGlobal();
    }
    const reason = selectPerpsTradeBlockReason(global, assetId, orderKind);
    const account = selectCurrentAccount(global);
    const market = selectPerpsMarketAsset(global, assetId);
    const snapshot = selectCurrentAccountPerps(global)?.snapshot;
    if (link.accountId !== selectCurrentAccountId(global) || reason !== undefined
      || !account || getIsPerpsAccountDisabled(account) || !market || isPerpsSnapshotStale(snapshot)
      || global.perps.trade || (prefill?.leverage !== undefined && prefill.leverage > market.maxLeverage)) {
      const error = reason ? getTranslation(getPerpsErrorKey(reason)) : 'This action is no longer available.';
      actions.showError({ error });
      return;
    }

    const position = selectCurrentAccountPerpsPosition(global, assetId);
    if (prefill && position) {
      actions.showError({ error: getTranslation('PerpsPositionExists') });
      return;
    }
    if (positionLink && (!position || (positionLink.side !== undefined && positionLink.side !== position.side))) {
      actions.showError({ error: getTranslation('PerpsPositionChanged') });
      return;
    }
  }
  const asset = selectPerpsMarketAsset(global, assetId);

  // A running operation keeps its modal until the result arrives
  if (!accountId || !asset || getIsPerpsTradeSending(global.perps.trade)) {
    if (retryOperation) actions.showError({ error: 'This action is no longer available.' });
    return;
  }

  const position = selectCurrentAccountPerpsPosition(global, assetId);
  if (payload.kind === 'open' && position) {
    actions.openFuturesPosition({ assetId });
    return;
  }

  // A conflicting operation blocks a new trade, and only an order of the same market opens its status
  const blockingOperation = selectPerpsBlockingOperation(global, assetId, orderKind);

  if (blockingOperation) {
    showPerpsBlockingOperation(actions, blockingOperation, assetId);
    return;
  }

  const blockReason = selectPerpsTradeBlockReason(global, assetId, orderKind);
  if (blockReason !== undefined) {
    if (retryOperation) actions.showError({ error: getTranslation(getPerpsErrorKey(blockReason)) });
    return;
  }

  // Commit the dismissal together with the form. An early return leaves the banner visible.
  if (retryOperation) global = hidePerpsOperationBanner(global, retryOperation);

  if (payload.kind === 'open') {
    const { form } = payload;
    const leverage = form?.leverage !== undefined ? Math.min(form.leverage, asset.maxLeverage) : prefill?.leverage;
    const builtTrade = buildOpenTrade(global, accountId, asset, payload.side, 'form',
      form?.amount ?? prefill?.collateralUsdc, leverage);
    if (prefill?.collateralUsdc && !form) {
      // Existing links name the collateral. Convert it once, before the editable spending limit is shown.
      try {
        const budget = await callApiWithThrow('perpsGetOpenBudget', accountId, {
          assetId, side: payload.side, leverage: builtTrade.leverage, amount: prefill.collateralUsdc,
          funding: builtTrade.fundingSource, slippage: global.perps.slippage,
        });
        if (!budget) throw new Error('PerpsIncompleteData');
        builtTrade.amount = budget.amount;
        builtTrade.fundingSource = budget.isFromBalance ? 'balance' : undefined;
        builtTrade.hasSelectedFundingSource = true;
      } catch (err) {
        builtTrade.amount = '';
        builtTrade.error = getPerpsErrorCode(err);
      }
      global = getGlobal();
      if (selectCurrentAccountId(global) !== accountId || global.perps.trade) return;
    }
    const trade: PerpsTradeState = form?.isPaidFromBalance
      ? { ...builtTrade, fundingSource: 'balance', hasSelectedFundingSource: true }
      : builtTrade;
    setGlobal(setPerpsTrade(global, form?.depositTokenId ? withDepositToken(trade, form.depositTokenId) : trade));
    if (prefill) actions.switchToFutures();
    actions.loadPerpsFundingRequirements();
    actions.loadPerpsDepositAssets();
    return;
  }

  if (!position) return;

  const leverage = position.raw.leverage.value;

  if (payload.kind === 'close') {
    setGlobal(setPerpsTrade(global, {
      id: generateUniqueId(),
      accountId,
      kind: 'close',
      step: 'review',
      withdrawToWallet: false,
      assetId,
      side: position.side,
      amount: '0',
      leverage,
    }));
    if (positionLink) actions.switchToFutures();
    actions.preparePerpsTrade();
    return;
  }

  if (position.raw.leverage.type === 'cross') {
    actions.showError({ error: 'This action is no longer available.' });
    return;
  }

  if (payload.kind === 'margin') {
    if (position.raw.leverage.type !== 'isolated') return;
    setGlobal(setPerpsTrade(global, {
      id: generateUniqueId(), accountId, kind, step: 'form', assetId, side: position.side,
      amount: payload.amount, leverage, fundingSource: 'balance', hasSelectedFundingSource: true,
      currentCollateral: position.collateral, currentAmount: position.collateral,
    }));
    actions.loadPerpsDepositAssets();
    return;
  }

  const currentAmount = Big(position.collateral).round(PERPS_AMOUNT_DECIMALS, Big.roundDown).toFixed();
  const trade: PerpsTradeState = {
    id: generateUniqueId(),
    accountId,
    kind: 'edit',
    step: 'form',
    assetId,
    side: position.side,
    amount: payload.form?.amount ?? currentAmount,
    currentAmount,
    currentCollateral: position.collateral,
    leverage,
    ...(payload.form?.isPaidFromBalance && { fundingSource: 'balance', hasSelectedFundingSource: true }),
  };

  setGlobal(setPerpsTrade(
    global, payload.form?.depositTokenId ? withDepositToken(trade, payload.form.depositTokenId) : trade,
  ));
  if (positionLink) actions.switchToFutures();
  actions.loadPerpsFundingRequirements();
  actions.loadPerpsDepositAssets();
}

addActionHandler('switchPerpsEditTab', (global, actions, { kind, shownAmount }) => {
  const { trade } = global.perps;
  if (trade?.step !== 'form' || trade.isPreparing || trade.kind === kind
    || (trade.kind !== 'edit' && trade.kind !== 'margin') || trade.accountId !== selectCurrentAccountId(global)) return;

  const { accountId, assetId, side, leverage, currentCollateral, depositTokenId } = trade;
  const position = selectCurrentAccountPerpsPosition(global, assetId);
  if (!position || position.raw.leverage.type !== 'isolated' || position.side !== side
    || position.raw.leverage.value !== leverage || !isPerpsAmountEqual(currentCollateral, position.collateral)) {
    setGlobal(updatePerpsTrade(global, { error: 'PerpsPositionChanged', preview: undefined }));
    return;
  }

  const currentAmount = kind === 'margin' ? position.collateral : roundPerpsFormAmount(Big(position.collateral));
  // Both tabs set the money in the position, so the amount stays. The size takes whole cents, and the margin its
  // exact value.
  const isUnchanged = isPerpsAmountEqual(trade.amount, trade.currentAmount);
  const amount = isUnchanged ? currentAmount
    : kind === 'edit' && isPerpsNumber(trade.amount) ? roundPerpsFormAmount(Big(trade.amount)) : trade.amount;
  // A token that pays through a route pays for no change of the margin alone, so the form picks another source
  const depositAsset = depositTokenId && global.perps.depositAssets?.find(({ tokenId }) => tokenId === depositTokenId);
  const canKeepFunding = kind === 'edit' || !depositAsset || !isPerpsRouteDepositAsset(depositAsset);
  // A fresh ID also rejects late replies when the user has switched away and back to the same amount
  setGlobal(setPerpsTrade(global, {
    id: generateUniqueId(), accountId, assetId, side, leverage, currentCollateral, currentAmount,
    hasLoadedDepositAssets: trade.hasLoadedDepositAssets,
    kind, step: 'form', amount, typedAmount: trade.typedAmount ?? (isUnchanged ? undefined : shownAmount),
    ...(canKeepFunding ? {
      depositTokenId,
      fundingSource: depositTokenId ? undefined : trade.fundingSource ?? 'bridge',
      hasSelectedFundingSource: trade.hasSelectedFundingSource,
      isFundingPreselected: trade.isFundingPreselected,
    } : { fundingSource: 'bridge' }),
  }));
  if (kind === 'edit') actions.loadPerpsFundingRequirements();
  actions.loadPerpsDepositAssets();
});

addActionHandler('retryPerpsOrder', async (global, actions, { operationId }) => {
  global = endPerpsFeedbackOf(global, operationId);
  setGlobal(global);

  // The wallet can restore the banner before the catalogue and positions arrive
  if (!global.perps.market && selectCanReadPerps(global)) {
    const accountId = selectCurrentAccountId(global);
    await getPromiseActions().loadPerpsSnapshot({ isFallback: true });
    global = getGlobal();
    if (selectCurrentAccountId(global) !== accountId || global.perps.trade) return;
    if (!global.perps.market) {
      actions.showError({ error: getTranslation('PerpsUnavailable') });
      return;
    }
  }

  const operation = selectCurrentAccountPerpsOperation(global, operationId);
  const account = selectCurrentAccountState(global);
  const quote = account?.perpsReceipts?.[operationId]?.quote;
  if (!operation || operation.kind === 'withdraw' || operation.kind === 'leverage' || !quote
    || !isPerpsOperationStopped(operation) || getPerpsUncertainStep(operation, account?.operations)
    || !selectIsFuturesEnabled(global) || !selectPerpsMarketAsset(global, operation.assetId)) {
    actions.showError({ error: 'This action is no longer available.' });
    return;
  }

  const { assetId, accountId } = operation;
  if (!isPerpsAssetShown(global, assetId)) {
    actions.openFuturesMarket({ assetId });
    actions.openFutures(undefined, { forceOnHeavyAnimation: true });

    // Recheck the operation and position after the market transition.
    requestMeasure(() => {
      onFullyIdle(() => {
        const current = getGlobal();
        if (selectCurrentAccountId(current) !== accountId || current.perps.trade) return;
        if (isPerpsAssetShown(current, assetId)) actions.retryPerpsOrder({ operationId });
      });
    });
    return;
  }

  const trade = buildRetriedTrade(operation, quote, selectCurrentAccountPerpsPosition(global, assetId));
  if (!trade) {
    actions.showError({ error: getTranslation('PerpsPositionChanged') });
    return;
  }

  return startPerpsTrade(global, actions, trade, operation);
});

addActionHandler('switchPerpsTradeAccount', async (global, actions, { accountId }) => {
  const { trade } = global.perps;
  // The trade already belongs to another wallet while a switch is in progress
  if (
    trade?.kind !== 'open'
    || trade.step !== 'selectAccount'
    || trade.accountId !== selectCurrentAccountId(global)
  ) {
    return;
  }

  if (accountId === trade.accountId) {
    setGlobal(updatePerpsTrade(global, { step: 'form' }));
    return;
  }

  const account = selectNetworkAccounts(global)?.[accountId];
  const asset = selectPerpsMarketAsset(global, trade.assetId);
  if (!account || getIsPerpsAccountDisabled(account) || !asset) return;

  // The form moves first, so `resetPerpsAccountScreens` leaves it open. The amount and the leverage start over, as on
  // iOS, because they were chosen against the balance of the previous wallet.
  const movedTrade = buildOpenTrade(global, accountId, asset, trade.side, 'selectAccount');
  setGlobal(setPerpsTrade(global, movedTrade));

  await switchAccount(getGlobal(), accountId);

  global = getGlobal();
  if (global.perps.trade?.id !== movedTrade.id) return;
  if (selectCurrentAccountId(global) === trade.accountId) {
    setGlobal(setPerpsTrade(global, { ...trade, step: 'form' }));
    return;
  }
  if (selectCurrentAccountId(global) !== accountId) return;

  const blockingOperation = selectPerpsBlockingOperation(global, trade.assetId, 'open');
  if (blockingOperation) {
    // The order's status takes the place of the moved form, or else the form closes and a toast says why
    if (!showPerpsBlockingOperation(actions, blockingOperation, trade.assetId)) setGlobal(clearPerpsTrade(global));
    return;
  }

  // While the new wallet's snapshot is still loading, the empty reason lets the form open.
  if (selectPerpsTradeBlockReason(global, trade.assetId, 'open')) {
    setGlobal(clearPerpsTrade(global));
    return;
  }

  const snapshot = selectCurrentAccountPerps(global)?.snapshot;
  const isBalanceLoaded = snapshot?.spendableUsdcByDex && !snapshot.unavailableDexs.length;
  const fundingSource = isBalanceLoaded && selectIsPerpsBalanceEnough(global, movedTrade.assetId, movedTrade.leverage)
    ? 'balance' : undefined;
  setGlobal(updatePerpsTrade(global, { step: 'form', fundingSource }));
  if (!isBalanceLoaded) actions.loadPerpsSnapshot();
  actions.loadPerpsFundingRequirements();
  // The tokens that pay through a route are those of the account that trades
  actions.loadPerpsDepositAssets();
});

addActionHandler('loadPerpsTradePreview', async (global, actions) => {
  const { trade } = global.perps;
  if (trade?.step !== 'form' || trade.isPreparing
    || (trade.kind !== 'edit' && trade.kind !== 'margin' && trade.kind !== 'open')) return;

  const requestId = ++previewRequestId;

  if (!isPerpsNumber(trade.amount) || Big(trade.amount).lte(0)
    || isPerpsAmountEqual(trade.amount, trade.currentAmount)) {
    if (trade.kind === 'open' && trade.depositTokenId) {
      const draft = buildTradeDraft(trade);
      if (draft.depositFrom) void callApi('perpsGetFundingRequirements', trade.accountId, draft);
    }
    setGlobal(updatePerpsTrade(global, { preview: undefined, isPreviewLoading: undefined, error: undefined }));
    return;
  }

  const draft = buildTradeDraft(trade);
  // The token left the catalogue, so there is nothing to quote and a wallet estimate must not replace it
  if (isSwapDepositTrade(trade) && !draft.depositFrom) {
    setGlobal(updatePerpsTrade(getGlobal(), { preview: undefined, isPreviewLoading: undefined }));
    return;
  }

  setGlobal(updatePerpsTrade(getGlobal(), {
    isPreviewLoading: true,
    ...(trade.kind === 'open' && { previewBookPrice: undefined }),
  }));

  try {
    const preview = trade.kind === 'open'
      ? await callApiWithThrow('perpsPreviewOpen', trade.accountId, draft)
      : await callApiWithThrow('perpsPreviewOrder', trade.accountId, draft);
    // A change of the draft schedules a new estimate, which ends the loading
    if (requestId !== previewRequestId || !isCurrentDraft(trade.id, draft)) return;
    if (!preview || !isQuoteOfTrade(preview, trade)) {
      throw new Error(preview && trade.kind === 'margin' ? 'PerpsPositionChanged' : 'PerpsUnavailable');
    }

    // The market or a pending operation may forbid the change the quote turned out to be, so the form tells it now
    // rather than after the Review screen
    const blockReason = preview.kind !== 'unchanged'
      ? selectPerpsTradeBlockReason(getGlobal(), trade.assetId, preview.kind)
      : undefined;

    updateCurrentPerpsTrade(trade.id, {
      preview,
      isPreviewLoading: undefined,
      error: blockReason,
      // An edit's requirements belong to its amount, so an estimate without a deposit drops those of an earlier one
      ...((preview.fundingRequirements || trade.kind === 'edit' || trade.kind === 'margin') && {
        funding: preview.fundingRequirements,
      }),
    });
  } catch (err) {
    if (requestId !== previewRequestId || !isCurrentDraft(trade.id, draft)) return;

    const error = getPerpsErrorCode(err);
    updateCurrentPerpsTrade(trade.id, {
      preview: undefined, isPreviewLoading: undefined, error, errorDetails: getPerpsErrorDetails(err),
    });
    // The requirements tell what to buy, so the form shows the notice with a purchase instead of the error
    if (trade.kind === 'edit' && error.startsWith('PerpsInsufficient')) actions.loadPerpsFundingRequirements();
  }
});

addActionHandler('resetPerpsTradeAmount', (global, actions) => {
  const { trade } = global.perps;
  if ((trade?.kind !== 'edit' && trade?.kind !== 'margin') || trade.isPreparing) return;

  setGlobal(updatePerpsTrade(global, {
    amount: trade.currentAmount!,
    ...(trade.kind === 'margin' && { funding: undefined }),
    typedAmount: undefined,
    fraction: undefined,
    preview: undefined,
    error: undefined,
  }), { forceOnHeavyAnimation: true });
  actions.loadPerpsFundingRequirements();
});

addActionHandler('loadPerpsFundingRequirements', async (global) => {
  const { trade } = global.perps;
  if (!trade?.kind || trade.kind === 'close' || trade.kind === 'margin' || isSwapDepositTrade(trade)) return;

  const isOpen = trade.kind === 'open';
  if (isOpen && (trade.step !== 'form' || trade.fundingSource === 'balance')) return;

  // The opening form only needs the wallet balance and gas for a minimum deposit. Typing or changing leverage
  // leaves this request valid. Review checks the actual budget.
  const requestId = ++fundingRequestId;
  const draft = buildTradeDraft(isOpen ? { ...trade, amount: '' } : trade);
  if (!isOpen) setGlobal(updatePerpsTrade(global, { isFundingLoading: true }));

  try {
    const funding = await callApiWithThrow('perpsGetFundingRequirements', trade.accountId, draft);
    if (requestId !== fundingRequestId) return;
    if (isOpen) {
      const current = getGlobal().perps.trade;
      if (current?.id !== trade.id || current.step !== 'form' || current.depositTokenId
        || current.fundingSource === 'balance') return;
    } else if (!isCurrentDraft(trade.id, draft)) {
      updateCurrentPerpsTrade(trade.id, { isFundingLoading: undefined });
      return;
    }
    if (!funding) throw new Error('PerpsUnavailable');

    updateCurrentPerpsTrade(trade.id, { funding, fundingError: undefined, isFundingLoading: undefined });
  } catch (err) {
    // A failed background refresh leaves the last estimate visible. Review will still verify the payment.
    if (isOpen || requestId !== fundingRequestId) return;

    updateCurrentPerpsTrade(trade.id, {
      isFundingLoading: undefined,
      ...(isCurrentDraft(trade.id, draft) && { fundingError: getPerpsErrorCode(err) }),
    });
  }
});

addActionHandler('preparePerpsTrade', async (global, actions, payload) => {
  await preparePerpsTrade(global, actions, payload);
});

async function preparePerpsTrade(
  global: GlobalState, actions: ReturnType<typeof getActions>, payload?: ActionPayloads['preparePerpsTrade'],
) {
  const { trade } = global.perps;
  if (!trade?.kind || trade.isPreparing || trade.accountId !== selectCurrentAccountId(global)
    || (trade.step !== 'form' && trade.step !== 'review')) return;
  const expiry = payload && 'quoteId' in payload ? payload : undefined;
  if (expiry && (trade.step !== 'review' || trade.id !== expiry.tradeId || trade.quote?.id !== expiry.quoteId
    || (!trade.quote.spendBudget && trade.quote.expiresAt > Date.now()) || trade.error)) return;
  const refresh = expiry && trade.quote?.spendBudget ? { ...expiry, confirmWhenReady: false } : undefined;
  if (refresh && pendingReviewRefresh?.tradeId === trade.id && pendingReviewRefresh.quoteId === refresh.quoteId) return;

  const requestId = ++prepareRequestId;
  const isRefresh = trade.step === 'review' && Boolean(trade.quote);
  ++previewRequestId;
  if (!refresh) {
    setGlobal(updatePerpsTrade(global, {
      isPreparing: true, isPreviewLoading: undefined, error: undefined,
    }));
  }

  const draft = buildTradeDraft(trade);
  if (isSwapDepositTrade(trade) && !draft.depositFrom) {
    updateCurrentPerpsTrade(trade.id, { isPreparing: undefined, error: 'PerpsUnavailable' });
    return;
  }

  try {
    pendingReviewRefresh = refresh;
    const quote = isRefresh && trade.quote?.networkFeeLimit
      ? await callApiWithThrow('perpsPrepareOrder', trade.accountId, draft, trade.quote.id)
      : await callApiWithThrow('perpsPrepareOrder', trade.accountId, draft);
    if (requestId !== prepareRequestId) return;
    if (!isCurrentTradePreparation(trade, draft)) {
      updateCurrentPerpsTrade(trade.id, { isPreparing: undefined });
      return;
    }
    if (!quote) throw new Error('PerpsUnavailable');

    if (isRefresh && !isSameReviewedPosition(trade.quote!, quote)) {
      updateCurrentPerpsTrade(trade.id, {
        isPreparing: undefined, error: 'PerpsPositionChanged', reviewNotice: undefined,
      });
      return;
    }
    if (!isQuoteOfTrade(quote, trade)) {
      throw new Error(trade.kind === 'margin' ? 'PerpsPositionChanged' : 'PerpsUnavailable');
    }
    if (trade.kind === 'margin' && trade.preview && (!isSameReviewedPosition(trade.preview, quote)
      || !isPerpsAmountEqual(quote.paymentAmount, trade.preview.paymentAmount))) {
      throw new Error('PerpsPositionChanged');
    }

    if (quote.kind === 'unchanged') {
      updateCurrentPerpsTrade(trade.id, { isPreparing: undefined, error: 'PerpsUnchanged' });
      return;
    }

    let reviewNotice = isRefresh && !(payload && 'isReviewChange' in payload) ? 'PerpsReviewUpdated' : undefined;
    let previousReviewSize: string | undefined;
    let previousReviewFeeLimit: ApiPerpsQuote['networkFeeLimit'];
    if (isRefresh && quote.spendBudget && (expiry || isPerpsSwapFunding(quote.funding))) {
      const previous = trade.quote!;
      const feeLimit = trade.previousReviewFeeLimit ?? previous.networkFeeLimit;
      const size = trade.previousReviewSize ?? previous.orderSize;
      const sizeChanged = !isPerpsAmountEqual(size, quote.orderSize);
      if (didNetworkFeeIncrease(feeLimit, quote.networkFeeLimit)) previousReviewFeeLimit = feeLimit;
      if (previousReviewFeeLimit && !isPerpsFeeWithinLimit(quote, previousReviewFeeLimit)) {
        reviewNotice = 'PerpsNetworkFeeChanged';
        if (sizeChanged) previousReviewSize = size;
      } else if (sizeChanged && (trade.previousReviewSize
        || (isPerpsSwapFunding(quote.funding) && !isPerpsAmountEqual(previous.inputAmount, quote.inputAmount)))) {
        reviewNotice = 'PerpsReviewUpdated';
        previousReviewSize = size;
      } else {
        reviewNotice = trade.previousReviewFeeLimit || trade.previousReviewSize ? undefined : trade.reviewNotice;
      }
    }
    updateCurrentPerpsTrade(trade.id, {
      step: 'review',
      quote,
      isPreparing: undefined,
      reviewNotice,
      previousReviewSize,
      previousReviewFeeLimit,
      ...(trade.kind !== 'open' && quote.fundingRequirements && { funding: quote.fundingRequirements }),
    });
    if (refresh?.confirmWhenReady) {
      confirmRefreshedOpen(trade, actions, quote);
    } else if (isRefresh && payload && 'isConfirming' in payload
      && (!quote.spendBudget || !isPerpsSwapFunding(quote.funding) || previousReviewSize)) {
      actions.showDialog({ title: '$perps_review_updated_title', message: '$perps_review_updated_message' });
    }
    return quote;
  } catch (err) {
    if (requestId !== prepareRequestId) return;
    if (!isCurrentTradePreparation(trade, draft)) {
      updateCurrentPerpsTrade(trade.id, { isPreparing: undefined });
      return;
    }

    const error = getPerpsErrorCode(err);
    if (refresh && !refresh.confirmWhenReady && trade.quote!.expiresAt > Date.now()
      && !PERPS_POSITION_CHANGED_ERRORS.includes(error)) return;
    // A close opens its Review screen with the first quote, so a failure before it is a toast on the position screen
    if (trade.kind === 'close' && !trade.quote) {
      setGlobal(clearPerpsTrade(getGlobal()));
      actions.showError({ error: getTranslation(getPerpsErrorKey(error)) });
      return;
    }

    const isMinimumError = error === 'PerpsAmountTooSmall' || error === 'PerpsOrderTooSmall';
    updateCurrentPerpsTrade(trade.id, {
      ...(trade.kind === 'open' && isMinimumError && { step: 'form', quote: undefined, preview: undefined }),
      isPreparing: undefined,
      error: isRefresh && PERPS_POSITION_CHANGED_ERRORS.includes(error) ? 'PerpsPositionChanged' : error,
      errorDetails: getPerpsErrorDetails(err),
      reviewNotice: undefined,
    });
  } finally {
    if (pendingReviewRefresh === refresh) pendingReviewRefresh = undefined;
  }
}

addActionHandler('setPerpsWithdrawalChoice', (global, actions, { withdrawToWallet }) => {
  const { trade } = global.perps;
  if (trade?.step !== 'review' || trade.quote?.kind !== 'close' || trade.isPreparing) return;

  setGlobal(updatePerpsTrade(global, { withdrawToWallet }));
  actions.preparePerpsTrade({ isReviewChange: true });
});

addActionHandler('setPerpsSlippage', (global, actions, { slippage }) => {
  const { trade } = global.perps;
  setGlobal({ ...global, perps: { ...global.perps, slippage } });

  if (trade?.step !== 'review' || trade.isPreparing) return;
  const previous = global.perps.slippage ?? trade.quote?.slippage ?? PERPS_DEFAULT_SLIPPAGE;
  if ((trade.quote || trade.kind === 'open') && previous !== slippage) {
    actions.preparePerpsTrade({ isReviewChange: true });
  }
});

// Opening the risk disclosure pauses the timer and discards a background quote already in flight.
addActionHandler('pausePerpsReviewRefresh', (global, _, { quoteId }) => {
  const { trade } = global.perps;
  if (trade?.quote?.id === quoteId && pendingReviewRefresh?.tradeId === trade.id
    && pendingReviewRefresh.quoteId === quoteId) {
    pendingReviewRefresh = undefined;
    ++prepareRequestId;
  }
});

addActionHandler('confirmPerpsTrade', confirmPerpsTrade);

function confirmPerpsTrade(
  global: GlobalState, actions: ReturnType<typeof getActions>, { quoteId }: ActionPayloads['confirmPerpsTrade'],
) {
  const { trade } = global.perps;
  if (trade?.step !== 'review' || !trade.quote || trade.quote.id !== quoteId
    || trade.isPreparing || trade.error) return;
  if (trade.quote.kind === 'unchanged' || !isQuoteOfTrade(trade.quote, trade)
    || trade.accountId !== selectCurrentAccountId(global)) return;

  const { kind, withdrawToWallet } = trade.quote;
  if (getDoesPerpsOperationNeedRiskDisclosure(kind) && !selectAreProviderTermsAccepted(global, 'futures')) return;

  const blockReason = selectPerpsTradeBlockReason(global, trade.assetId, kind, withdrawToWallet !== false);
  if (blockReason !== undefined) {
    setGlobal(updatePerpsTrade(global, { error: blockReason }));
    return;
  }

  // The password authorizes exactly the quote on screen, so an expired one is reviewed again first
  if (trade.quote.expiresAt <= Date.now()) {
    if (trade.quote.spendBudget) {
      if (pendingReviewRefresh?.tradeId === trade.id && pendingReviewRefresh.quoteId === quoteId) {
        pendingReviewRefresh.confirmWhenReady = true;
        setGlobal(updatePerpsTrade(global, { isPreparing: true }));
      } else {
        void refreshConfirmedOpen(trade, actions);
      }
      return;
    }
    actions.preparePerpsTrade({ isConfirming: true });
    return;
  }

  // The order signs the quote's slippage, so it must match the one the user picked
  const { slippage } = global.perps;
  if (slippage !== undefined && trade.quote.slippage !== undefined && trade.quote.slippage !== slippage) {
    actions.preparePerpsTrade({ isReviewChange: true });
    return;
  }

  const balances = selectCurrentAccountState(global)?.balances?.byTokenId;
  // Right after a switch of the account its balances can still be loading, and what the wallet lacks is not known yet
  if (trade.quote.route && !balances) {
    actions.preparePerpsTrade({ isReviewChange: true });
    return;
  }

  const shortfall = balances && getRouteShortfall(global, trade.quote, balances);
  if (shortfall) {
    setGlobal(updatePerpsTrade(global, { error: 'PerpsInsufficientDeposit', errorDetails: shortfall }));
    return;
  }

  setGlobal(updatePerpsTrade(global, {
    step: 'password', reviewNotice: undefined, previousReviewSize: undefined, previousReviewFeeLimit: undefined,
    error: undefined,
  }));
}

/**
 * What the wallet lacks for the swap of a routed order. The SDK does not check it, and the form cannot when the token
 * went to a route only in the review.
 */
function getRouteShortfall(global: GlobalState, quote: ApiPerpsQuote, balances: ApiBalanceByTokenId) {
  const { route } = quote;
  if (!route) return undefined;

  const balance = balances[route.tokenId] ?? 0n;
  if (balance < fromDecimal(route.amountIn, route.decimals)) {
    return { symbol: route.symbol, availableBalance: toDecimal(balance, route.decimals) };
  }

  const fee = getPerpsPaymentFee(quote, balances, global.tokenInfo.byTokenId);
  return fee?.isInsufficient ? { symbol: fee.symbol, feeTokenId: fee.tokenId } : undefined;
}

async function refreshConfirmedOpen(
  trade: PerpsTradeState, actions: ReturnType<typeof getActions>, feeExceeded = false,
) {
  const quote = await preparePerpsTrade(getGlobal(), actions, { isReviewChange: true });
  if (quote) return confirmRefreshedOpen(trade, actions, quote, feeExceeded);
}

function confirmRefreshedOpen(
  trade: PerpsTradeState, actions: ReturnType<typeof getActions>, quote: ApiPerpsQuote, feeExceeded = false,
) {
  const previous = trade.quote!;
  const global = getGlobal();
  const current = global.perps.trade;
  if (current?.id !== trade.id || current.step !== 'review' || current.error || current.isPreparing
    || current.quote?.id !== quote.id || quote.id === previous.id || quote.expiresAt <= Date.now()
    || current.accountId !== selectCurrentAccountId(global)) return;

  const worstPrice = getPerpsConfirmedWorstPrice(previous, quote);
  const feeIncreased = didNetworkFeeIncrease(previous.networkFeeLimit, quote.networkFeeLimit);
  const hasFeeChanged = feeExceeded || feeIncreased;
  if (hasFeeChanged || !worstPrice) {
    updateCurrentPerpsTrade(trade.id, {
      reviewNotice: hasFeeChanged ? 'PerpsNetworkFeeChanged' : 'PerpsReviewUpdated',
      previousReviewSize: isPerpsAmountEqual(previous.orderSize, quote.orderSize) ? undefined : previous.orderSize,
      previousReviewFeeLimit: feeIncreased ? previous.networkFeeLimit : undefined,
    });
    return;
  }
  if (worstPrice !== quote.worstPrice) updateCurrentPerpsTrade(trade.id, { quote: { ...quote, worstPrice } });
  confirmPerpsTrade(getGlobal(), actions, { quoteId: quote.id });
  return quote.id;
}

addActionHandler('submitPerpsTrade', withEnclaveSessionRelease(submitPerpsTrade));

async function submitPerpsTrade(
  global: GlobalState, actions: ReturnType<typeof getActions>,
  { enclaveToken, quoteId }: ActionPayloads['submitPerpsTrade'], canRetry = true,
) {
  const { trade } = global.perps;
  const quote = trade?.quote;

  // The trade leaves the password screen when its operation starts, so a repeated confirmation does nothing
  if (trade?.step !== 'password' || !quote || quote.id !== quoteId || quote.kind === 'unchanged'
    || !isQuoteOfTrade(quote, trade) || trade.accountId !== selectCurrentAccountId(global)) return;

  // The password authorized exactly this quote, so one that expired meanwhile goes back to the Review screen
  if (quote.expiresAt <= Date.now()) {
    setGlobal(updatePerpsTrade(global, { step: 'review' }));
    if (quote.spendBudget) {
      await continueAuthorizedOpen(false);
      return;
    }
    actions.preparePerpsTrade({ isConfirming: true });
    return;
  }

  const blockReason = selectPerpsTradeBlockReason(
    global, trade.assetId, quote.kind, quote.withdrawToWallet !== false,
  );
  if (blockReason) {
    setGlobal(updatePerpsTrade(global, { step: 'review', error: blockReason }));
    return;
  }

  const { id: tradeId, accountId } = trade;
  const operation = buildInitialOperation(accountId, quote, quote.kind);

  // The receipt shows the signed quote after a restart too, so the quote is saved together with the operation
  setGlobal(addPerpsReceipt(global, accountId, operation.id, quote));
  try {
    persistPerpsSubmission(operation);
  } catch (err) {
    setGlobal(prunePerpsReceipts(getGlobal(), accountId));
    updateCurrentPerpsTrade(tradeId, { step: 'review', error: getPerpsErrorCode(err) });
    return;
  }

  updateCurrentPerpsTrade(tradeId, { step: 'progress', operationId: operation.id, error: undefined });

  let result: ApiPerpsOperation | undefined;
  executingOperationIds.add(operation.id);
  try {
    result = quote.spendBudget && quote.worstPrice
      ? await callApiWithThrow(
        'perpsExecuteReviewedOrder', accountId, enclaveToken, quote.id, operation.id, quote.worstPrice,
      )
      : await callApiWithThrow('perpsExecuteReviewedOrder', accountId, enclaveToken, quote.id, operation.id);
    if (!result || !isSameOperation(result, operation)) throw new Error('PerpsExecutionUnknown');
  } catch (err) {
    const saved = selectAccountPerpsOperation(getGlobal(), accountId, operation.id) ?? operation;
    result = getPerpsOperationAfterSubmissionError(saved, getPerpsErrorCode(err), false);
  } finally {
    executingOperationIds.delete(operation.id);
  }

  // The handler that stores the operation saves the cache, which may throw, and the progress must still end
  try {
    actions.apiUpdate({ type: 'perpsOperationUpdated', operation: result });
  } finally {
    const isOutdated = result.state === 'failed'
      && PERPS_OUTDATED_QUOTE_ERRORS.some((code) => result.error?.includes(code));
    const hasPositionChanged = result.state === 'failed'
      && PERPS_POSITION_CHANGED_ERRORS.some((code) => result.error?.includes(code));
    const shownTrade = getGlobal().perps.trade;
    const isHandedOver = quote.kind !== 'leverage' && !isPerpsMarginChange(quote.kind)
      && (shownTrade?.id !== tradeId || shownTrade.step !== 'progress');

    if (isOutdated || hasPositionChanged) {
      const update: Partial<PerpsTradeState> = {
        step: 'review',
        operationId: undefined,
        ...(hasPositionChanged && { error: 'PerpsPositionChanged', reviewNotice: undefined }),
      };
      const isReviewShown = isHandedOver
        ? finishPerpsFeedback(result, true) && restoreSubmittedTrade({ ...trade, ...update })
        : updateProgressTrade(tradeId, update);

      if (isReviewShown) {
        setGlobal(hidePerpsOperationBanner(getGlobal(), result));
        if (isOutdated) {
          const feeExceeded = result.error === 'PerpsNetworkFeeChanged';
          if (!isHandedOver && quote.spendBudget && result.stage === 'preparing'
            && (feeExceeded || result.error === 'PerpsQuoteExpired')) {
            await continueAuthorizedOpen(feeExceeded);
          } else {
            actions.preparePerpsTrade({ isConfirming: true });
          }
        }
      } else if (!isHandedOver && selectCurrentAccountId(getGlobal()) === accountId) {
        // A margin change has no toast. In another wallet its banner waits for the user to return.
        actions.showDialog({ message: hasPositionChanged ? 'PerpsPositionChanged' : getPerpsErrorKey(result.error) });
      }
    } else if (isHandedOver) {
      finishPerpsFeedback(result);
    } else {
      // A rejected quote is spent, so the Review screen keeps its figures with the reason, and the user goes back.
      // The receipt can already have replaced the progress, once the deposit went out. The rejection still opens the
      // status; a trade the user already closed gets the same text in a dialog.
      const error = result.error ?? 'PerpsOrderRejected';

      const shownOnReview = updateProgressTrade(tradeId, result.state === 'failed'
        ? { step: 'review', operationId: undefined, error }
        : { step: 'receipt' });

      if (!shownOnReview && result.state === 'failed' && !updateCurrentPerpsTrade(tradeId, { step: 'status' })) {
        actions.showDialog({ message: getPerpsErrorKey(error) });
      }
    }
  }

  // `perpsOperationUpdated` refreshes a completed margin change and a filled order
  if (!isPerpsMarginChange(result.kind) && selectCurrentAccountId(getGlobal()) === accountId
    && !isPerpsOrderCompleted(result, selectCurrentAccountState(getGlobal())?.operations)) {
    actions.loadPerpsSnapshot();
    // The fill update already fetched a close. A subsequent withdrawal can add details to its receipt.
    const isFilledClose = result.kind === 'close' && result.orderId !== undefined && isPerpsTradeFilled(result);
    if (!isFilledClose || result.withdrawalAmount !== undefined) {
      actions.loadPerpsHistory(result.orderId !== undefined ? { source: 'public' } : undefined);
    }
  }

  async function continueAuthorizedOpen(feeExceeded: boolean) {
    if (!canRetry && !feeExceeded) {
      updateCurrentPerpsTrade(trade!.id, { error: 'PerpsQuoteExpired' });
      return;
    }
    const refreshedId = await refreshConfirmedOpen(trade!, actions, feeExceeded);
    const next = getGlobal().perps.trade;
    if (refreshedId && next?.id === trade!.id && next.step === 'password' && next.quote?.id === refreshedId) {
      await submitPerpsTrade(getGlobal(), actions, { enclaveToken, quoteId: refreshedId }, false);
    }
  }
}

/**
 * Starts the swap of an open paid through a route, together with its order. The SDK keeps the authorization for the
 * order, which is signed once the swap delivered, so the session is not released here. The banner of the operation
 * tells the rest.
 */
addActionHandler('submitFuturesRouteOrder', async (global, actions, { enclaveToken, quoteId }) => {
  const { trade } = global.perps;
  const quote = trade?.quote;
  const route = quote?.route;

  // A route pays for an open, or for an increase of the open position
  if (trade?.step !== 'password' || trade.isPreparing || !quote || !route || quote.id !== quoteId
    || (quote.kind !== 'open' && quote.kind !== 'increase') || !isQuoteOfTrade(quote, trade)
    || trade.accountId !== selectCurrentAccountId(global)) {
    actions.releaseEnclaveSession({ enclaveToken });
    return;
  }

  // The password authorized exactly this quote, so one that expired meanwhile is reviewed again
  if (quote.expiresAt <= Date.now()) {
    actions.releaseEnclaveSession({ enclaveToken });
    setGlobal(updatePerpsTrade(global, { step: 'review' }));
    actions.preparePerpsTrade({ isConfirming: true });
    return;
  }

  const blockReason = selectPerpsTradeBlockReason(global, trade.assetId, quote.kind);
  if (blockReason) {
    actions.releaseEnclaveSession({ enclaveToken });
    setGlobal(updatePerpsTrade(global, { step: 'review', error: blockReason }));
    return;
  }

  holdEnclaveSession(enclaveToken);
  setGlobal(updatePerpsTrade(global, { isPreparing: true, error: undefined }));
  try {
    await callApiWithThrow('futuresRouteOrderStart', trade.accountId, enclaveToken, route.quote, {
      kind: quote.kind,
      assetId: quote.assetId,
      // An increase adds to the side of the position, at its leverage
      side: quote.side,
      leverage: quote.leverage,
      price: quote.referencePrice ?? quote.markPrice,
      // The review showed no less than this, so the order is not sent for less
      ...(route.minimum && { minAmount: route.minimum.depositAmount, orderSize: route.minimum.orderSize }),
      ...(quote.previousCollateral && { previousCollateral: quote.previousCollateral }),
      ...(quote.kind === 'increase' && quote.previousSize && { previousSize: quote.previousSize }),
      ...(quote.slippage !== undefined && { slippage: quote.slippage }),
    });
  } catch (err) {
    if (dropEnclaveSessionHold(enclaveToken)) actions.releaseEnclaveSession({ enclaveToken });
    updateCurrentPerpsTrade(trade.id, { step: 'review', isPreparing: undefined, error: getPerpsErrorCode(err) });
    return;
  }

  dropEnclaveSessionHold(enclaveToken);
  const current = getGlobal();
  if (current.perps.trade?.id === trade.id) setGlobal(clearPerpsTrade(current));
});

addActionHandler('preparePerpsWithdrawal', async (global, _, { operationId }) => {
  const accountId = selectCurrentAccountId(global);
  const { trade } = global.perps;
  if (!accountId || trade?.step !== 'status' || trade.operationId !== operationId
    || trade.accountId !== accountId || trade.isPreparing) return;

  // The withdrawal is signed like an order, so it needs trading to be available
  const availability = selectCurrentAccountPerps(global)?.snapshot?.tradingAvailability;
  if (!availability?.isAvailable) {
    setGlobal(updatePerpsTrade(global, { error: availability?.reason ?? 'PerpsUnavailable' }));
    return;
  }

  setGlobal(updatePerpsTrade(global, { isPreparing: true, error: undefined }));

  try {
    const withdrawalAmount = await callApiWithThrow('perpsPrepareWithdrawal', accountId, operationId);
    if (!withdrawalAmount) throw new Error('PerpsUnavailable');

    updateCurrentPerpsTrade(trade.id, {
      step: 'withdrawal',
      operationId,
      withdrawalAmount,
      isPreparing: undefined,
    });
  } catch (err) {
    updateCurrentPerpsTrade(trade.id, { isPreparing: undefined, error: getPerpsErrorCode(err) });
  }
});

addActionHandler('submitPerpsWithdrawal', withEnclaveSessionRelease(async (
  global, actions, { operationId, enclaveToken },
) => {
  const accountId = selectCurrentAccountId(global);
  const { trade } = global.perps;
  const saved = selectCurrentAccountPerpsOperation(global, operationId);
  if (!accountId || saved?.state !== 'partial' || trade?.step !== 'withdrawalPassword'
    || trade.operationId !== operationId || trade.accountId !== accountId) return;

  const operation: ApiPerpsOperation = { ...saved, state: 'running', stage: 'preparing' };

  try {
    persistPerpsSubmission(operation);
  } catch (err) {
    updateCurrentPerpsTrade(trade.id, { step: 'withdrawal', error: getPerpsErrorCode(err) });
    return;
  }

  updateCurrentPerpsTrade(trade.id, { step: 'progress', error: undefined });

  let result: ApiPerpsOperation;
  executingOperationIds.add(operationId);
  try {
    const retried = await callApiWithThrow('perpsRetryWithdrawal', accountId, enclaveToken, operationId);
    if (!retried) throw new Error('PerpsExecutionUnknown');
    result = retried;
  } catch (err) {
    const current = selectAccountPerpsOperation(getGlobal(), accountId, operationId) ?? operation;
    result = getPerpsOperationAfterSubmissionError(current, getPerpsErrorCode(err), true);
  }

  executingOperationIds.delete(operationId);
  actions.apiUpdate({ type: 'perpsOperationUpdated', operation: result });
  if (result.state === 'partial' && updateProgressTrade(trade.id, { step: 'status', error: result.error })) {
    if (PERPS_OUTDATED_QUOTE_ERRORS.some((code) => result.error?.includes(code))) {
      actions.preparePerpsWithdrawal({ operationId });
    }
    return;
  }

  // `perpsOperationUpdated` reads the positions and the trade of a completed order
  if (selectCurrentAccountId(getGlobal()) === accountId
    && !isPerpsOrderCompleted(result, selectCurrentAccountState(getGlobal())?.operations)) {
    actions.loadPerpsSnapshot();
  }
}));

addActionHandler('startPerpsBalanceWithdrawal', (global, actions, payload) => {
  if (payload?.retryOperationId) {
    global = endPerpsFeedbackOf(global, payload.retryOperationId);
    setGlobal(global);
  }

  const accountId = getPerpsBalanceTradeAccountId(global);
  if (!accountId) return;

  const snapshot = selectCurrentAccountPerps(global)?.snapshot;
  if (!snapshot?.tradingAvailability?.isAvailable) {
    if (payload?.retryOperationId) {
      actions.showError({ error: getTranslation(getPerpsErrorKey(snapshot?.tradingAvailability?.reason)) });
    }
    return;
  }

  const previous = selectPerpsOperations(global)?.find((operation) => operation.kind === 'withdraw');
  if (previous?.state === 'completed' && snapshot.timestamp <= previous.createdAt) {
    actions.openPerpsOperation({ operationId: previous.id });
    actions.loadPerpsSnapshot();
    return;
  }

  setGlobal(setPerpsTrade(global, buildPerpsBalanceTrade(accountId, 'balanceWithdrawal')));
  actions.preparePerpsBalanceWithdrawal(payload);
});

// The review opens with the first quote, so a failure before it is a toast
addActionHandler('preparePerpsBalanceWithdrawal', async (global, actions, payload) => {
  const { trade } = global.perps;
  if (trade?.step !== 'balanceWithdrawal' || trade.isPreparing) return;

  const isRefresh = Boolean(trade.balanceWithdrawal);
  setGlobal(updatePerpsTrade(global, { isPreparing: true, error: undefined }));

  try {
    const quote = await callApiWithThrow('perpsPrepareBalanceWithdrawal', trade.accountId);
    if (!quote || quote.accountId !== trade.accountId) throw new Error('PerpsUnavailable');

    // An operation that started meanwhile holds the balance, so the review does not open
    if (!isRefresh && selectPerpsBlockingOperation(getGlobal())) {
      if (getGlobal().perps.trade?.id === trade.id) {
        setGlobal(clearPerpsTrade(getGlobal()));
        actions.showError({ error: getTranslation('PerpsOperationPending') });
      }
      return;
    }

    const hasChanged = isRefresh && !isSameWithdrawal(trade.balanceWithdrawal, quote);
    const isUpdated = updateCurrentPerpsTrade(trade.id, {
      balanceWithdrawal: quote,
      isPreparing: undefined,
      ...(hasChanged && { reviewNotice: 'PerpsBalanceWithdrawalUpdated' }),
    });

    if (isUpdated && payload?.retryOperationId) {
      actions.hidePerpsOperationBanner({ operationId: payload.retryOperationId });
    }

    // The confirmation goes on to the password once the fresh quote shows the amounts the user confirmed
    if (isUpdated && payload?.shouldConfirm && !hasChanged) {
      actions.confirmPerpsBalanceWithdrawal();
    }
  } catch (err) {
    const error = getPerpsErrorCode(err);
    if (isRefresh) {
      updateCurrentPerpsTrade(trade.id, { isPreparing: undefined, error });
    } else if (getGlobal().perps.trade?.id === trade.id) {
      setGlobal(clearPerpsTrade(getGlobal()));
      actions.showError({ error: getTranslation(getPerpsErrorKey(error)) });
    }
  }
});

addActionHandler('confirmPerpsBalanceWithdrawal', (global, actions) => {
  const { trade } = global.perps;
  const quote = trade?.balanceWithdrawal;
  if (trade?.step !== 'balanceWithdrawal' || trade.isPreparing || trade.error || !quote
    || quote.accountId !== trade.accountId || trade.accountId !== selectCurrentAccountId(global)) return;

  const accountPerps = selectCurrentAccountPerps(global);
  const availability = accountPerps?.snapshot?.tradingAvailability;
  if (!availability?.isAvailable || selectPerpsBlockingOperation(global)) {
    setGlobal(updatePerpsTrade(global, { error: availability?.reason ?? 'PerpsOperationPending' }));
    return;
  }

  // The password authorizes exactly the withdrawal on screen, and the SDK holds a quote for a minute only
  if (quote.expiresAt <= Date.now()) {
    actions.preparePerpsBalanceWithdrawal({ shouldConfirm: true });
    return;
  }

  setGlobal(updatePerpsTrade(global, { step: 'balanceWithdrawalPassword', reviewNotice: undefined, error: undefined }));
});

addActionHandler('submitPerpsBalanceWithdrawal', withEnclaveSessionRelease(async (
  global, actions, { enclaveToken },
) => {
  const { trade } = global.perps;
  const quote = trade?.balanceWithdrawal;

  // The trade leaves the password screen when its operation starts, so a repeated confirmation does nothing
  if (trade?.step !== 'balanceWithdrawalPassword' || !quote
    || quote.accountId !== trade.accountId || trade.accountId !== selectCurrentAccountId(global)) return;

  const accountPerps = selectCurrentAccountPerps(global);
  if (selectPerpsBlockingOperation(global)) {
    setGlobal(updatePerpsTrade(global, { step: 'balanceWithdrawal', error: 'PerpsOperationPending' }));
    return;
  }

  const snapshot = accountPerps?.snapshot;
  // A snapshot taken after the quote was made shows whether the balance changed since the review
  if (quote.expiresAt <= Date.now() || (snapshot && snapshot.timestamp > quote.expiresAt - PERPS_QUOTE_LIFETIME
    && !isSameWithdrawal(snapshot.balanceWithdrawal, quote))) {
    setGlobal(updatePerpsTrade(global, { step: 'balanceWithdrawal' }));
    actions.preparePerpsBalanceWithdrawal();
    return;
  }

  const { id: tradeId, accountId } = trade;
  const operation: ApiPerpsOperation = {
    id: generateUniqueId(),
    accountId,
    assetId: PERPS_BALANCE_ASSET_ID,
    kind: 'withdraw',
    state: 'running',
    stage: 'preparing',
    createdAt: Date.now(),
    withdrawalAmount: quote.amount,
    balanceWithdrawal: quote,
  };

  try {
    persistPerpsSubmission(operation);
  } catch (err) {
    updateCurrentPerpsTrade(tradeId, { step: 'balanceWithdrawal', error: getPerpsErrorCode(err) });
    return;
  }

  updateCurrentPerpsTrade(tradeId, { step: 'progress', operationId: operation.id, error: undefined });

  let result: ApiPerpsOperation | undefined;
  try {
    result = await callApiWithThrow('perpsExecuteBalanceWithdrawal', accountId, enclaveToken, quote.id, operation.id);
    if (!result || !isSameOperation(result, operation)) throw new Error('PerpsExecutionUnknown');
  } catch (err) {
    const saved = selectAccountPerpsOperation(getGlobal(), accountId, operation.id) ?? operation;
    result = getPerpsOperationAfterSubmissionError(saved, getPerpsErrorCode(err), false);
  }

  // The handler that stores the operation saves the cache, which may throw, and the progress must still end
  try {
    actions.apiUpdate({ type: 'perpsOperationUpdated', operation: result });
  } finally {
    const isOutdated = result.state === 'failed'
      && PERPS_OUTDATED_QUOTE_ERRORS.some((code) => result.error?.includes(code));
    if (isOutdated) {
      setGlobal(hidePerpsOperationBanner(getGlobal(), result));
      if (updateProgressTrade(tradeId, { step: 'balanceWithdrawal', operationId: undefined })) {
        actions.preparePerpsBalanceWithdrawal();
      }
    } else {
      updateProgressTrade(tradeId, result.state === 'failed'
        ? { step: 'balanceWithdrawal', operationId: undefined, error: result.error ?? 'PerpsWithdrawalRejected' }
        : { step: 'status' });
    }
  }

  if (selectCurrentAccountId(getGlobal()) === accountId) {
    actions.loadPerpsSnapshot();
  }
}));

function restoreSubmittedTrade(trade: PerpsTradeState) {
  const global = getGlobal();
  if (global.perps.trade || selectCurrentAccountId(global) !== trade.accountId) return false;

  setGlobal(setPerpsTrade(global, { ...trade, step: 'review', operationId: undefined }));
  return true;
}

function withDepositToken(trade: PerpsTradeState, depositTokenId: string): PerpsTradeState {
  return { ...trade, depositTokenId, fundingSource: undefined, hasSelectedFundingSource: true };
}

function buildOpenTrade(
  global: ReturnType<typeof getGlobal>,
  accountId: string,
  asset: ApiPerpsMarketAsset,
  side: ApiPerpsPositionSide,
  step: PerpsTradeStep,
  amount = '',
  leverage = Math.min(PERPS_DEFAULT_LEVERAGE, asset.maxLeverage),
): PerpsTradeState {
  return {
    id: generateUniqueId(),
    accountId,
    kind: 'open',
    step,
    assetId: asset.id,
    side,
    amount,
    leverage,
    fundingSource: selectCurrentAccountId(global) === accountId
      && selectIsPerpsBalanceEnough(global, asset.id, leverage, amount) ? 'balance' : undefined,
  };
}

/**
 * Shows the running operation that keeps the account from a new trade of `assetId`: its status when it is an order of
 * that market, or else a toast, for an order of another market or a withdrawal. Returns whether the status opened.
 */
function showPerpsBlockingOperation(
  actions: ReturnType<typeof getActions>, operation: ApiPerpsOperation, assetId: string,
) {
  if (operation.assetId !== assetId) {
    actions.showToast({ message: getTranslation('PerpsOperationPending') });
    return false;
  }

  actions.openPerpsOperation({ operationId: operation.id });
  return true;
}

function isPerpsAssetShown(global: GlobalState, assetId: string) {
  const { navigation } = global.perps;

  return Boolean(global.isFuturesOpen) && navigation.assetId === assetId
    && (navigation.screen === 'market' || navigation.screen === 'position');
}

/**
 * A deposit that the order already sent waits on the Futures balance, so the retried order pays from the balance and
 * does not send the token again
 */
function buildRetriedTrade(
  operation: ApiPerpsOperation, quote: ApiPerpsQuote, position?: ApiPerpsAccountPosition,
): ActionPayloads['startPerpsTrade'] | undefined {
  const { kind, assetId } = operation;
  if (kind === 'withdraw' || kind === 'leverage') return undefined;
  if (position && position.side !== quote.side) return undefined;
  if (isPerpsMarginChange(kind)) {
    if (operation.state !== 'failed' || quote.kind !== kind
      || position?.raw.leverage.type !== 'isolated' || quote.leverage !== position.raw.leverage.value) return undefined;

    const amount = kind === 'marginRemoval'
      ? Big(position.collateral).minus(quote.paymentAmount)
      : Big(position.collateral).plus(quote.marginTopUp?.amount ?? quote.paymentAmount);
    return amount.gt(0) ? { kind: 'margin', assetId, amount: amount.toFixed() } : undefined;
  }
  if (kind === 'close') return position ? { kind: 'close', assetId } : undefined;

  const hasDepositLanded = Boolean(operation.depositTxHash);
  const depositTokenId = hasDepositLanded ? undefined : quote.swapDeposit?.tokenId;
  const change = Big(quote.inputAmount).minus(quote.previousCollateral ?? 0).abs();
  if (!position) {
    if (kind === 'reduce') return undefined;

    return {
      kind: 'open',
      assetId,
      side: quote.side,
      form: {
        amount: roundPerpsFormAmount(quote.spendBudget
          ? (hasDepositLanded ? Big(quote.paymentAmount).minus(quote.bridgeFee) : Big(quote.spendBudget)) : change),
        leverage: quote.leverage,
        depositTokenId,
        ...(hasDepositLanded && { isPaidFromBalance: true }),
      },
    };
  }

  const current = Big(position.collateral);
  const target = operation.error === 'PerpsPartialFill' ? Big(quote.inputAmount)
    : kind === 'reduce' ? current.minus(change) : current.plus(change);

  return {
    kind: 'edit',
    assetId,
    form: {
      amount: roundPerpsFormAmount(target.gt(0) ? target : Big(0)),
      ...(kind !== 'reduce' && { depositTokenId }),
      ...(kind !== 'reduce' && hasDepositLanded && { isPaidFromBalance: true }),
    },
  };
}

function roundPerpsFormAmount(amount: Big) {
  return amount.round(PERPS_AMOUNT_DECIMALS, Big.roundDown).toFixed();
}

/** Applies the result of an execution while its progress is on screen. Its receipt or status may have replaced it. */
function updateProgressTrade(tradeId: string, update: Partial<PerpsTradeState>) {
  const { trade } = getGlobal().perps;
  if (trade?.id !== tradeId || (trade.step !== 'progress'
    && !(trade.kind === 'margin' && trade.step === 'receipt' && update.step === 'review'))) return false;

  return updateCurrentPerpsTrade(tradeId, update);
}

/** The trade is still open with the inputs of `draft`, so a reply for that draft belongs to it */
function isCurrentDraft(tradeId: string, draft: ApiPerpsDraftRequest) {
  const current = getGlobal().perps.trade;

  return current?.id === tradeId && areDeepEqual(buildTradeDraft(current), draft);
}

/** The draft the form would send now, including the swap deposit token when one is selected */
function buildTradeDraft(trade: PerpsTradeState) {
  const { slippage } = getGlobal().perps;

  return buildPerpsDraft(trade, { depositFrom: readSwapDeposit(trade), slippage });
}

function isSwapIncrease(trade: PerpsTradeState) {
  if (!trade.currentCollateral) return false;

  return Big(trade.amount || 0).gt(trade.currentCollateral);
}

// The edit field is the new collateral. Only an increase deposits; a reduce releases margin to the wallet.
function isSwapDepositTrade(trade: PerpsTradeState) {
  return Boolean(trade.depositTokenId) && (trade.kind === 'open'
    || ((trade.kind === 'edit' || trade.kind === 'margin') && isSwapIncrease(trade)));
}

function readSwapDeposit(trade: PerpsTradeState) {
  if (!isSwapDepositTrade(trade)) return undefined;

  const asset = getGlobal().perps.depositAssets?.find((item) => item.tokenId === trade.depositTokenId);
  if (!asset) return undefined;

  // The dollars a token that pays through a route is spent for buy it at its price, also for an increase, whose
  // payment is then quoted with every estimate
  const isPricedNow = trade.kind === 'open' || isPerpsRouteDepositAsset(asset);

  return {
    tokenId: asset.tokenId,
    symbol: asset.symbol,
    decimals: asset.decimals,
    ...(isPricedNow ? { priceUsd: asset.priceUsd } : { deferQuoteUntilReview: true }),
    blockchain: asset.blockchain,
    ...(asset.contract ? { contract: asset.contract } : undefined),
  };
}

function isQuoteOfTrade(quote: ApiPerpsQuote, trade: PerpsTradeState) {
  const { accountId, assetId, withdrawToWallet } = trade;
  if (trade.kind === 'margin' || isPerpsMarginChange(quote.kind)) {
    if (trade.kind !== 'margin' || !isPerpsMarginChange(quote.kind)
      || !quote.marginTopUp || quote.side !== trade.side || quote.leverage !== trade.leverage
      || !isPerpsAmountEqual(trade.amount, quote.inputAmount)
      || !isPerpsAmountEqual(trade.currentCollateral, quote.previousCollateral)) return false;
    const delta = Big(trade.amount).minus(trade.currentCollateral!);
    const isSourceValid = delta.lt(0) || (!trade.depositTokenId && trade.fundingSource !== 'bridge')
      ? quote.funding === 'balance'
      : trade.depositTokenId ? isPerpsSwapFunding(quote.funding) && quote.swapDeposit?.tokenId === trade.depositTokenId
        : quote.funding === undefined && !quote.swapDeposit;
    if (!isSourceValid || !delta.abs().eq(quote.marginTopUp.amount ?? quote.paymentAmount)
      || delta.eq(0) || delta.lt(0) !== (quote.kind === 'marginRemoval')
      || (quote.id && quote.marginTopUp.error)) return false;
  }
  return quote.accountId === accountId && quote.assetId === assetId
    && (quote.kind !== 'close' || (quote.withdrawToWallet !== false) === (withdrawToWallet !== false));
}

function isCurrentTradePreparation(trade: PerpsTradeState, draft: ApiPerpsDraftRequest) {
  const global = getGlobal();
  const current = global.perps.trade;

  return current?.id === trade.id && current.accountId === trade.accountId
    && selectCurrentAccountId(global) === trade.accountId && current.step === trade.step
    && (trade.step !== 'form' || current.isPreparing)
    && current.quote?.id === trade.quote?.id && areDeepEqual(buildTradeDraft(current), draft);
}

function buildInitialOperation(
  accountId: string,
  quote: ApiPerpsQuote,
  kind: ApiPerpsOperationKind,
): ApiPerpsOperation {
  return {
    id: generateUniqueId(),
    accountId,
    assetId: quote.assetId,
    kind,
    withdrawToWallet: quote.withdrawToWallet,
    state: 'running',
    stage: 'preparing',
    createdAt: Date.now(),
    withdrawalRequestedAmount: quote.kind === 'reduce' && quote.modify?.depositAmount !== undefined
      ? String(quote.modify.depositAmount)
      : undefined,
  };
}
