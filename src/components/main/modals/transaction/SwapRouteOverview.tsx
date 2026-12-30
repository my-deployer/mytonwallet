import React, { memo, useMemo } from '../../../../lib/teact/teact';
import { getActions } from '../../../../global';

import type { ApiSwapActivity, ApiSwapRouteOperation, ApiSwapRouteSummary } from '../../../../api/types';
import type { SwapActivityTokens } from './helpers/swapActivity';

import { SENSITIVE_DATA_MASK, UNKNOWN_TOKEN } from '../../../../config';
import { getAssetAmountFractionDigits } from '../../../../util/assetPrecision';
import { formatCurrency } from '../../../../util/formatNumber';
import { getRouteHopDisplays, getSwapDisplay } from '../../../../util/swap/route';
import operationViews from '../../../swap/operationViews';
import { getRouteStepState, resolveSwapActivityToken } from './helpers/swapActivity';

import useLang from '../../../../hooks/useLang';
import useLastCallback from '../../../../hooks/useLastCallback';

import { OperationStepList } from '../../../common/OperationSteps';
import SwapTokensInfo from '../../../common/SwapTokensInfo';
import Button from '../../../ui/Button';

import modalStyles from '../../../ui/Modal.module.scss';
import styles from './TransactionModal.module.scss';

interface OwnProps extends SwapActivityTokens {
  activity: ApiSwapActivity;
  route: ApiSwapRouteSummary;
  /** Present on the device that runs the route */
  operation?: ApiSwapRouteOperation;
  isSwapDisabled?: boolean;
  isSensitiveDataHidden?: true;
  onTokenClick: (tokenId: string) => void;
  onClose: NoneToVoidFunction;
}

/** A route as the one swap the user made, with the steps it takes */
function SwapRouteOverview({
  activity,
  route,
  operation,
  swapTokensByTokenId,
  tokensByTokenId,
  isSwapDisabled,
  isSensitiveDataHidden,
  onTokenClick,
  onClose,
}: OwnProps) {
  const { startSwap } = getActions();

  const lang = useLang();

  const { from, to, fromAmount, toAmount, isPending, isOnHold } = getSwapDisplay(activity);
  const isWaitingForUser = operation?.state === 'needsAuthorization';
  const fromToken = resolveSwapActivityToken({ swapTokensByTokenId, tokensByTokenId }, from);
  const toToken = resolveSwapActivityToken({ swapTokensByTokenId, tokensByTokenId }, to);

  const steps = useMemo(() => {
    const getToken = (tokenId: string) => (
      resolveSwapActivityToken({ swapTokensByTokenId, tokensByTokenId }, tokenId)
    );
    const getSymbol = (tokenId: string) => getToken(tokenId)?.symbol ?? UNKNOWN_TOKEN.symbol;
    const formatAmount = (amount: string, tokenId: string, isEstimated: boolean) => {
      const formattedAmount = isSensitiveDataHidden
        ? `${SENSITIVE_DATA_MASK} ${getSymbol(tokenId)}`
        : formatCurrency(amount, getSymbol(tokenId), getAssetAmountFractionDigits(getToken(tokenId) ?? {}, amount));
      return isEstimated ? `≈ ${formattedAmount}` : formattedAmount;
    };

    return getRouteHopDisplays(route).map((hop, index) => {
      const amounts = [
        formatAmount(hop.fromAmount, hop.from, hop.isFromAmountEstimated),
        formatAmount(hop.toAmount, hop.to, hop.isToAmountEstimated),
      ].join(' → ');

      return {
        id: String(index),
        title: `${getSymbol(hop.from)} → ${getSymbol(hop.to)}`,
        detail: hop.venueName ? `${hop.venueName} · ${amounts}` : amounts,
        state: getRouteStepState(hop.state, isWaitingForUser),
      };
    });
  }, [isSensitiveDataHidden, isWaitingForUser, route, swapTokensByTokenId, tokensByTokenId]);

  const handleContinueClick = useLastCallback(() => {
    onClose();
    operationViews.swapRoute.finish(operation!);
  });

  const handleSwapAgainClick = useLastCallback(() => {
    onClose();
    startSwap({ tokenInId: fromToken!.tokenId, tokenOutId: toToken!.tokenId, amountIn: fromAmount });
  });

  /** What the list tells of the step the route stands at */
  function getStatus() {
    if (route.isUncertain) return lang('$swap_route_hop_uncertain');
    if (isWaitingForUser) return lang('$swap_route_needs_confirmation');
    return lang(isOnHold ? 'On Hold' : 'In Progress');
  }

  function renderFooterButton() {
    if (isWaitingForUser) {
      return <Button isPrimary className={styles.button} onClick={handleContinueClick}>{lang('Continue')}</Button>;
    }

    if (isPending || isSwapDisabled || !fromToken || !toToken) return undefined;

    return <Button className={styles.button} onClick={handleSwapAgainClick}>{lang('Swap Again')}</Button>;
  }

  const footerButton = renderFooterButton();

  return (
    <div className={modalStyles.transitionContent}>
      <SwapTokensInfo
        isSensitiveDataHidden={isSensitiveDataHidden}
        tokenIn={fromToken}
        amountIn={fromAmount}
        tokenOut={toToken}
        amountOut={toAmount}
        onTokenClick={onTokenClick}
      />
      <div className={styles.infoBlock}>
        <OperationStepList
          data={{
            phase: route.isUncertain || isWaitingForUser ? 'needsAction' : 'inProgress',
            status: getStatus(),
            steps,
          }}
        />
      </div>
      {footerButton && <div className={styles.footer}>{footerButton}</div>}
    </div>
  );
}

export default memo(SwapRouteOverview);
