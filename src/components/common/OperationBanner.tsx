import React, { memo, useMemo } from '../../lib/teact/teact';
import { getActions } from '../../global';

import type { UiAddonOperationView } from '../../addons';
import type { ApiOperation } from '../../api/types';
import type { OperationDisplayData } from '../../global/helpers/operationDisplay';

import {
  getOperationShownPhase, getOperationStatusTone, OPERATION_RING_MIN_PROGRESS,
} from '../../global/helpers/operationDisplay';

import useCurrentOrPrev from '../../hooks/useCurrentOrPrev';
import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';
import { useTransitionActiveKey } from '../../hooks/useTransitionActiveKey';

import StatusCard from '../futures/StatusCard';
import Transition from '../ui/Transition';

import styles from '../futures/StatusCard.module.scss';

interface OwnProps {
  operation?: ApiOperation;
  /** How each kind reads and what its banner's buttons do, by `ApiOperation['kind']` */
  views: Record<string, UiAddonOperationView>;
  isMotionDisabled?: boolean;
  isSensitiveDataHidden?: boolean;
}

/**
 * A long operation where its funds show, which opens the operation. One in progress tells what is happening; one that
 * stopped tells where its funds are, with Retry and a button that clears it, or, when its outcome isn't known, reads as
 * while it ran and tells where to look, with only that button; one that waits for the user offers what it waits for.
 */
function OperationBanner({
  operation, views, isMotionDisabled, isSensitiveDataHidden,
}: OwnProps) {
  const lang = useLang();
  const renderedOperation = useCurrentOrPrev(operation, true);
  const view = renderedOperation && views[renderedOperation.kind];
  const data = useMemo(
    () => renderedOperation && view?.buildDisplayData(lang, renderedOperation, { isSensitiveDataHidden }),
    [lang, renderedOperation, view, isSensitiveDataHidden],
  );

  // Another operation, or one that reached another phase, crossfades the banner, as the banner of a Futures order
  // does. Its progress within a phase changes in place, so the ring and the rail move on rather than the whole card
  // being laid again over the one it was.
  const activeKey = useTransitionActiveKey([data?.id, data && getOperationShownPhase(data)]);
  if (!renderedOperation || !view || !data) return undefined;

  return (
    <Transition
      activeKey={activeKey}
      name={isMotionDisabled ? 'none' : 'semiFade'}
      className={styles.bannerContent}
      slideClassName={styles.bannerSlide}
      shouldCleanup
    >
      <OperationBannerContent operation={renderedOperation} view={view} data={data} />
    </Transition>
  );
}

function OperationBannerContent({
  operation, view, data,
}: { operation: ApiOperation; view: UiAddonOperationView; data: OperationDisplayData }) {
  const { dismissOperation } = getActions();

  const lang = useLang();

  const handleClick = useLastCallback(() => view.open(operation));
  const handleRetry = useLastCallback(() => view.retry(operation));
  const handleFinish = useLastCallback(() => view.finish(operation));
  // Clears one that stopped, whose funds stay where it left them
  const handleClose = useLastCallback(() => dismissOperation({ id: operation.id }));

  const { phase } = data;
  const shownPhase = getOperationShownPhase(data);
  const tone = getOperationStatusTone(shownPhase);
  let action;
  // One that may have gone through is not offered again, as a retry could repeat it
  if (phase === 'failed' && !data.isOutcomeUnknown) {
    action = { label: lang('Retry'), onClick: handleRetry };
  } else if (phase === 'needsAction' && data.actionTitle) {
    action = { label: data.actionTitle, onClick: handleFinish };
  }

  return (
    <StatusCard
      title={data.title}
      description={data.status}
      phase={shownPhase}
      progress={Math.max(OPERATION_RING_MIN_PROGRESS, data.progress)}
      descriptionTone={tone === 'secondary' ? undefined : tone}
      steps={data.steps}
      action={action}
      onDetails={handleClick}
      onClose={phase === 'failed' ? handleClose : undefined}
    />
  );
}

export default memo(OperationBanner);
