import type { TeactNode } from '../../lib/teact/teact';
import React, { memo } from '../../lib/teact/teact';

import buildClassName from '../../util/buildClassName';

import IconWithTooltip from '../ui/IconWithTooltip';
import SensitiveData from '../ui/SensitiveData';

import styles from './DetailRow.module.scss';

interface OwnProps {
  label: TeactNode;
  /** The explanation the info icon next to the label shows */
  hint?: string;
  value: TeactNode;
  isSensitiveDataHidden?: true;
  /** The value before the operation, shown with an arrow to `value` */
  prevValue?: TeactNode;
  className?: string;
  labelClassName?: string;
  valueClassName?: string;
}

function DetailRow({
  label, hint, value, prevValue, className, labelClassName, valueClassName, isSensitiveDataHidden,
}: OwnProps) {
  const content = prevValue !== undefined && prevValue !== value ? (
    <span className={styles.change}>
      <span className={styles.prevValue}>{prevValue}</span>
      <span className={styles.arrow}>→</span>
      <span className={styles.newValue}>{value}</span>
    </span>
  ) : value;

  return (
    <div className={buildClassName(styles.root, className)}>
      <span className={buildClassName(styles.label, labelClassName)}>
        {label}
        {hint && (
          <>
            {' '}
            <IconWithTooltip message={hint} size="small" tooltipClassName={styles.hint} />
          </>
        )}
      </span>
      {isSensitiveDataHidden ? (
        <SensitiveData isActive rows={2} cols={8} cellSize={8} align="right" className={styles.value}>
          {content}
        </SensitiveData>
      ) : (
        <span className={buildClassName(styles.value, valueClassName)}>{content}</span>
      )}
    </div>
  );
}

export default memo(DetailRow);
