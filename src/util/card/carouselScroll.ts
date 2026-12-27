import { forceMutation } from '../../lib/fasterdom/fasterdom';
import { clamp } from '../math';
import { pause } from '../schedulers';
import { SNAP_CAROUSEL_WINDOW_RADIUS, startSnapCarousel } from '../snapCarousel';
import { REM } from '../windowEnvironment';
import { getCarouselPose, getCoverFlowNeighborDistance, getCoverFlowPose } from './carouselMotion';

/** In the cover flow, a gesture brings out the card hidden behind a neighbour */
const COVER_FLOW_WINDOW_RADIUS = 2;
/** How far the turned outer edge of a neighbour peeks out beyond the shown card, as a share of the room beside it */
const COVER_FLOW_NEIGHBOR_PEEK = 0.5;
/** The neighbours stand closer than a mouse or a trackpad can scroll precisely */
const MIN_COVER_FLOW_SLOT_PX = 2.5 * REM;
/** The cards of the cover flow stand a short step apart, so a mouse turns them over a longer move */
const COVER_FLOW_MOUSE_DRAG_GAIN = 0.3;

const ITEM_SELECTOR = '[data-card-carousel-item]';
const POSE_SELECTOR = '[data-card-carousel-pose]';
const VEIL_SELECTOR = '[data-card-carousel-veil]';
const FACE_SELECTOR = '[data-card-face]';
const PORTRAIT_CONTAINER_SELECTOR = '[data-portrait-wallet]';
const CARD_GAP_PX = 0.5 * REM;
const MIN_PORTRAIT_GUTTER_PX = 0.75 * REM;
const MAX_PORTRAIT_GUTTER_PX = 2 * REM;
const CAPPED_EDGE_OPACITY = '1';
const NARROW_EDGE_OPACITY = '0.6';
const SIZE_TOLERANCE_PX = 0.5;
const FAR_JUMP_ARTWORK_WAIT_MS = 400;
const CENTER_Z_INDEX = 3;

interface CarouselScrollOptions {
  root: HTMLElement;
  viewport: HTMLElement;
  snapDisabledClassName: string;
  isCoverFlow: boolean;
  getAccountIds: () => string[];
  getStartAccountId: () => string;
  getIsMotionDisabled: () => boolean;
  onSelectedChange: (accountId: string) => void;
  onMovingChange: (isMoving: boolean) => void;
  onSettle: (accountId: string) => void;
  /** Reports the width of the cards once `--carousel-card-width` has it */
  onCardWidthChange: (width: number) => void;
}

export type CarouselScroll = ReturnType<typeof startCarouselScroll>;

