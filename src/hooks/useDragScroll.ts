import { type ElementRef, useEffect, useRef } from '../lib/teact/teact';

import { requestMutation } from '../lib/fasterdom/fasterdom';
import animateHorizontalScroll from '../util/animateHorizontalScroll';
import { applyStyles } from '../util/animation';
import { stopEvent } from '../util/domEvents';
import { createPointerVelocityTracker } from '../util/pointerVelocity';
import useLastCallback from './useLastCallback';

interface OwnProps {
  containerRef: ElementRef<HTMLDivElement>;
  isDisabled?: boolean;
  dragThreshold?: number;
  /** Where a drag may start, when only a part of the container takes it */
  getIsDragTarget?: (target: HTMLElement) => boolean;
  onDragStart?: NoneToVoidFunction;
  /** Replaces the built-in scrolling. The distance is in pixels from where the pointer passed the threshold. */
  onDragMove?: (distance: number) => void;
  /**
   * Replaces the built-in momentum of a drag that `onDragMove` scrolls. The velocity is in pixels per millisecond, and
   * a resting pointer gives zero.
   */
  onDragEnd?: (velocity: number) => void;
}

const DRAG_THRESHOLD_PX = 5;
const MOMENTUM_DURATION_MS = 300;
const MOMENTUM_MULTIPLIER = 0.6;
const MOMENTUM_MIN_PX = 1;

function useDragScroll({
  containerRef,
  isDisabled,
  dragThreshold = DRAG_THRESHOLD_PX,
  getIsDragTarget,
  onDragStart,
  onDragMove,
  onDragEnd,
}: OwnProps) {
  const cleanupDragRef = useRef<NoneToVoidFunction | undefined>();

  const handleMouseDown = useLastCallback((e: MouseEvent) => {
    if (e.button !== 0) return;
    if (getIsDragTarget && !getIsDragTarget(e.target as HTMLElement)) return;

    const container = containerRef.current;
    if (!container) return;

    const startX = e.pageX;
    let dragStartX = startX;
    let startScrollLeft = container.scrollLeft;
    let hasDragged = false;
    let pendingScrollLeft = container.scrollLeft;
    const velocityTracker = createPointerVelocityTracker(e.pageX);

    function handleMouseMove(moveEvent: MouseEvent) {
      // The page does not always receive a `mouseup` from outside the window
      if (!moveEvent.buttons) {
        handleMouseUp();
        return;
      }

      const deltaX = moveEvent.pageX - startX;
      if (!hasDragged) {
        if (Math.abs(deltaX) < dragThreshold) return;
        hasDragged = true;
        dragStartX = startX + Math.sign(deltaX) * dragThreshold;
        // A running scroll animation can move the container between the press and this moment
        startScrollLeft = container!.scrollLeft;
        onDragStart?.();
        // Disable `scroll-snap` so programmatic `scrollLeft` isn't overridden by browser snap
        requestMutation(() => {
          applyStyles(container!, { scrollSnapType: 'none' });
          container!.style.setProperty('--custom-cursor', 'grabbing');
        });
      }

      velocityTracker.addSample(moveEvent.pageX);

      if (onDragMove) {
        onDragMove(moveEvent.pageX - dragStartX);
        return;
      }

      pendingScrollLeft = startScrollLeft - deltaX;
      requestMutation(() => {
        container!.scrollLeft = pendingScrollLeft;
      });
    }

    function restoreScrollSnap() {
      requestMutation(() => {
        applyStyles(container!, { scrollSnapType: '' });
      });
    }

    function cleanupWindowListeners() {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('blur', handleMouseUp);
      cleanupDragRef.current = undefined;
    }

    function handleMouseUp() {
      cleanupWindowListeners();

      if (!hasDragged) return;

      requestMutation(() => {
        container!.style.removeProperty('--custom-cursor');
      });

      window.addEventListener('click', stopEvent, { capture: true, once: true });
      // A release without its own `click`, such as outside the window, must keep the next real click
      setTimeout(() => window.removeEventListener('click', stopEvent, { capture: true }));

      if (onDragEnd) {
        onDragEnd(velocityTracker.getReleaseVelocity());
        restoreScrollSnap();
        return;
      }

      const momentum = velocityTracker.getVelocity() * MOMENTUM_MULTIPLIER * MOMENTUM_DURATION_MS;
      if (Math.abs(momentum) > MOMENTUM_MIN_PX) {
        // Restore `scroll-snap` in case `animateHorizontalScroll` returns early at scroll edge (`path === 0`)
        void animateHorizontalScroll(container!, pendingScrollLeft - momentum, MOMENTUM_DURATION_MS)
          .then(restoreScrollSnap);
      } else {
        // No momentum — restore `scroll-snap` so browser re-snaps to nearest item
        restoreScrollSnap();
      }
    }

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('blur', handleMouseUp);
    cleanupDragRef.current = cleanupWindowListeners;
  });

  useEffect(() => {
    const container = containerRef.current;
    if (isDisabled || !container) return undefined;

    container.addEventListener('mousedown', handleMouseDown);

    return () => {
      container.removeEventListener('mousedown', handleMouseDown);
      cleanupDragRef.current?.();
    };
  }, [containerRef, handleMouseDown, isDisabled]);
}

export default useDragScroll;
