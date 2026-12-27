import React, { memo } from '../../lib/teact/teact';

import buildClassName from '../../util/buildClassName';

import Skeleton from '../ui/Skeleton';

import styles from './SearchResultItem.module.scss';

interface OwnProps {
  isBestMatch?: boolean;
}

/** A row that a pending request may bring. It is not a result, so the keyboard selection skips it. */
function SearchResultSkeleton({ isBestMatch }: OwnProps) {
  return (
    <div className={buildClassName(styles.skeleton, isBestMatch && styles.bestMatch)}>
      <Skeleton className={styles.skeletonIcon} />
      <div className={styles.skeletonLines}>
        <Skeleton className={styles.skeletonTitle} />
        <Skeleton className={styles.skeletonSubtitle} />
      </div>
    </div>
  );
}

export default memo(SearchResultSkeleton);
