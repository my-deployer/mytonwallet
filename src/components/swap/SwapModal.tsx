import React, {
  memo, useEffect, useMemo, useState,
} from '../../lib/teact/teact';
import { getActions, withGlobal } from '../../global';

import type {
  ApiActivity, ApiBaseCurrency, ApiFuturesRouteOrderKind, ApiSwapRouteOperation, ApiSwapRouteType,
} from '../../api/types';
import type { Account, GlobalState, UserSwapToken, UserToken } from '../../global/types';
import { SwapState, SwapType } from '../../global/types';

import { SENSITIVE_DATA_MASK } from '../../config';
import {
  selectCurrentAccount,
  selectCurrentAccountId,
  selectCurrentAccountState,
  selectHasMultipleAccounts,
  selectSwapRoute,
  selectSwapTokens,
  selectSwapType,
  selectTradeCardCurrencies,
} from '../../global/selectors';
import { getAssetAmountFractionDigits } from '../../util/assetPrecision';
import { getDoesUsePinPad } from '../../util/biometrics';
import buildClassName from '../../util/buildClassName';
import { formatCurrencyExtended } from '../../util/formatNumber';
import getTestId from '../../util/getTestId';
import { getIsViewAccountDisabled } from '../../util/isViewAccount';
import resolveSlideTransitionName from '../../util/resolveSlideTransitionName';
import buildSwapSuccessToast from './helpers/buildSwapSuccessToast';

import useCurrentOrPrev from '../../hooks/useCurrentOrPrev';
import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';
import useModalTransitionKeys from '../../hooks/useModalTransitionKeys';
import useSuccessToastCompletion from '../successToast/hooks/useSuccessToastCompletion';

import AccountSwitcherPill from '../common/AccountSwitcherPill';
import AccountSwitcherSlide from '../common/AccountSwitcherSlide';
import TokenSelector from '../common/TokenSelector';
import TransactionBanner from '../common/TransactionBanner';
import Modal from '../ui/Modal';
import ModalHeader from '../ui/ModalHeader';
import Transition from '../ui/Transition';
import SwapBlockchain from './SwapBlockchain';
import SwapInitial from './SwapInitial';
import SwapMfaConfirm from './SwapMfaConfirm';
import SwapPassword from './SwapPassword';
import SwapRouteDetails from './SwapRouteDetails';
import SwapRouteProgress from './SwapRouteProgress';
import SwapWaitTokens from './SwapWaitTokens';
import TokenTrade from './TokenTrade';

import modalStyles from '../ui/Modal.module.scss';
import styles from './Swap.module.scss';

// The secret reads of one swap: the backend auth token, the signature and the submit
const SWAP_AUTH_USAGES = 3;

interface StateProps {
  currentSwap: GlobalState['currentSwap'];
  swapType: SwapType;
  swapRoute: ApiSwapRouteType;
  swapTokens?: UserSwapToken[];
  activityById?: Record<string, ApiActivity>;
  /** The swap route the `RouteProgress` screen shows */
  routeOperation?: ApiSwapRouteOperation;
  /**
   * The route that waits for the user on the `RouteFinish` screen is a Futures route order, whose order is next: one
   * that opens a position, or one that adds to it
   */
  futuresRouteFinishKind?: ApiFuturesRouteOrderKind;
  accountChains?: Account['byChain'];
  accountId?: string;
  accountTitle?: string;
  hasMultipleAccounts?: boolean;
  tradeCardCurrencies: ApiBaseCurrency[];
  isSensitiveDataHidden?: true;
}

