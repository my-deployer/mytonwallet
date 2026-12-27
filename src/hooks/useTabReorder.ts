import type React from '../lib/teact/teact';
import { type ElementRef, useEffect, useRef, useState } from '../lib/teact/teact';

import type { TabDrag } from '../util/tabReorder';

import { requestMeasure, requestMutation } from '../lib/fasterdom/fasterdom';
import { animate } from '../util/animation';
import { SECOND } from '../util/dateFormat';
import { vibrate } from '../util/haptics';
import { clamp } from '../util/math';
import { disableSwipeToClose, enableSwipeToClose } from '../util/modalSwipeManager';
import { getTabDragPosition, getTabPlaces } from '../util/tabReorder';
import useFlag from './useFlag';
import useLastCallback from './useLastCallback';
import useThrottledCallback from './useThrottledCallback';

export const TAB_HOLD_DURATION_MS = 400;
// A page that was frozen can run the hold timer before a release that came earlier: 50 ms lets the release through
export const TAB_RELEASE_GRACE_MS = 50;
const DRAG_OFFSET = '--tab-drag-offset';
const HOLD_MOVE_TOLERANCE_PX = 6;
const AUTO_SCROLL_EDGE_PX = 48;
const AUTO_SCROLL_MAX_SPEED_PX_PER_SECOND = 720;
const AUTO_SCROLL_MAX_FRAME_MS = 50;

interface Hold {
  tab: HTMLElement;
  pointerId: number;
  startX: number;
  startY: number;
  timeoutId: number;
}

interface Drag extends TabDrag {
  pointerId: number;
  start: number;
  hasMoved: boolean;
  scrollStart: number;
}

