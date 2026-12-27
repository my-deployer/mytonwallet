import type { TeactNode } from '../../lib/teact/teact';
import React from '../../lib/teact/teact';

import buildClassName from '../../util/buildClassName';

import useScrolledState from '../../hooks/useScrolledState';

import BackHeader from '../common/BackHeader';
import OperationBanners from '../common/OperationBanners';

import styles from './Futures.module.scss';

interface OwnProps {
  title: TeactNode;
  headerAction?: TeactNode;
  children: TeactNode;
  className?: string;
  bodyClassName?: string;
  assetId?: string;
  footer?: TeactNode;
  top?: TeactNode;
  onBackClick: NoneToVoidFunction;
}

function Screen({
  title, headerAction, children, className, bodyClassName, assetId, footer, top, onBackClick,
}: OwnProps) {
  const { isScrolled, handleScroll } = useScrolledState();

  return (
    <div className={buildClassName(styles.screen, className)}>
      <BackHeader
        title={title}
        withNotchOnScroll
        isScrolled={isScrolled}
        action={headerAction}
        onBackClick={onBackClick}
      />
      <div
        className={buildClassName(
          styles.body, bodyClassName, footer ? styles.bodyWithFooter : undefined, 'custom-scroll',
        )}
        onScroll={handleScroll}
      >
        {top}
        {assetId && <OperationBanners assetId={assetId} className={styles.tradeBlockNotice} />}
        {children}
      </div>
      {Boolean(footer) && <div className={styles.footer}>{footer}</div>}
    </div>
  );
}

export default Screen;
