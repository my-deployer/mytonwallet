import { type ElementRef, useEffect, useLayoutEffect, useRef, useState } from '../lib/teact/teact';

import type { SnapCarousel } from '../util/snapCarousel';

import { requestForcedReflow } from '../lib/fasterdom/fasterdom';
import { SNAP_CAROUSEL_WINDOW_RADIUS } from '../util/snapCarousel';
import useDragScroll from './useDragScroll';
import useLastCallback from './useLastCallback';

interface SnapCarouselHandlers {
  onMovingChange: (isMoving: boolean) => void;
  onSettle: (id: string) => void;
}

const MOUSE_DRAG_THRESHOLD_PX = 12;

export default function useSnapCarousel({
  viewportRef,
  ids,
  selectedId,
  restartKey,
  windowRadius = SNAP_CAROUSEL_WINDOW_RADIUS,
  settledRadius = 0,
  isDragDisabled,
  getIsDragTarget,
  start,
  onSettle,
}: {
  viewportRef: ElementRef<HTMLDivElement>;
  ids: string[];
  selectedId: string;
  /** Restarts the carousel when it changes, as the list of ids does */
  restartKey?: unknown;
  /** Items farther than this from the window's centre are not mounted. It is the radius the carousel starts with. */
  windowRadius?: number;
  /** The settled item keeps this many neighbours on each side mounted until a far jump finishes */
  settledRadius?: number;
  isDragDisabled?: boolean;
  getIsDragTarget?: (target: HTMLElement) => boolean;
  /** Runs in the measure phase after the layout effects of the frame */
  start: (handlers: SnapCarouselHandlers) => SnapCarousel | undefined;
  onSettle?: (id: string) => void;
}) {
  const carouselRef = useRef<SnapCarousel>();
  const [settledId, setSettledId] = useState(selectedId);
  const [windowCenterId, setWindowCenterId] = useState(selectedId);
  const [isMoving, setIsMoving] = useState(false);
  const idsKey = ids.join('|');
  const windowCenterIndex = Math.max(0, ids.indexOf(windowCenterId));
  const settledIndex = ids.indexOf(settledId);

  const handleSettle = useLastCallback((id: string) => {
    setSettledId(id);
    setWindowCenterId(id);
    onSettle?.(id);
  });

  const startCarousel = useLastCallback(() => start({ onMovingChange: setIsMoving, onSettle: handleSettle }));

  useLayoutEffect(() => {
    let carousel: SnapCarousel | undefined;
    let isCancelled = false;

    requestForcedReflow(() => {
      if (isCancelled) return;

      carousel = startCarousel();
      carouselRef.current = carousel;
    });

    return () => {
      isCancelled = true;
      carousel?.stop();
      carouselRef.current = undefined;
    };
  }, [idsKey, restartKey, startCarousel]);

  const alignWithSelected = useLastCallback(() => {
    if (isMoving || (selectedId === settledId && windowCenterId === selectedId)) return;

    const index = ids.indexOf(selectedId);
    if (index < 0) return;

    setWindowCenterId(selectedId);

    // The item of a far id has to mount first, and this runs again when the window has moved to it
    if (selectedId !== settledId && Math.abs(index - windowCenterIndex) > windowRadius) return;

    carouselRef.current?.alignTo(selectedId);
  });

  useEffect(alignWithSelected, [
    selectedId, settledId, isMoving, idsKey, windowCenterIndex, restartKey, alignWithSelected,
  ]);

  const handleDragStart = useLastCallback(() => carouselRef.current?.startMouseDrag());
  const handleDragMove = useLastCallback((distance: number) => carouselRef.current?.moveMouseDrag(distance));
  const handleDragEnd = useLastCallback((velocity: number) => carouselRef.current?.finishMouseDrag(velocity));

  useDragScroll({
    containerRef: viewportRef,
    isDisabled: isDragDisabled,
    dragThreshold: MOUSE_DRAG_THRESHOLD_PX,
    getIsDragTarget,
    onDragStart: handleDragStart,
    onDragMove: handleDragMove,
    onDragEnd: handleDragEnd,
  });

  const repose = useLastCallback(() => {
    carouselRef.current?.repose();
  });

  function getIsInWindow(id: string, index: number) {
    return Math.abs(index - windowCenterIndex) <= windowRadius
      || id === selectedId
      || (settledIndex >= 0 && Math.abs(index - settledIndex) <= settledRadius);
  }

  return {
    isMoving, settledIndex, getIsInWindow, repose,
  };
}