function SwapModal({
  currentSwap: {
    state,
    tokenInId,
    tokenOutId,
    amountIn = '0',
    amountOut = '0',
    isLoading,
    error,
    activityId,
    toAddress,
    payinAddress,
    payoutAddress,
    payinExtraId,
    isManualDepositRequired,
    currentCexLabel,
    needsBatch,
    tradeDirection,
    tradeAmount,
    isMaxAmount,
    swapRoute: routeQuote,
    routeHopsLeft = 1,
    mintCardType,
  },
  swapType,
  swapRoute,
  swapTokens,
  activityById,
  routeOperation,
  futuresRouteFinishKind,
  accountChains,
  accountId,
  accountTitle,
  hasMultipleAccounts,
  tradeCardCurrencies,
  isSensitiveDataHidden,
}: StateProps) {
  const {
    cancelSwap,
    setSwapScreen,
    submitSwap,
    submitSwapCex,
    submitSwapRoute,
    finishSwapRoute,
    addSwapToken,
    setSwapTokenIn,
    setSwapTokenOut,
    switchSwapAccount,
    setTradeCardCurrency,
    setTradeAmount,
  } = getActions();
  const lang = useLang();

  const isOpen = state !== SwapState.None;
  // A closing modal keeps showing the tokens it was open with
  const renderedSwapTokens = useCurrentOrPrev(swapTokens, true, isOpen);

  const tokenIn = useMemo(
    () => renderedSwapTokens?.find((token) => token.tokenId === tokenInId),
    [tokenInId, renderedSwapTokens],
  );

  const tokenOut = useMemo(
    () => renderedSwapTokens?.find((token) => token.tokenId === tokenOutId),
    [renderedSwapTokens, tokenOutId],
  );

  const [renderedTransactionAmountIn, setRenderedTransactionAmountIn] = useState(amountIn);
  const [renderedTransactionAmountOut, setRenderedTransactionAmountOut] = useState(amountOut);
  const [renderedTransactionTokenIn, setRenderedTransactionTokenIn] = useState(tokenIn);
  const [renderedTransactionTokenOut, setRenderedTransactionTokenOut] = useState(tokenOut);
  const [renderedActivity, setRenderedActivity] = useState<ApiActivity | undefined>();
  const renderedCexLabel = renderedActivity?.kind === 'swap'
    ? renderedActivity.cexLabel ?? currentCexLabel
    : currentCexLabel;

  useEffect(() => {
    if (!isOpen || !activityId || !activityById?.[activityId]) {
      setRenderedActivity(undefined);
      return;
    }

    const activity = activityById[activityId];
    setRenderedActivity(activity);

    if (activity.kind === 'swap' && swapType === SwapType.CrosschainToWallet) {
      const status = activity.cex?.status;
      if (status === 'exchanging' || status === 'confirming') {
        setSwapScreen({ state: SwapState.Complete });
      }
    }
  }, [activityById, activityId, isOpen, swapType]);

  const handleTransferSubmit = useLastCallback((enclaveToken: string) => {
    setRenderedTransactionAmountIn(amountIn);
    setRenderedTransactionAmountOut(amountOut);
    setRenderedTransactionTokenIn(tokenIn);
    setRenderedTransactionTokenOut(tokenOut);

    if (routeQuote) {
      submitSwapRoute({ enclaveToken });
      return;
    }

    if (swapRoute === 'dex') {
      submitSwap({ enclaveToken });
      return;
    }

    submitSwapCex({ enclaveToken });
  });

  const handleRouteFinish = useLastCallback((enclaveToken: string) => {
    finishSwapRoute({ enclaveToken });
  });

  const handleBackClick = useLastCallback(() => {
    if (state === SwapState.Password) {
      if (swapType === SwapType.CrosschainFromWallet) {
        setSwapScreen({ state: SwapState.Blockchain });
      } else {
        setSwapScreen({ state: SwapState.Initial });
      }
      return;
    }

    if (state === SwapState.SelectTokenTo || state === SwapState.SelectTokenFrom) {
      setSwapScreen({ state: SwapState.Initial });
    }

    if (state === SwapState.Blockchain) {
      setSwapScreen({ state: SwapState.Initial });
    }
  });

  const handleModalClose = useLastCallback(() => {
    cancelSwap({ shouldReset: true });
    updateNextKey();
  });

  const handleModalCloseWithReset = useLastCallback(() => {
    cancelSwap({ shouldReset: true });
  });

  const getSuccessToast = useLastCallback(() => buildSwapSuccessToast(lang, {
    tokenIn: renderedTransactionTokenIn!,
    tokenOut: renderedTransactionTokenOut!,
    amountIn: renderedTransactionAmountIn,
    amountOut: renderedTransactionAmountOut,
    isOnChain: swapRoute === 'dex',
    activityId,
    isSensitiveDataHidden,
  }));
  const shownState = useSuccessToastCompletion(
    state, state === SwapState.Complete, getSuccessToast, handleModalCloseWithReset,
  );
  const { renderingKey, nextKey, updateNextKey } = useModalTransitionKeys(shownState, isOpen);

  const handleTokenSelect = useLastCallback((token: UserSwapToken | UserToken) => {
    addSwapToken({ token: token as UserSwapToken });
    // eslint-disable-next-line @typescript-eslint/no-unsafe-enum-comparison
    const setToken = renderingKey === SwapState.SelectTokenTo ? setSwapTokenOut : setSwapTokenIn;
    setToken({ tokenId: token.tokenId });

    if (tradeDirection) {
      setTradeCardCurrency({});
      // The paying amount depends on the counter token: its price and whether the pair can be quoted by the buy amount.
      // A sold 100% stays the maximum, which the estimate of the new pair reduces by its own fee.
      setTradeAmount({ amount: tradeAmount, isMaxAmount });
    }
  });

  const handleFiatSelect = useLastCallback((currency: ApiBaseCurrency) => {
    setTradeCardCurrency({ currency });
  });

  // The mint waits for the swapped tokens on its own account
  const canSwitchAccount = hasMultipleAccounts && !mintCardType;

  const handleOpenAccountSelector = useLastCallback(() => {
    setSwapScreen({ state: SwapState.SelectAccount });
  });

  const handleSelectAccount = useLastCallback((nextAccountId: string) => {
    switchSwapAccount({ accountId: nextAccountId });
  });

  const handleSelectAccountBack = useLastCallback(() => {
    setSwapScreen({ state: SwapState.Initial });
  });

  function renderSwapShortInfo(
    bannerTokenIn = tokenIn,
    bannerTokenOut = tokenOut,
    bannerAmountIn = amountIn,
    bannerAmountOut = amountOut,
    shouldHideAmounts = false,
  ) {
    if (!bannerTokenIn || !bannerTokenOut || !bannerAmountIn || !bannerAmountOut) return undefined;

    const formatAmount = (amount: string, token: UserSwapToken) => (shouldHideAmounts
      ? `${SENSITIVE_DATA_MASK} ${token.symbol ?? ''}`
      : formatCurrencyExtended(
        amount, token.symbol ?? '', true, getAssetAmountFractionDigits(token, Math.abs(Number(amount))),
      ));

    return (
      <TransactionBanner
        tokenIn={bannerTokenIn}
        withChainIcon
        tokenOut={bannerTokenOut}
        text={formatAmount(bannerAmountIn, bannerTokenIn)}
        secondText={formatAmount(bannerAmountOut, bannerTokenOut)}
        className={!getDoesUsePinPad() ? styles.transactionBanner : undefined}
      />
    );
  }

  function renderContent(isActive: boolean, isFrom: boolean, currentKey: SwapState) {
    switch (currentKey) {
      case SwapState.Initial:
        if (tradeDirection) {
          return <TokenTrade key={accountId} isActive={isActive} />;
        }

        return (
          <>
            <div
              className={buildClassName(styles.initialHeader, canSwitchAccount && styles.initialHeaderWithSwitcher)}
            >
              <ModalHeader
                title={lang('Trade')}
                closeButtonTestId={isActive ? getTestId('nav_close') : undefined}
                onClose={cancelSwap}
              />
              {canSwitchAccount && accountId && (
                <AccountSwitcherPill
                  accountId={accountId}
                  title={accountTitle}
                  className={styles.accountPill}
                  onClick={handleOpenAccountSelector}
                />
              )}
            </div>
            <SwapInitial key={accountId} isActive={isActive} />
          </>
        );
      case SwapState.SelectAccount:
        return (
          <AccountSwitcherSlide
            isActive={isActive}
            getIsAccountDisabled={getIsViewAccountDisabled}
            onAccountSelect={handleSelectAccount}
            onBack={handleSelectAccountBack}
            onClose={handleModalCloseWithReset}
          />
        );
      case SwapState.Blockchain:
        return (
          <SwapBlockchain
            isActive={isActive}
            toAddress={toAddress}
            tokenIn={tokenIn}
            tokenOut={tokenOut}
            swapType={swapType}
            cexLabel={currentCexLabel}
          />
        );
      case SwapState.WaitTokens:
        return (
          <SwapWaitTokens
            isActive={isActive}
            tokenIn={renderedTransactionTokenIn}
            tokenOut={renderedTransactionTokenOut}
            amountIn={renderedTransactionAmountIn}
            amountOut={renderedTransactionAmountOut}
            payinAddress={payinAddress}
            payoutAddress={payoutAddress}
            payinExtraId={payinExtraId}
            isManualDepositRequired={isManualDepositRequired}
            cexLabel={renderedCexLabel}
            accountChains={accountChains}
            activity={renderedActivity}
            onClose={handleModalCloseWithReset}
          />
        );
      case SwapState.Password:
        return (
          <SwapPassword
            isActive={isActive}
            isLoading={isLoading}
            needsBatch={needsBatch}
            hasSticker={!routeQuote}
            error={error}
            // Each hop of a route may read the secret as a swap does
            extraAuthUsages={routeQuote ? routeQuote.hops.length * SWAP_AUTH_USAGES - 1 : undefined}
            onAuthorize={handleTransferSubmit}
            onBack={handleBackClick}
          >
            {renderSwapShortInfo()}
            {routeQuote && <SwapRouteDetails route={routeQuote} tokens={renderedSwapTokens} />}
          </SwapPassword>
        );
      case SwapState.RouteFinish:
        return (
          <SwapPassword
            isActive={isActive}
            isLoading={isLoading}
            hasSticker
            error={error}
            extraAuthUsages={routeHopsLeft * SWAP_AUTH_USAGES - 1}
            titleKey={futuresRouteFinishKind ? 'Confirm' : undefined}
            submitLabel={lang('Continue')}
            onAuthorize={handleRouteFinish}
            onBack={handleModalCloseWithReset}
          >
            <p className={styles.cexDescription}>
              {lang(futuresRouteFinishKind === 'increase' ? '$futures_route_increase_finish_description'
                : futuresRouteFinishKind ? '$futures_route_finish_description' : '$swap_route_finish_description')}
            </p>
          </SwapPassword>
        );
      case SwapState.RouteProgress: {
        const { route } = routeOperation ?? {};
        const findToken = (tokenId: string) => renderedSwapTokens?.find((token) => token.tokenId === tokenId);
        return (
          <SwapRouteProgress
            isActive={isActive}
            operation={routeOperation}
            isSensitiveDataHidden={isSensitiveDataHidden}
            onClose={handleModalCloseWithReset}
          >
            {/* A route shows as an activity does, so its amounts hide with the others */}
            {route && renderSwapShortInfo(
              findToken(route.from.tokenId),
              findToken(route.to.tokenId),
              route.fromAmount,
              route.receivedAmount ?? route.toAmount,
              isSensitiveDataHidden,
            )}
          </SwapRouteProgress>
        );
      }
      case SwapState.ConfirmMfa:
        return (
          <SwapMfaConfirm
            isActive={isActive}
            onClose={handleModalCloseWithReset}
          >
            {renderSwapShortInfo(
              renderedTransactionTokenIn,
              renderedTransactionTokenOut,
              renderedTransactionAmountIn,
              renderedTransactionAmountOut,
            )}
          </SwapMfaConfirm>
        );
      case SwapState.SelectTokenFrom:
      case SwapState.SelectTokenTo:
        return (
          <TokenSelector
            isActive={isActive}
            shouldUseSwapTokens
            // The Buy / Sell browser lists every asset as selectable; the pair is checked after the choice
            shouldFilter={!tradeDirection && currentKey === SwapState.SelectTokenTo}
            isSwapOut={currentKey === SwapState.SelectTokenTo}
            tradeDirection={tradeDirection}
            fiatCurrencies={tradeDirection ? tradeCardCurrencies : undefined}
            onTokenSelect={handleTokenSelect}
            onFiatSelect={handleFiatSelect}
            onBack={handleBackClick}
            onClose={handleModalCloseWithReset}
          />
        );
    }
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={cancelSwap}
      dialogClassName={styles.modalDialog}
      hasCloseButton
      onCloseAnimationEnd={handleModalClose}
    >
      <Transition
        name={resolveSlideTransitionName()}
        className={buildClassName(
          modalStyles.transition,
          // The Buy / Sell top card spans the whole slide, so no scrollbar gutter is reserved beside it
          !tradeDirection && modalStyles.transition_stableScroll,
          'custom-scroll',
        )}
        slideClassName={modalStyles.transitionSlide}
        activeKey={renderingKey}
        nextKey={nextKey}
        onStop={updateNextKey}
      >
        {renderContent}
      </Transition>
    </Modal>
  );
}

