import type { ElementRef } from '../../../../lib/teact/teact';
import React, { memo } from '../../../../lib/teact/teact';

import buildClassName from '../../../../util/buildClassName';

import useLang from '../../../../hooks/useLang';

import Button from '../../../ui/Button';

import styles from './YearRecapCapsule.module.scss';

interface OwnProps {
  /** The stories grow out of the capsule */
  ref: ElementRef<HTMLDivElement>;
  year: number;
  /** Tells a screen reader of a wait that may be too short to show */
  isBusy?: boolean;
  isLoading?: boolean;
  className?: string;
  onClick: NoneToVoidFunction;
}

function YearRecapCapsule({
  ref, year, isBusy, isLoading, className, onClick,
}: OwnProps) {
  const lang = useLang();

  return (
    <div className={buildClassName(styles.root, className)}>
      <div ref={ref} className={styles.capsule} aria-busy={isBusy || undefined}>
        <Button isSimple isDisabled={isLoading} className={styles.button} onClick={onClick}>
          <svg className={styles.icon} viewBox="0 0 9 10" aria-hidden>
            <path d="M0 1.35v7.3c0 .8.88 1.3 1.57.88l6.03-3.65a1.03 1.03 0 0 0 0-1.76L1.57.47C.88.05 0 .55 0 1.35Z" />
          </svg>
          <span className={styles.title}>{lang('$year_recap_banner_title', { year: String(year) })}</span>
        </Button>
      </div>
    </div>
  );
}

export default memo(YearRecapCapsule);
