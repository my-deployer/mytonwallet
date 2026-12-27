import type { ElementRef } from '../../../lib/teact/teact';
import {
  useEffect, useLayoutEffect, useRef, useState,
} from '../../../lib/teact/teact';

import type { MoveOffsets } from '../../../util/captureEvents';
import type { StorySourceMorph } from './storyMorph';

import { IS_TELEGRAM_APP } from '../../../config';
import captureEscKeyListener from '../../../util/captureEscKeyListener';
import { captureEvents, MOVE_THRESHOLD, SwipeDirection } from '../../../util/captureEvents';
import captureKeyboardListeners from '../../../util/captureKeyboardListeners';
import { disableTelegramMiniAppSwipeToClose, enableTelegramMiniAppSwipeToClose } from '../../../util/telegram';
import trapFocus from '../../../util/trapFocus';
import useStoryWindow from './useStoryWindow';

import useBackgroundMode from '../../../hooks/useBackgroundMode';
import useFlag from '../../../hooks/useFlag';
import useHistoryBack from '../../../hooks/useHistoryBack';
import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';
import useLongPress from '../../../hooks/useLongPress';

interface Options<T> {
  isOpen: boolean;
  isMotionDisabled: boolean;
  pageCount: number;
  /**
   * How long each page shows, in seconds, without its pauses. Without them, a page stays until a button of its own or an
   * arrow key turns it, whatever a finger does, and the stories close only when the user closes them.
   */
  pageDurations?: number[];
  /** What pauses the page besides a finger that holds it, such as a control of the page */
  isPaused?: boolean;
  /** What the copy of the current page shows beside the page's own texts, kept while the copy fades out */
  copyState: T;
  /** The element that opens the stories, which they grow out of and go back into */
  sourceRef?: ElementRef<HTMLElement>;
  /** The source is drawn of parts, which turn into the first page's own, so that page comes in with them */
  sourceMorph?: StorySourceMorph;
  /** Another page takes over from the current one, which has run its whole time with `isAutoAdvance` */
  onPageChange?: (isAutoAdvance: boolean) => void;
  /**
   * A finger or a mouse goes over the page any way but down, which moves the window: how far it has come and when, in
   * pixels and milliseconds
   */
  onPageDrag?: (offset: { x: number; y: number }, time: number) => void;
  onPageDragEnd?: (time: number) => void;
  /** The stories have been opened again while they closed on a later page, and start over from the first one */
  onStartOver?: NoneToVoidFunction;
  onClose: NoneToVoidFunction;
}

/** The copy of a page that has been left, fading out where it stood */
interface LeavingCopy<T> {
  key: number;
  index: number;
  state: T;
}

export type StoryPlayer<T> = ReturnType<typeof useStoryPlayer<T>>;

const HOLD_THRESHOLD_MS = 200;
const PROGRESS_END_TOLERANCE_S = 0.1;
/** `MouseEvent.buttons` while only the primary button is pressed */
const PRIMARY_BUTTON = 1;

/**
 * Plays full-screen stories: which page shows, what pauses it, and the taps, swipes, keys and buttons that turn the
 * pages or close the stories. `StoryFrame` draws the window around the pages.
 */
