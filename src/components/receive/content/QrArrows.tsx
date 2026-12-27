import React, { type ElementRef, memo, useEffect, useState } from '../../../lib/teact/teact';

import { requestMeasure, requestMutation } from '../../../lib/fasterdom/fasterdom';
import buildClassName from '../../../util/buildClassName';
import { QR_SIDE_SELECTOR } from '../../../util/fund/chainPager';
import { getWheelDeltaPixels } from '../../../util/snapCarousel';

import useFlag from '../../../hooks/useFlag';
import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';

import EdgeScrollButton from '../../common/EdgeScrollButton';

import styles from './QrArrows.module.scss';
import sideStyles from './QrSide.module.scss';

type QrSide = 'left' | 'right';

interface OwnProps {
  ref: ElementRef<HTMLDivElement>;
  stageRef: ElementRef<HTMLDivElement>;
  pagerRef: ElementRef<HTMLDivElement>;
  shownPageIndex: number;
  pagesKey: string;
  hasPrevious: boolean;
  hasNext: boolean;
  onSwitch: (step: 1 | -1) => void;
}

const PAGE_SCROLL_IDLE_MS = 150;

function QrArrows({
  ref,
  stageRef,
  pagerRef,
  shownPageIndex,
  pagesKey,
  hasPrevious,
  hasNext,
  onSwitch,
}: OwnProps) {
  const lang = useLang();
  const [hoveredSide, setHoveredSide] = useState<QrSide | undefined>();
  const [isPageScrolling, markPageScrolling, unmarkPageScrolling] = useFlag();

  useEffect(() => {
    const stage = stageRef.current!;

    function handleMouseOver(e: MouseEvent) {
      const side = (e.target as HTMLElement).closest<HTMLElement>(QR_SIDE_SELECTOR)?.dataset.qrSide;
      setHoveredSide(side as QrSide | undefined);
    }

    function handleMouseLeave() {
      setHoveredSide(undefined);
    }

    stage.addEventListener('mouseover', handleMouseOver);
    stage.addEventListener('mouseleave', handleMouseLeave);

    return () => {
      stage.removeEventListener('mouseover', handleMouseOver);
      stage.removeEventListener('mouseleave', handleMouseLeave);
    };
  }, [stageRef]);

  useEffect(() => {
    const page = pagerRef.current!.children[shownPageIndex] as HTMLElement;
    const arrows = ref.current!;
    let scrollEndTimeout: number | undefined;
    let wheelScrollTop: number | undefined;

    function followPage() {
      const offset = page.scrollTop;

      requestMutation(() => {
        arrows.style.transform = offset ? `translateY(${-offset}px)` : '';
      });
    }

    function handlePageScroll() {
      followPage();
      markPageScrolling();
      window.clearTimeout(scrollEndTimeout);
      scrollEndTimeout = window.setTimeout(unmarkPageScrolling, PAGE_SCROLL_IDLE_MS);
    }

    function handleArrowsWheel(e: WheelEvent) {
      if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;

      e.preventDefault();

      const isFirstInFrame = wheelScrollTop === undefined;
      wheelScrollTop = (wheelScrollTop ?? page.scrollTop)
        + getWheelDeltaPixels(e.deltaY, e.deltaMode, page.clientHeight);
      if (!isFirstInFrame) return;

      requestMeasure(() => {
        page.scrollTo({ top: wheelScrollTop, behavior: 'instant' });
        wheelScrollTop = undefined;
      });
    }

    followPage();
    page.addEventListener('scroll', handlePageScroll, { passive: true });
    arrows.addEventListener('wheel', handleArrowsWheel, { passive: false });

    return () => {
      page.removeEventListener('scroll', handlePageScroll);
      arrows.removeEventListener('wheel', handleArrowsWheel);
      window.clearTimeout(scrollEndTimeout);
      unmarkPageScrolling();
    };
  }, [ref, pagerRef, shownPageIndex, pagesKey, markPageScrolling, unmarkPageScrolling]);

  const handleClick = useLastCallback((side: QrSide) => {
    onSwitch((side === 'left') === lang.isRtl ? 1 : -1);
  });

  function renderArrow(side: QrSide, hasChain: boolean) {
    const isShown = hasChain && hoveredSide === side && !isPageScrolling;

    return (
      <div
        className={buildClassName(sideStyles.qrSide, side === 'left' ? sideStyles.qrSideLeft : sideStyles.qrSideRight)}
        data-qr-side={side}
        dir="ltr"
      >
        <div className={styles.qrArrow} inert={!isShown} aria-hidden={!isShown || undefined}>
          <EdgeScrollButton direction={side} isVisible={isShown} isCentered onClick={handleClick} />
        </div>
      </div>
    );
  }

  return (
    <div className={styles.qrArrows}>
      <div ref={ref} className={styles.qrArrowsStage}>
        {renderArrow('left', lang.isRtl ? hasNext : hasPrevious)}
        {renderArrow('right', lang.isRtl ? hasPrevious : hasNext)}
      </div>
    </div>
  );
}

export default memo(QrArrows);