/** The account cards on Home, turned as in the native cover flow */
export function startCarouselScroll({
  root,
  viewport,
  snapDisabledClassName,
  isCoverFlow,
  getAccountIds,
  getStartAccountId,
  getIsMotionDisabled,
  onSelectedChange,
  onMovingChange,
  onSettle,
  onCardWidthChange,
}: CarouselScrollOptions) {
  const windowRadius = getCarouselWindowRadius(isCoverFlow);
  const orderedRadius = windowRadius + 1;
  const portraitContainer = root.closest<HTMLElement>(PORTRAIT_CONTAINER_SELECTOR);
  const items = Array.from(viewport.querySelectorAll<HTMLElement>(ITEM_SELECTOR)).map((item) => ({
    item,
    pose: item.querySelector<HTMLElement>(POSE_SELECTOR)!,
    veil: isCoverFlow ? item.querySelector<HTMLElement>(VEIL_SELECTOR)! : undefined,
  }));
  const itemNodes = items.map(({ item }) => item);
  const poseNodes = items.flatMap(({ pose, veil }) => (veil ? [pose, veil] : pose));

  let step = 0;
  let cardWidth = 0;
  let neighborDistance = 0;
  let posedFirstIndex = 0;
  let posedLastIndex = -1;
  let orderedAroundIndex = -1;

  if (!portraitContainer) {
    // The root keeps the portrait values when the layout turns to landscape, which sets the gutter in its styles
    forceMutation(() => {
      root.style.removeProperty('--card-carousel-gutter');
      root.style.removeProperty('--card-carousel-edge-opacity');
    }, root);
  }

  const carousel = startSnapCarousel({
    viewport,
    snapDisabledClassName,
    resizeTargets: portraitContainer ? [portraitContainer] : undefined,
    windowRadius,
    mouseDragGain: isCoverFlow ? COVER_FLOW_MOUSE_DRAG_GAIN : undefined,
    hasOwnTouchDrag: isCoverFlow,
    getIds: getAccountIds,
    getStartId: getStartAccountId,
    getIsMotionDisabled,
    measureLayout() {
      cardWidth = root.clientWidth;
      neighborDistance = isCoverFlow && cardWidth ? getNeighborDistance(cardWidth) : 0;

      // The card follows the pointer when the step equals the distance to a neighbour. A hidden viewport has no width,
      // and the minimum step lets the cards keep following the account meanwhile.
      return {
        step: isCoverFlow ? Math.max(MIN_COVER_FLOW_SLOT_PX, neighborDistance) : cardWidth + CARD_GAP_PX,
        sizes: [cardWidth, neighborDistance],
      };
    },
    onResize() {
      const portraitGutter = portraitContainer && getPortraitGutter(portraitContainer, cardWidth);
      if (!portraitGutter) return;

      forceMutation(() => {
        root.style.setProperty('--card-carousel-gutter', `${portraitGutter.gutter}px`);
        root.style.setProperty('--card-carousel-edge-opacity', portraitGutter.edgeOpacity);
      }, root);
    },
    onLayoutChange(nextStep) {
      step = nextStep;

      forceMutation(() => {
        viewport.style.setProperty('--carousel-card-width', `${cardWidth}px`);

        if (isCoverFlow) {
          viewport.style.setProperty('--carousel-slot-width', `${step}px`);
        } else {
          viewport.style.removeProperty('--carousel-slot-width');
        }
      }, viewport);
      onCardWidthChange(cardWidth);
    },
    onPose(position, nearestIndex) {
      writeCardPoses(position);

      if (nearestIndex !== orderedAroundIndex) writeCardOrder(nearestIndex);
    },
    // The jump shows the target card at once, so the old card stays until the new artwork can be painted
    getFarJumpWait(index) {
      const artwork = items[index].pose.querySelector('img');

      return artwork
        ? Promise.race([artwork.decode().catch(() => undefined), pause(FAR_JUMP_ARTWORK_WAIT_MS)])
        : undefined;
    },
    getClickedIndex: isCoverFlow ? getClickedIndex : undefined,
    onSelectedChange,
    onMovingChange,
    onSettle,
  });

  function getNeighborDistance(width: number) {
    const sideRoom = (viewport.clientWidth - width) / 2;

    return getCoverFlowNeighborDistance(width, sideRoom * COVER_FLOW_NEIGHBOR_PEEK);
  }

  function getClickedIndex(e: MouseEvent) {
    const item = getClickedItem(e);

    return item ? itemNodes.indexOf(item) : -1;
  }

  function writeCardPoses(position: number) {
    // The next resize poses the cards of a hidden cover flow, which has no width to place them by
    if (isCoverFlow && !cardWidth) return;

    const isMotionDisabled = getIsMotionDisabled();
    const firstIndex = Math.max(0, Math.floor(position) - windowRadius);
    const lastIndex = Math.min(items.length - 1, Math.ceil(position) + windowRadius);
    const previousFirstIndex = posedFirstIndex;
    const previousLastIndex = posedLastIndex;

    posedFirstIndex = firstIndex;
    posedLastIndex = lastIndex;

    forceMutation(() => {
      if (isCoverFlow) {
        for (let index = previousFirstIndex; index <= previousLastIndex; index++) {
          if (index < firstIndex || index > lastIndex) items[index].pose.style.removeProperty('transform');
        }
      }

      for (let index = firstIndex; index <= lastIndex; index++) {
        const { pose, veil } = items[index];

        if (isCoverFlow) {
          writeCoverFlowPose(pose, veil!, index - position, isMotionDisabled);
        } else {
          pose.style.transform = getCardTransform(index - position, isMotionDisabled);
        }
      }
    }, poseNodes);
  }

  function getCardTransform(cardOffset: number, isMotionDisabled: boolean) {
    if (isMotionDisabled) return 'none';

    const { edgeCorrection, matrix } = getCarouselPose(cardOffset, cardWidth);

    return `translateX(${edgeCorrection}px) matrix3d(${matrix.join(',')})`;
  }

  function writeCoverFlowPose(pose: HTMLElement, veil: HTMLElement, cardOffset: number, isMotionDisabled: boolean) {
    const {
      center, matrix, scale, opacity,
    } = getCoverFlowPose(cardOffset, cardWidth, neighborDistance);
    const shift = `translateX(${center - cardOffset * step}px) scale(${scale})`;

    pose.style.transform = isMotionDisabled ? shift : `${shift} matrix3d(${matrix.join(',')})`;
    // An opaque card under a veil of the background fades without showing the cards behind it
    veil.style.opacity = String(1 - opacity);
  }

  // Only the relative order of the cards matters, and it changes only when another card becomes the nearest
  function writeCardOrder(nearestIndex: number) {
    const firstIndex = Math.max(0, nearestIndex - orderedRadius);
    const lastIndex = Math.min(items.length - 1, nearestIndex + orderedRadius);

    orderedAroundIndex = nearestIndex;

    forceMutation(() => {
      for (let index = firstIndex; index <= lastIndex; index++) {
        items[index].item.style.zIndex = String(CENTER_Z_INDEX - Math.abs(index - nearestIndex));
      }
    }, itemNodes);
  }

  return carousel;
}

/** Cards farther than this from the settled card are not mounted */
export function getCarouselWindowRadius(isCoverFlow: boolean) {
  return isCoverFlow ? COVER_FLOW_WINDOW_RADIUS : SNAP_CAROUSEL_WINDOW_RADIUS;
}

// The space beside the card exceeds the minimum gutter only when the card has reached its maximum width
function getPortraitGutter(portraitContainer: HTMLElement, width: number) {
  const gutter = clamp((portraitContainer.clientWidth - width) / 2, MIN_PORTRAIT_GUTTER_PX, MAX_PORTRAIT_GUTTER_PX);

  return {
    gutter,
    edgeOpacity: gutter - MIN_PORTRAIT_GUTTER_PX > SIZE_TOLERANCE_PX ? CAPPED_EDGE_OPACITY : NARROW_EDGE_OPACITY,
  };
}

// The hover tilt turns the face of the shown card away from under the pointer and uncovers the card behind it, while
// the untransformed boxes around the face still take the click
function getClickedItem(e: MouseEvent) {
  const target = e.target as Element;
  const drawnElement = target.closest(FACE_SELECTOR)
    ? target
    : document.elementsFromPoint(e.clientX, e.clientY).find((element) => element.closest(FACE_SELECTOR));

  return drawnElement?.closest<HTMLElement>(ITEM_SELECTOR);
}