export default function useStoryPlayer<T>({
  isOpen, isMotionDisabled, pageCount, pageDurations, isPaused: isPausedByPage = false, copyState,
  sourceRef, sourceMorph, onPageChange, onPageDrag, onPageDragEnd, onStartOver, onClose,
}: Options<T>) {
  const lang = useLang();
  const [index, setIndex] = useState(0);
  const pageDuration = pageDurations?.[index];
  // Grows with every shown page, so going back on the first page plays it again
  const [pageKey, setPageKey] = useState(0);
  const [isHeld, hold, release] = useFlag();
  const [isInBackground, markInBackground, markInForeground] = useFlag();
  const [leavingCopies, setLeavingCopies] = useState<LeavingCopy<T>[]>([]);
  // The copy of a page shown after another one comes in once the previous copy has nearly gone
  const [isCopyEntering, setIsCopyEntering] = useState(false);
  // The stories have shown another page since they opened, which comes in on its own
  const [hasLeftOpeningPage, markLeftOpeningPage, unmarkLeftOpeningPage] = useFlag();
  // The stories opened again while they closed on a later page, and show the first one in its place at once
  const [hasStartedOver, markStartedOver, unmarkStartedOver] = useFlag();
  // What follows the finger or the mouse until it lets go
  const dragTargetRef = useRef<'window' | 'page'>();

  const startOver = useLastCallback(() => {
    onStartOver?.();
    setIndex(0);
    setPageKey((key) => key + 1);
    unmarkLeftOpeningPage();
    markStartedOver();
    setLeavingCopies([]);
    setIsCopyEntering(false);
  });

  const {
    shouldRender, canPlay, rootRef, cardRef, backdropRef, handleDrag, handleRelease,
  } = useStoryWindow({
    isOpen,
    isMotionDisabled,
    sourceRef,
    sourceMorph,
    shouldStartOver: index !== 0,
    onStartOver: startOver,
    onDragStart: hold,
    onDragCancel: release,
    onDragClose: onClose,
  });

  const showPage = useLastCallback((nextIndex: number, isAutoAdvance = false) => {
    if (nextIndex >= pageCount) {
      if (pageDurations) onClose();
      return;
    }

    onPageChange?.(isAutoAdvance);
    markLeftOpeningPage();
    unmarkStartedOver();
    if (!isMotionDisabled) {
      // Two keys or taps can come before the page changes, and its copy leaves once
      setLeavingCopies((copies) => (
        copies.some(({ key }) => key === pageKey) ? copies : [...copies, { key: pageKey, index, state: copyState }]
      ));
    }
    setIsCopyEntering(!isMotionDisabled);
    setIndex(Math.max(0, nextIndex));
    setPageKey((key) => key + 1);
  });

  const showPreviousPage = useLastCallback(() => {
    // While a source turns into the first page, the page stays as the source's parts land on it
    if (canPlay) showPage(index - 1);
  });

  const showNextPage = useLastCallback(() => {
    if (canPlay) showPage(index + 1);
  });

  const handleCopyLeft = useLastCallback((e: React.AnimationEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;

    const key = Number(e.currentTarget.dataset.copyKey);
    setLeavingCopies((copies) => copies.filter((copy) => copy.key !== key));
  });

  // Only a page that has run its whole time goes on to the next one. As the window lands, Chrome may report the bar's
  // animation as ended at its very start and then run it again, and the opening page stays then. Closing stories keep
  // their page, which they go back into the banner with.
  const handleProgressEnd = useLastCallback((e: React.AnimationEvent<HTMLSpanElement>) => {
    if (!isOpen || !pageDuration || e.target !== e.currentTarget) return;
    if (e.elapsedTime < pageDuration - PROGRESS_END_TOLERANCE_S) return;

    showPage(index + 1, true);
  });

  // Every opening starts from the first page, and the pauses of the previous viewing are over
  useEffect(() => {
    if (!isOpen) return;

    release();
    markInForeground();
    setLeavingCopies([]);
    setIsCopyEntering(false);
  }, [isOpen, markInForeground, release]);

  // Once closed, the stories leave the page and start from the first page when they open again
  useEffect(() => {
    if (shouldRender) return;

    setIndex(0);
    unmarkLeftOpeningPage();
  }, [shouldRender, unmarkLeftOpeningPage]);

  // The closing stories take no input, so a tap or a key while they go back into their button reaches nothing in them
  useLayoutEffect(() => {
    if (rootRef.current) rootRef.current.inert = !isOpen;
  }, [isOpen, rootRef, shouldRender]);

  useBackgroundMode(markInBackground, markInForeground, !isOpen);
  useHistoryBack({ isActive: isOpen, onBack: onClose });

  useEffect(() => (isOpen ? captureEscKeyListener(onClose) : undefined), [isOpen, onClose]);

  // The arrows point at a side of the screen, so in a right-to-left language the left one goes forward. The slider of a
  // page takes the arrows itself.
  const handleArrowKey = useLastCallback((e: KeyboardEvent, isLeft: boolean) => {
    if (e.target instanceof HTMLInputElement) return;

    e.stopPropagation();
    if (isLeft !== lang.isRtl) showPreviousPage();
    else showNextPage();
  });

  useEffect(() => (isOpen ? captureKeyboardListeners({
    onLeft: { handler: (e) => handleArrowKey(e, true), noStopPropagation: true },
    onRight: { handler: (e) => handleArrowKey(e, false), noStopPropagation: true },
  }) : undefined), [handleArrowKey, isOpen]);

  // On a touch screen the card follows the finger down instead
  const handleSwipe = useLastCallback((e: Event, direction: SwipeDirection) => {
    // A finger or a mouse that goes down drags the window, which decides on its release whether the stories close.
    // Without motion the window stays put, so the swipe closes the stories itself.
    if (direction === SwipeDirection.Down) {
      if (isMotionDisabled) onClose();
      return true;
    }
    if (direction === SwipeDirection.Up || !canPlay || !pageDurations) return false;

    if ((direction === SwipeDirection.Left) !== lang.isRtl) showNextPage();
    else showPreviousPage();
    return true;
  });

  const endPageDrag = useLastCallback((time: number) => {
    if (dragTargetRef.current !== 'page') return;

    dragTargetRef.current = undefined;
    onPageDragEnd?.(time);
  });

  const endDrag = useLastCallback((e: Event) => {
    if (dragTargetRef.current === 'page') {
      endPageDrag(e.timeStamp);
    } else {
      dragTargetRef.current = undefined;
      handleRelease();
    }
  });

  // A second finger starts the gesture anew
  const handleCapture = useLastCallback((e: Event) => endPageDrag(e.timeStamp));

  // The way a drag goes at first decides what follows it to its end
  const handleCardDrag = useLastCallback((e: Event, captureEvent: Event, offsets: MoveOffsets) => {
    const { dragOffsetX: x, dragOffsetY: y } = offsets;
    // A context menu takes the release of the mouse button, and the mouse goes on without it
    if (onPageDrag && e instanceof MouseEvent && e.buttons !== PRIMARY_BUTTON) {
      if (dragTargetRef.current) endDrag(e);
      return;
    }

    if (onPageDrag && !dragTargetRef.current) {
      // Ends of shorter drags are not reported
      if (Math.max(Math.abs(x), Math.abs(y)) < MOVE_THRESHOLD) return;

      dragTargetRef.current = y > Math.abs(x) ? 'window' : 'page';
    }
    if (dragTargetRef.current === 'page') onPageDrag?.({ x, y }, e.timeStamp);
    else handleDrag(e, captureEvent, offsets);
  });

  useEffect(() => {
    if (!isOpen || !cardRef.current) return undefined;

    const stopCapture = captureEvents(cardRef.current, {
      excludedClosestSelector: 'button, input',
      onCapture: handleCapture,
      onSwipe: handleSwipe,
      onDrag: handleCardDrag,
      onRelease: endDrag,
    });

    // A key can close the stories before the finger or the mouse lets go
    return () => {
      stopCapture();
      endPageDrag(performance.now());
      dragTargetRef.current = undefined;
    };
  }, [isOpen, cardRef, endDrag, endPageDrag, handleCapture, handleSwipe, handleCardDrag]);

  // A pull that closes the stories would drag the whole Mini App along
  useEffect(() => {
    if (!IS_TELEGRAM_APP || !isOpen) return undefined;

    disableTelegramMiniAppSwipeToClose();

    return enableTelegramMiniAppSwipeToClose;
  }, [isOpen]);

  // A screen reader announces the dialog once it takes the focus
  useEffect(() => {
    if (!isOpen) return undefined;

    const card = cardRef.current!;
    card.focus();

    return trapFocus(card);
  }, [isOpen, cardRef]);

  const handleTap = useLastCallback((e: React.MouseEvent) => {
    const { left, width } = e.currentTarget.getBoundingClientRect();
    const isLeftHalf = e.clientX < left + width / 2;

    if (isLeftHalf !== lang.isRtl) showPreviousPage();
    else showNextPage();
  });

  const tapHandlers = useLongPress({
    onStart: hold,
    onEnd: release,
    onClick: handleTap,
    threshold: HOLD_THRESHOLD_MS,
  });

  return {
    isOpen,
    shouldRender,
    index,
    pageKey,
    pageCount,
    pageDuration,
    isPaused: isHeld || isPausedByPage || isInBackground || !canPlay,
    hasLeftOpeningPage,
    hasStartedOver,
    copyState,
    leavingCopies,
    isCopyEntering,
    rootRef,
    cardRef,
    backdropRef,
    tapHandlers: pageDurations && tapHandlers,
    showPreviousPage,
    showNextPage,
    handleCopyLeft,
    handleProgressEnd,
    onClose,
  };
}
