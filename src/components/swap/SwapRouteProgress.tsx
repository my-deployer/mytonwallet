import type { TeactNode } from '../../lib/teact/teact';
import React, { memo, useMemo } from '../../lib/teact/teact';

import type { ApiSwapRouteOperation } from '../../api/types';

import { SENSITIVE_DATA_MASK } from '../../config';
import { buildSwapRouteDisplayData } from '../../global/helpers/swapRouteOperation';
import buildClassName from '../../util/buildClassName';
import { formatCurrency } from '../../util/formatNumber';
import { isolateLtr } from '../../util/stringFormat';
import operationViews from './operationViews';

import useCurrentOrPrev from '../../hooks/useCurrentOrPrev';
import useHistoryBack from '../../hooks/useHistoryBack';
import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';

import { OperationStepList } from '../common/OperationSteps';
import Button from '../ui/Button';
import ModalHeader from '../ui/ModalHeader';

import modalStyles from '../ui/Modal.module.scss';
import styles from './Swap.module.scss';

interface OwnProps {
  isActive?: boolean;
  operation?: ApiSwapRouteOperation;
  isSensitiveDataHidden?: boolean;
  onClose: NoneToVoidFunction;
  /** The pair and amounts of the route */
  children?: TeactNode;
}

const { swapRoute: routeView } = operationViews;

/**
 * How a swap route goes: each hop with where it swaps and what it swapped, the status of the hop it stands at, and
 * what its banner offers, Continue for one that waits for the user and Retry for one that stopped
 */
function SwapRouteProgress({
  isActive, operation, isSensitiveDataHidden, onClose, children,
}: OwnProps) {
  const lang = useLang();
  // A route the user cleared meanwhile keeps showing as it was until the screen closes
  const renderedOperation = useCurrentOrPrev(operation, true);
  const data = useMemo(
    () => renderedOperation && buildSwapRouteDisplayData(lang, renderedOperation, isSensitiveDataHidden),
    [lang, renderedOperation, isSensitiveDataHidden],
  );

  useHistoryBack({ isActive, onBack: onClose });

  const handleRetry = useLastCallback(() => {
    if (renderedOperation) routeView.retry(renderedOperation);
  });
  const handleFinish = useLastCallback(() => {
    if (renderedOperation) routeView.finish(renderedOperation);
  });

  if (!renderedOperation || !data) return undefined;

  const { route } = renderedOperation;
  let action: { label: string; onClick: NoneToVoidFunction } | undefined;
  // One that may have gone through is not offered again, as on its banner
  if (data.phase === 'failed' && !data.isOutcomeUnknown) {
    action = { label: lang('Retry'), onClick: handleRetry };
  } else if (data.phase === 'needsAction' && data.actionTitle) {
    action = { label: data.actionTitle, onClick: handleFinish };
  }

  return (
    <>
      <ModalHeader title={data.title} onClose={onClose} />
      <div className={buildClassName(modalStyles.transitionContent, styles.routeProgress)}>
        {children}
        <OperationStepList data={data} />
        <div className={styles.advancedBlock}>
          <div className={styles.advancedRow}>
            <span className={styles.advancedDescription}>{lang('Minimum Received')}</span>
            <span className={styles.advancedValue}>
              {isolateLtr(lang, isSensitiveDataHidden
                ? `${SENSITIVE_DATA_MASK} ${route.to.symbol}`
                : formatCurrency(route.toMinAmount, route.to.symbol))}
            </span>
          </div>
        </div>
        <div className={modalStyles.footerButtons}>
          <Button className={action ? modalStyles.buttonHalfWidth : modalStyles.button} onClick={onClose}>
            {lang('Close')}
          </Button>
          {action && (
            <Button isPrimary className={modalStyles.buttonHalfWidth} onClick={action.onClick}>
              {action.label}
            </Button>
          )}
        </div>
      </div>
    </>
  );
}

export default memo(SwapRouteProgress);
