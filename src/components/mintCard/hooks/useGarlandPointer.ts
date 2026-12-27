import type { ElementRef } from '../../../lib/teact/teact';
import { useEffect } from '../../../lib/teact/teact';

import type GarlandSimulation from '../helpers/GarlandSimulation';

import { GARLAND_CARD_WIDTH } from '../helpers/GarlandSimulation';

interface OwnProps {
  rootRef: ElementRef<HTMLDivElement>;
  simulation: GarlandSimulation;
  isDisabled: boolean;
  onInput: NoneToVoidFunction;
}

export default function useGarlandPointer({
  rootRef, simulation, isDisabled, onInput,
}: OwnProps) {
  useEffect(() => {
    if (isDisabled) return undefined;

    const root = rootRef.current!;
    let pointerId: number | undefined;
    let isTouchClaimed = false;
    let rect: DOMRect | undefined;

    function handlePointerDown(e: PointerEvent) {
      if (e.button !== 0 || pointerId !== undefined) return;

      isTouchClaimed = false;
      rect = root.getBoundingClientRect();
      if (!simulation.press(getCardX(e), getCardY(e), e.pointerType !== 'mouse')) return;

      pointerId = e.pointerId;
      isTouchClaimed = true;
      root.setPointerCapture(e.pointerId);
      e.preventDefault();
      e.stopPropagation();
      onInput();
    }

    function handleClick(e: MouseEvent) {
      if (!isTouchClaimed) return;

      isTouchClaimed = false;
      e.stopPropagation();
    }

    function handlePointerMove(e: PointerEvent) {
      rect ??= root.getBoundingClientRect();

      if (e.pointerId === pointerId) {
        simulation.movePointer(getCardX(e), getCardY(e));
      } else if (pointerId === undefined && e.pointerType === 'mouse') {
        simulation.hover(getCardX(e), getCardY(e));
        onInput();
      }
    }

    function handlePointerUp(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;

      pointerId = undefined;
      simulation.release();
    }

    function handlePointerCancel(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;

      pointerId = undefined;
      simulation.cancelPress();
    }

    // A touch that starts on the garland's box, a bulb or the wire neither scrolls the page nor swipes the card
    // carousel: its native scroll is decided on `touchstart`, which a browser may dispatch before `pointerdown`
    function handleTouchStart(e: TouchEvent) {
      const touch = e.changedTouches[0];

      if (pointerId === undefined) {
        if (e.touches.length !== 1 || !touch) return;

        rect = root.getBoundingClientRect();
        if (!simulation.hitTest(getCardX(touch), getCardY(touch))) return;
      }

      e.preventDefault();
    }

    function handleTouchMove(e: TouchEvent) {
      if (pointerId !== undefined) e.preventDefault();
    }

    function resetRect() {
      rect = undefined;
    }

    function getCardX(e: { clientX: number }) {
      return (e.clientX - rect!.left) / rect!.width * GARLAND_CARD_WIDTH;
    }

    function getCardY(e: { clientY: number }) {
      return (e.clientY - rect!.top) / rect!.width * GARLAND_CARD_WIDTH;
    }

    root.addEventListener('pointerdown', handlePointerDown);
    root.addEventListener('click', handleClick);
    root.addEventListener('pointermove', handlePointerMove);
    root.addEventListener('pointerleave', resetRect);
    root.addEventListener('pointerup', handlePointerUp);
    root.addEventListener('pointercancel', handlePointerCancel);
    root.addEventListener('touchstart', handleTouchStart, { passive: false });
    root.addEventListener('touchmove', handleTouchMove, { passive: false });
    document.addEventListener('scroll', resetRect, { capture: true, passive: true });

    return () => {
      if (pointerId !== undefined) simulation.cancelPress();
      root.removeEventListener('pointerdown', handlePointerDown);
      root.removeEventListener('click', handleClick);
      root.removeEventListener('pointermove', handlePointerMove);
      root.removeEventListener('pointerleave', resetRect);
      root.removeEventListener('pointerup', handlePointerUp);
      root.removeEventListener('pointercancel', handlePointerCancel);
      root.removeEventListener('touchstart', handleTouchStart);
      root.removeEventListener('touchmove', handleTouchMove);
      document.removeEventListener('scroll', resetRect, { capture: true });
    };
  }, [isDisabled, onInput, rootRef, simulation]);
}
