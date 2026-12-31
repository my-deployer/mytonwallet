import { useEffect, useRef, useState } from '../../../lib/teact/teact';
import { getActions } from '../../../global';

import type { PerpsTradeState } from '../../../global/types';

import { hasPerpsAmount, isPerpsTradeReducing, isRetryablePerpsPreviewError } from '../../../global/helpers/perps';
import { SECOND } from '../../../util/dateFormat';

import useEffectWithPrevDeps from '../../../hooks/useEffectWithPrevDeps';
import useInterval from '../../../hooks/useInterval';
import useIsPageVisible from '../../../hooks/useIsPageVisible';
import useLastCallback from '../../../hooks/useLastCallback';
import { useStateRef } from '../../../hooks/useStateRef';

const FUNDING_REFRESH_INTERVAL = 30 * SECOND;
const PREVIEW_DEBOUNCE = 300;
const PREVIEW_REFRESH_INTERVAL = 10 * SECOND;
const MAX_PREVIEW_REFRESH_INTERVAL = 60 * SECOND;

/**
 * Refreshes an edit when its draft or fill price changes. A 10-second recheck starts after the last preview so
 * a slow estimate is not replaced before it arrives. Insufficient liquidity keeps the ten-second recheck active.
 * Other retryable errors double its interval up to a minute. A payment notice or any other error stops the refresh
 * until the form, the Arbitrum balances or the balance of the picked swap deposit token change. The estimate also
 * waits while the leverage sheet or the token picker covers the form.
 *
 * Opens retry on the first usable book after a failure, with a ten-second fallback while waiting.
 * Otherwise they validate the budget after typing and refresh the minimum every 30 seconds. Wallet deposits also
 * refresh their gas reserve independently of typing. An increase paid through a route quotes a swap with each
 * estimate, so it keeps to the 30 seconds of an open and does not follow the fill price.
 * An edit reloads the requirements on a balance change or return to the form if empty or waiting for funds.
 */
export default function usePerpsTradeQuotes(
  trade: PerpsTradeState,
  isActive: boolean,
  usdcBalance: bigint,
  ethBalance: bigint,
  depositBalance: bigint,
  isPaused?: boolean,
  hasFundingBlock?: boolean,
  depositPrice?: number,
) {
  const { loadPerpsTradePreview, loadPerpsFundingRequirements } = getActions();

  const isPageVisible = useIsPageVisible();

  const [failureCount, setFailureCount] = useState(0);
  const {
    amount, fraction, leverage, fundingSource, depositTokenId, error, isPreviewLoading, preview,
  } = trade;
  const fundingError = isPerpsTradeReducing(trade) ? undefined : trade.fundingError;
  const isRetryableError = isRetryablePerpsPreviewError(trade);
  const isVisible = isActive && isPageVisible && trade.step === 'form';
  const isOpen = trade.kind === 'open';
  const shouldCheckBudget = isOpen && (hasPerpsAmount(amount) || Boolean(depositTokenId));
  const shouldQuote = (trade.kind === 'edit' || trade.kind === 'margin' || shouldCheckBudget)
    && isVisible && !isPaused && !trade.isPreparing;
  const shouldRefreshWallet = trade.kind === 'open' && isVisible && fundingSource !== 'balance' && !depositTokenId;
  const canRefresh = shouldQuote && (!isOpen || hasPerpsAmount(amount))
    && !isPreviewLoading && !hasFundingBlock && !fundingError;
  const isRouted = Boolean(preview?.route);
  const hasBookError = error === 'PerpsBookUnavailable' || error === 'Insufficient liquidity'
    || error === 'PerpsOrderSizeRounding';
  const canRefreshPrice = canRefresh && (hasBookError || (!isOpen && !error));

  // A new payment source is a choice from a menu, so its quote does not wait for more typing
  const prevFundingSourceRef = useRef(fundingSource);
  const errorRef = useStateRef(error);
  useEffectWithPrevDeps(([wasPreparing]) => {
    if (!shouldQuote || (wasPreparing && errorRef.current)) return undefined;

    const isFundingChange = prevFundingSourceRef.current !== fundingSource;
    prevFundingSourceRef.current = fundingSource;

    const timeout = window.setTimeout(loadPerpsTradePreview, isFundingChange ? 0 : PREVIEW_DEBOUNCE);
    return () => window.clearTimeout(timeout);
  }, [
    trade.isPreparing, shouldQuote, errorRef, trade.id, trade.side, trade.withdrawToWallet, amount, fraction, leverage,
    fundingSource, depositTokenId, depositPrice, usdcBalance, ethBalance, depositBalance, loadPerpsTradePreview,
  ]);

  const lastBookPrice = useRef(trade.previewBookPrice);
  useEffect(() => {
    if (!canRefreshPrice || isRouted) return;
    if (isOpen ? !trade.previewBookPrice : trade.previewBookPrice === lastBookPrice.current) return;
    lastBookPrice.current = trade.previewBookPrice;
    loadPerpsTradePreview();
  }, [canRefreshPrice, isOpen, isRouted, trade.previewBookPrice, loadPerpsTradePreview]);

  // Each finished request sets the next interval: a temporary failure doubles it, and any other result restores 10
  // seconds. A repeated error leaves `error` unchanged, so the end of the request is what counts as a failure.
  useEffectWithPrevDeps(([prevIsPreviewLoading]) => {
    if (!prevIsPreviewLoading || isPreviewLoading) return;

    setFailureCount((count) => (isRetryableError ? count + 1 : 0));
  }, [isPreviewLoading, isRetryableError]);

  const refreshInterval = Math.min(PREVIEW_REFRESH_INTERVAL * 2 ** failureCount, MAX_PREVIEW_REFRESH_INTERVAL);
  const shouldRefresh = canRefreshPrice || (canRefresh && (isRetryableError
    || (isOpen && (!error || error === 'PerpsAmountTooSmall' || error === 'PerpsOrderTooSmall'))));
  const interval = isOpen || (isRouted && !isRetryableError) ? FUNDING_REFRESH_INTERVAL : refreshInterval;
  const delay = hasBookError && !isRouted ? PREVIEW_REFRESH_INTERVAL : interval;
  useInterval(loadPerpsTradePreview, shouldRefresh ? delay : undefined, true);

  // The trade loads its requirements when it starts, so the first render does not load them again
  useInterval(loadPerpsFundingRequirements, shouldRefreshWallet ? FUNDING_REFRESH_INTERVAL : undefined, true);
  const isEmptyForm = !preview && !isPreviewLoading && !hasPerpsAmount(amount);
  const reloadFundingRequirements = useLastCallback(() => {
    if (shouldRefreshWallet || (trade.kind === 'edit' && (hasFundingBlock || fundingError || isEmptyForm))) {
      loadPerpsFundingRequirements();
    }
  });

  useEffectWithPrevDeps(([wasVisible]) => {
    if (wasVisible !== undefined && isVisible) reloadFundingRequirements();
  }, [isVisible, usdcBalance, ethBalance, reloadFundingRequirements]);
}
