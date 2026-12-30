import React, { memo } from '../../../../lib/teact/teact';

import type { SwapRouteHopDisplay } from '../../../../util/swap/route';
import type { SwapActivityTokens } from './helpers/swapActivity';

import { resolveSwapActivityToken } from './helpers/swapActivity';

import useLang from '../../../../hooks/useLang';

import SwapTokensInfo from '../../../common/SwapTokensInfo';
import TransactionFee from '../../../common/TransactionFee';

import modalStyles from '../../../ui/Modal.module.scss';
import styles from './TransactionModal.module.scss';

interface OwnProps extends SwapActivityTokens {
  hop: SwapRouteHopDisplay;
  /** The step has a swap, which is on its way from the backend */
  isLoading?: boolean;
  isSensitiveDataHidden?: true;
  onTokenClick: (tokenId: string) => void;
}

/** What the route itself tells of a step that has no swap to show: one that did not start, or whose swap is loading */
function SwapRouteStepPreview({
  hop, isLoading, isSensitiveDataHidden, swapTokensByTokenId, tokensByTokenId, onTokenClick,
}: OwnProps) {
  const lang = useLang();

  const fromToken = resolveSwapActivityToken({ swapTokensByTokenId, tokensByTokenId }, hop.from);

  return (
    <div className={modalStyles.transitionContent}>
      <SwapTokensInfo
        isSensitiveDataHidden={isSensitiveDataHidden}
        tokenIn={fromToken}
        amountIn={hop.fromAmount}
        tokenOut={resolveSwapActivityToken({ swapTokensByTokenId, tokensByTokenId }, hop.to)}
        amountOut={hop.toAmount}
        isEstimated={!isLoading}
        onTokenClick={onTokenClick}
      />
      <div className={styles.infoBlock}>
        {!isLoading && <span className={styles.cexDescription}>{lang('$swap_route_step_note')}</span>}
        {isLoading && fromToken && (
          <TransactionFee isLoading terms={{}} token={fromToken} precision="exact" />
        )}
      </div>
    </div>
  );
}

export default memo(SwapRouteStepPreview);
