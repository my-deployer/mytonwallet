import React, { memo } from '../../lib/teact/teact';

import type {
  OperationDisplayData, OperationStep, OperationStepState, OperationTone,
} from '../../global/helpers/operationDisplay';

import { getOperationShownPhase, getOperationStatusTone } from '../../global/helpers/operationDisplay';
import buildClassName from '../../util/buildClassName';

import styles from './OperationSteps.module.scss';

const DOT_CLASS_NAMES: Record<OperationStepState, string> = {
  pending: styles.dot_pending,
  active: styles.dot_active,
  needsAction: styles.dot_needsAction,
  done: styles.dot_done,
  failed: styles.dot_failed,
  unknown: styles.dot_unknown,
};

const TONE_CLASS_NAMES: Record<OperationTone, string | undefined> = {
  secondary: undefined,
  accent: styles.status_accent,
  positive: styles.status_positive,
  negative: styles.status_negative,
};

/** The plan of an operation as a row of dots, one per step, which only decorates its banner */
export const OperationStepRail = memo(function OperationStepRail({
  steps, className,
}: { steps: OperationStep[]; className?: string }) {
  return (
    <span className={buildClassName(styles.rail, className)} aria-hidden>
      {steps.map(({ id, state }, index) => (
        <span key={id} className={buildClassName(styles.railItem, !index && styles.railItem_first)}>
          {index > 0 && (
            <span
              className={buildClassName(
                styles.segment, isSegmentFilled(steps[index - 1].state, state) && styles.segment_filled,
              )}
            />
          )}
          <span className={buildClassName(styles.dot, DOT_CLASS_NAMES[state])} />
        </span>
      ))}
    </span>
  );
});

/**
 * The plan of an operation as a list of the steps its kind names, for the operation's screen. The step it stopped at
 * tells the status its banner shows.
 */
export const OperationStepList = memo(function OperationStepList({
  data, className,
}: {
  data: Pick<OperationDisplayData, 'phase' | 'isOutcomeUnknown' | 'steps' | 'status'>;
  className?: string;
}) {
  const steps = data.steps?.filter(({ title }) => title);
  if (!steps?.length) return undefined;

  const stopId = data.steps!.find(({ state }) => state !== 'done')?.id;
  const toneClassName = TONE_CLASS_NAMES[getOperationStatusTone(getOperationShownPhase(data))];

  return (
    <ol className={buildClassName(styles.list, className)}>
      {steps.map(({
        id, title, detail, state,
      }, index) => (
        <li key={id} className={styles.row}>
          {index < steps.length - 1 && (
            <span className={buildClassName(styles.line, state === 'done' && styles.line_filled)} aria-hidden />
          )}
          <span className={styles.rowDot} aria-hidden>
            <span className={buildClassName(styles.dot, DOT_CLASS_NAMES[state])} />
          </span>
          <span className={styles.rowTexts}>
            <span className={styles.rowTitle}>{title}</span>
            {detail && <span className={styles.detail}><bdi>{detail}</bdi></span>}
            {id === stopId && <span className={buildClassName(styles.status, toneClassName)}>{data.status}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
});

/** A segment leads to a step in the tint once the step before it is done and that step has begun */
function isSegmentFilled(previous: OperationStepState, current: OperationStepState) {
  return previous === 'done' && current !== 'pending';
}