export default memo(withGlobal((global): StateProps => {
  const accountState = selectCurrentAccountState(global);
  const account = selectCurrentAccount(global);
  const activityById = accountState?.activities?.byId;
  const { routeOperationId } = global.currentSwap;
  const routeOperation = routeOperationId
    ? accountState?.operations?.find(({ id }) => id === routeOperationId)
    : undefined;

  return {
    currentSwap: global.currentSwap,
    swapType: selectSwapType(global),
    swapRoute: selectSwapRoute(global),
    // The list covers the whole swap catalog, so it is built only while the swap is open
    swapTokens: global.currentSwap.state !== SwapState.None ? selectSwapTokens(global) : undefined,
    activityById,
    routeOperation: routeOperation?.kind === 'swapRoute' ? routeOperation : undefined,
    futuresRouteFinishKind: routeOperation?.kind === 'futuresRouteOrder' ? routeOperation.order.kind : undefined,
    accountChains: account?.byChain,
    accountId: selectCurrentAccountId(global),
    accountTitle: account?.title,
    hasMultipleAccounts: selectHasMultipleAccounts(global),
    tradeCardCurrencies: selectTradeCardCurrencies(global),
    isSensitiveDataHidden: global.settings.isSensitiveDataHidden,
  };
})(SwapModal));
