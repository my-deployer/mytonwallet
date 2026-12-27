import type { ApiChain } from '../../api/types';

import { forceMutation, requestMutation } from '../../lib/fasterdom/fasterdom';
import { clamp } from '../math';
import { setCancellableTimeout } from '../schedulers';
import { SNAP_CAROUSEL_WINDOW_RADIUS, type SnapCarousel, startSnapCarousel } from '../snapCarousel';
import { REM } from '../windowEnvironment';

export const QR_STAGE_SELECTOR = '[data-qr-stage]';
export const QR_SIDE_SELECTOR = '[data-qr-side]';

const QR_TRAVEL_PX = 20 * REM;
const QR_TURN_DEGREES = 10;
const QR_MIN_SCALE = 0.5;
const QR_MIN_OPACITY = 0.25;
const ARRIVAL_DURATION_MS = 250;
const ARRIVAL_OPTIONS: KeyframeAnimationOptions = { duration: ARRIVAL_DURATION_MS, easing: 'ease' };
const ARRIVAL_QR_SHIFT_REM = 16;

interface ChainPagerOptions {
  viewport: HTMLElement;
  artworkLayer: HTMLElement;
  arrows?: HTMLElement;
  snapDisabledClassName: string;
  chains: ApiChain[];
  startChain: ApiChain;
  getQrItem: (chain: ApiChain) => HTMLElement | undefined;
  getIsMotionDisabled: () => boolean;
  onSelectedChange: (chain: ApiChain) => void;
  onLeavingChainChange: (chain?: ApiChain) => void;
  onMovingChange: (isMoving: boolean) => void;
  onSettle: (id: string) => void;
}

export function startChainPager({
  viewport, artworkLayer, arrows, snapDisabledClassName, chains, startChain, getQrItem, getIsMotionDisabled,
  onSelectedChange, onLeavingChainChange, onMovingChange, onSettle,
}: ChainPagerOptions): SnapCarousel {
  const pages = Array.from(viewport.children) as HTMLElement[];
  const artworks = Array.from(artworkLayer.children) as HTMLElement[];
  let settledIndex = chains.indexOf(startChain);
  let cancelArrival: NoneToVoidFunction | undefined;
  let qrShift = 0;
  let posedIndices = pages.map((_, index) => index);

  const carousel = startSnapCarousel({
    viewport,
    snapDisabledClassName,
    wheelTargets: arrows ? [arrows] : undefined,
    getIds: () => chains,
    getStartId: () => startChain,
    getIsMotionDisabled,
    measureLayout: () => ({ step: viewport.clientWidth }),
    onLayoutChange(step) {
      if (!step) return;

      qrShift = Math.min(0, QR_TRAVEL_PX - step);
      forceMutation(() => {
        viewport.style.setProperty('--chain-page-width', `${step}px`);
      }, viewport);
    },
    onPose: posePages,
    onSelectedChange: (id) => onSelectedChange(id as ApiChain),
    onMovingChange(isMoving) {
      if (isMoving) cancelArrival?.();
      onMovingChange(isMoving);
    },
    onSettle(id) {
      settledIndex = chains.indexOf(id as ApiChain);
      onSettle(id);
    },
  });

  return {
    ...carousel,
    alignTo(id) {
      const fromIndex = settledIndex;
      const toIndex = chains.indexOf(id as ApiChain);
      const isFarJump = toIndex >= 0 && Math.abs(toIndex - fromIndex) > SNAP_CAROUSEL_WINDOW_RADIUS;
      const didAlign = carousel.alignTo(id);

      if (didAlign && isFarJump && !getIsMotionDisabled()) {
        playArrival(fromIndex, toIndex);
      }

      return didAlign;
    },
    stop() {
      cancelArrival?.();
      carousel.stop();
    },
  };

  function posePages(position: number) {
    const clampedPosition = clamp(position, 0, pages.length - 1);
    const baseIndex = Math.floor(clampedPosition);
    const fraction = clampedPosition - baseIndex;
    const indices = fraction ? [baseIndex, baseIndex + 1] : [baseIndex];
    const isMotionOff = getIsMotionDisabled();
    const changed = posedIndices.filter((index) => !indices.includes(index)).concat(indices);
    const qrItems = changed.map((index) => getQrItem(chains[index]));

    forceMutation(() => {
      changed.forEach((index, qrItemIndex) => {
        const isVisible = indices.includes(index);
        const offset = index - clampedPosition;
        const qrItem = qrItems[qrItemIndex];

        // The later artwork lies over the earlier one, which stays whole under it
        artworks[index].style.opacity = isVisible ? String(index === baseIndex ? 1 : fraction) : '';
        if (!qrItem) return;

        if (!isVisible || !offset || isMotionOff) {
          qrItem.style.removeProperty('transform');
          qrItem.style.removeProperty('opacity');
          return;
        }

        const pose = getQrPose(offset, `${offset * qrShift}px`);
        qrItem.style.transform = pose.transform;
        qrItem.style.opacity = pose.opacity;
      });
    }, [...qrItems, ...artworks].filter(Boolean));

    posedIndices = indices;
  }

  function playArrival(fromIndex: number, toIndex: number) {
    const side = Math.sign(toIndex - fromIndex);
    const animations: Animation[] = [];
    const qrItem = getQrItem(chains[toIndex])!;

    cancelArrival?.();
    onLeavingChainChange(chains[fromIndex]);
    const clearTimer = setCancellableTimeout(ARRIVAL_DURATION_MS, cancel);
    cancelArrival = cancel;

    requestMutation(() => {
      if (cancelArrival !== cancel) return;

      animate(pages[toIndex], [{ opacity: 0 }, { opacity: 1 }]);
      animate(qrItem, [getQrPose(side, `${side * ARRIVAL_QR_SHIFT_REM}rem`), { transform: 'none', opacity: 1 }]);
      if (side > 0) animate(artworks[toIndex], [{ opacity: 0 }, { opacity: 1 }]);
      animate(artworks[fromIndex], [{ opacity: 1 }, { opacity: side > 0 ? 1 : 0 }]);
    });

    function animate(element: HTMLElement, keyframes: Keyframe[]) {
      animations.push(element.animate(keyframes, ARRIVAL_OPTIONS));
    }

    function cancel() {
      clearTimer();
      requestMutation(() => animations.forEach((animation) => animation.cancel()));
      cancelArrival = undefined;
      onLeavingChainChange(undefined);
    }
  }
}

export function getQrPose(offset: number, shift: string) {
  const distance = Math.abs(offset);

  return {
    transform: [
      'perspective(40rem)',
      `translateX(${shift})`,
      `rotateY(${-QR_TURN_DEGREES * offset}deg)`,
      `scale(${1 - (1 - QR_MIN_SCALE) * distance})`,
    ].join(' '),
    opacity: String(1 - (1 - QR_MIN_OPACITY) * distance),
  };
}