export default function useTabReorder({
  rootRef,
  tabClassName,
  axis,
  isLiftBlocked,
  onLift,
  onReorder,
}: {
  rootRef: ElementRef<HTMLDivElement>;
  tabClassName: string;
  axis: 'x' | 'y';
  isLiftBlocked?: boolean;
  onLift?: NoneToVoidFunction;
  onReorder?: (fromIndex: number, toIndex: number) => void;
}) {
  const holdRef = useRef<Hold>();
  const pointerPositionRef = useRef<number>();
  const wasDraggedRef = useRef(false);
  // Pointer events come faster than renders: a move right after the drop must not see the drag as the last render
  // left it, or it lifts the tab that has taken the dropped one's place
  const dragRef = useRef<Drag>();
  const [drag, setDrag] = useState<TabDrag>();
  const dropFrameRef = useRef<number>();
  const [isSettling, markSettling, unmarkSettling] = useFlag();
  const [isEasingBack, markEasingBack, unmarkEasingBack] = useFlag();

  const writeOffset = useThrottledCallback((offset?: number) => {
    if (offset === undefined) {
      rootRef.current?.style.removeProperty(DRAG_OFFSET);
    } else {
      rootRef.current?.style.setProperty(DRAG_OFFSET, `${offset}px`);
    }
  }, [rootRef], requestMutation);

  function updateDrag(nextDrag?: Drag) {
    const previous = dragRef.current;
    dragRef.current = nextDrag;
    if (nextDrag?.toIndex !== previous?.toIndex) setDrag(nextDrag);
    if (!nextDrag) writeOffset();
  }

  function getTabElements() {
    return Array.from(rootRef.current?.children ?? []).filter((element) => {
      return element.classList.contains(tabClassName);
    }) as HTMLElement[];
  }

  function getPosition(e: { clientX: number; clientY: number }) {
    return axis === 'x' ? e.clientX : e.clientY;
  }

  const followPointer = useLastCallback((currentDrag: Drag, position: number, scroll: number) => {
    const { offset, toIndex } = getDragAt(currentDrag, position, scroll);
    writeOffset(offset);
    updateDrag({
      ...currentDrag,
      toIndex,
      hasMoved: currentDrag.hasMoved || Math.abs(position - currentDrag.start) > HOLD_MOVE_TOLERANCE_PX,
    });
  });

  const cancelHold = useLastCallback(() => {
    if (!holdRef.current) return;

    window.clearTimeout(holdRef.current.timeoutId);
    holdRef.current = undefined;
  });

  const liftHeldTab = useLastCallback(() => {
    const hold = holdRef.current;
    holdRef.current = undefined;
    const root = rootRef.current;
    const tabs = getTabElements();
    if (!hold || !root || !onReorder || tabs.length < 2 || isLiftBlocked) return;

    const index = tabs.indexOf(hold.tab);
    if (index < 0) return;

    const places = getTabPlaces(
      tabs.map((tab) => (axis === 'x' ? tab.offsetLeft : tab.offsetTop)),
      tabs.map((tab) => (axis === 'x' ? tab.offsetWidth : tab.offsetHeight)),
      index,
    );
    if (!places) return;

    try {
      root.setPointerCapture(hold.pointerId);
    } catch {
      // The pointer was let go where the bar didn't see it
      return;
    }
    vibrate();
    onLift?.();
    const start = getPosition({ clientX: hold.startX, clientY: hold.startY });
    pointerPositionRef.current = start;
    updateDrag({
      fromIndex: index,
      toIndex: index,
      ...places,
      pointerId: hold.pointerId,
      start,
      hasMoved: false,
      scrollStart: getScroll(root, axis),
    });
  });

  const waitForLateRelease = useLastCallback(() => {
    if (!holdRef.current) return;

    holdRef.current.timeoutId = window.setTimeout(liftHeldTab, TAB_RELEASE_GRACE_MS);
  });

  const handlePointerDown = useLastCallback((e: React.PointerEvent<HTMLDivElement>) => {
    wasDraggedRef.current = false;
    if (dragRef.current || e.button !== 0) return;

    const tab = (e.target as HTMLElement).closest<HTMLElement>(`.${tabClassName}`);
    if (!tab) return;

    cancelHold();
    holdRef.current = {
      tab,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      timeoutId: window.setTimeout(waitForLateRelease, TAB_HOLD_DURATION_MS),
    };
  });

  const handlePointerMove = useLastCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const hold = holdRef.current;
    if (hold?.pointerId === e.pointerId) {
      const distance = Math.hypot(e.clientX - hold.startX, e.clientY - hold.startY);
      if (distance > HOLD_MOVE_TOLERANCE_PX || !e.buttons) cancelHold();
      return;
    }

    const currentDrag = dragRef.current;
    if (currentDrag?.pointerId !== e.pointerId) return;

    // A pointer moving with no button pressed has let go where the drag did not see it
    if (!e.buttons) {
      dropDraggedTab(currentDrag.fromIndex, currentDrag.toIndex);
      return;
    }

    pointerPositionRef.current = getPosition(e);
    followPointer(currentDrag, pointerPositionRef.current, getScroll(rootRef.current!, axis));
  });

  const handlePointerUp = useLastCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (holdRef.current?.pointerId === e.pointerId) cancelHold();
    const currentDrag = dragRef.current;
    if (currentDrag?.pointerId !== e.pointerId) return;

    const { toIndex } = getDragAt(currentDrag, getPosition(e), getScroll(rootRef.current!, axis));
    dropDraggedTab(currentDrag.fromIndex, toIndex);
  });

  const cancelDrag = useLastCallback(() => {
    const currentDrag = dragRef.current;
    if (!currentDrag) return;

    wasDraggedRef.current = true;
    updateDrag(undefined);
    const root = rootRef.current;
    if (root?.hasPointerCapture?.(currentDrag.pointerId)) root.releasePointerCapture(currentDrag.pointerId);
  });

  const handlePointerCancel = useLastCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (holdRef.current?.pointerId === e.pointerId) cancelHold();
    if (dragRef.current?.pointerId === e.pointerId) cancelDrag();
  });

  function dropDraggedTab(fromIndex: number, toIndex: number) {
    wasDraggedRef.current = true;
    updateDrag(undefined);

    if (toIndex === fromIndex) {
      // The tabs ease back to their places, starting in the render of the drop, and what follows them can ease along
      markEasingBack();
    } else {
      markSettling();
      onReorder?.(fromIndex, toIndex);
    }

    dropFrameRef.current = requestAnimationFrame(() => {
      dropFrameRef.current = requestAnimationFrame(toIndex === fromIndex ? unmarkEasingBack : unmarkSettling);
    });
  }

  // Outside the bar its moves and its release go unseen until the drag captures the pointer
  const handleMouseLeave = useLastCallback(() => {
    cancelHold();
  });

  const handleContextMenu = useLastCallback((e: React.MouseEvent) => {
    if (holdRef.current || dragRef.current) e.preventDefault();
  });

  /** Tells whether a click ends a drag, which must not open the tab, and forgets the drag */
  const consumeDragEndClick = useLastCallback(() => {
    const wasDragged = wasDraggedRef.current;
    wasDraggedRef.current = false;

    return wasDragged;
  });

  const isReorderable = Boolean(onReorder);
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !isReorderable) return undefined;

    function handleBlur() {
      cancelHold();
      cancelDrag();
    }

    function handleLostCapture(e: PointerEvent) {
      if (e.target === root && e.pointerId === dragRef.current?.pointerId) cancelDrag();
    }

    root.addEventListener('lostpointercapture', handleLostCapture);
    window.addEventListener('blur', handleBlur);

    return () => {
      root.removeEventListener('lostpointercapture', handleLostCapture);
      window.removeEventListener('blur', handleBlur);
      cancelHold();
      if (dropFrameRef.current !== undefined) cancelAnimationFrame(dropFrameRef.current);
    };
  }, [rootRef, isReorderable, cancelHold, cancelDrag]);

  const isDragging = Boolean(drag);
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !isDragging) return undefined;

    // Touch scrolling would cancel the drag
    const preventScroll = (e: TouchEvent) => e.preventDefault();
    root.addEventListener('touchmove', preventScroll, { passive: false });
    disableSwipeToClose();

    return () => {
      root.removeEventListener('touchmove', preventScroll);
      enableSwipeToClose();
    };
  }, [isDragging, rootRef]);

  useEffect(() => {
    const root = rootRef.current;
    const isScrollable = root && (axis === 'x'
      ? root.scrollWidth > root.clientWidth
      : root.scrollHeight > root.clientHeight);
    if (!root || !isDragging || !isScrollable) return undefined;

    const { left, right, top, bottom } = root.getBoundingClientRect();
    const [edgeStart, edgeEnd] = axis === 'x' ? [left, right] : [top, bottom];
    let isActive = true;
    let lastScroll = getScroll(root, axis);
    let lastTime = performance.now();
    animate(() => {
      const currentDrag = dragRef.current;
      const position = pointerPositionRef.current;
      if (!isActive || !currentDrag || position === undefined) return isActive;

      const scroll = getScroll(root, axis);
      if (scroll !== lastScroll) {
        lastScroll = scroll;
        followPointer(currentDrag, position, scroll);
      }

      const now = performance.now();
      const elapsed = Math.min(now - lastTime, AUTO_SCROLL_MAX_FRAME_MS);
      lastTime = now;
      if (!currentDrag.hasMoved) return true;

      const speed = getAutoScrollSpeed(edgeEnd - position) - getAutoScrollSpeed(position - edgeStart);
      if (speed) {
        const nextScroll = scroll + speed * elapsed / SECOND;
        requestMutation(() => {
          if (!isActive || !dragRef.current) return;

          if (axis === 'x') {
            root.scrollLeft = nextScroll;
          } else {
            root.scrollTop = nextScroll;
          }
        });
      }

      return true;
    }, requestMeasure);

    return () => {
      isActive = false;
    };
  }, [isDragging, rootRef, axis, followPointer]);

  return {
    drag,
    isSettling,
    isEasingBack,
    consumeDragEndClick,
    cancelDrag,
    pointerHandlers: {
      onPointerDown: handlePointerDown,
      onPointerMove: handlePointerMove,
      onPointerUp: handlePointerUp,
      onPointerCancel: handlePointerCancel,
      onMouseLeave: handleMouseLeave,
      onContextMenu: handleContextMenu,
    },
  };
}

function getDragAt(currentDrag: Drag, position: number, scroll: number) {
  return getTabDragPosition(currentDrag.slots, position - currentDrag.start + scroll - currentDrag.scrollStart);
}

function getScroll(root: HTMLElement, axis: 'x' | 'y') {
  return axis === 'x' ? root.scrollLeft : root.scrollTop;
}

function getAutoScrollSpeed(distance: number) {
  return clamp(1 - distance / AUTO_SCROLL_EDGE_PX, 0, 1) * AUTO_SCROLL_MAX_SPEED_PX_PER_SECOND;
}
