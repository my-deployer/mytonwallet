import type { ElementRef } from '../../../lib/teact/teact';
import { useEffect, useLayoutEffect, useRef, useState } from '../../../lib/teact/teact';

import type {
  StoryMorph, StoryMorphLayout, StorySourceMorph, StoryWindowMapping,
} from './storyMorph';

import { requestForcedReflow, requestMeasure, requestMutation } from '../../../lib/fasterdom/fasterdom';
import { animate, timingFunctions } from '../../../util/animation';
import { getClipCornerRadii } from '../../../util/clipCornerRadius';
import { parseCssColor } from '../../../util/colors';
import { clamp, lerp } from '../../../util/math';
import { pause, throttleWith } from '../../../util/schedulers';
import {
  applyStoryMorph,
  buildStoryMorph,
  leaveStoryMorph,
  measureStoryMorph,
  releaseStoryParts,
  resetStoryMorphPicture,
  STORY_MORPH_LANDING,
  STORY_SNAPSHOT_ATTRIBUTE,
} from './storyMorph';

import useFlag from '../../../hooks/useFlag';
import useLastCallback from '../../../hooks/useLastCallback';

import { getIsAnyModalOpen } from '../../ui/Modal';

/** Chrome does not draw what is fully transparent */
const UNSEEN_OPACITY = 0.004;
const UNSEEN_PROGRESS = 0.0005;
/** In milliseconds. After that, the user would rather see the stories come in jerks than wait for them. */
const LONGEST_REHEARSAL = 250;
/** In milliseconds. Nobody waits for a pose taken ahead, but one that the device never finishes ends in time. */
const LONGEST_POSE_AHEAD = 1500;
/** In milliseconds. A device that takes longer has been getting ready, and may have more to do. */
const LONGEST_READY_WORK = 30;
/** In seconds, between the frames of the modelled flight */
const REHEARSED_STEP = 1 / 30;
/** The share of the way between the ones that are rehearsed. The browser has nothing new to get ready for in between. */
const REHEARSED_SHARE = 0.05;
/** How far along the way the few of them are that there is time for after a tap */
const HURRIED_POSES = [1, 0.9, 0.5, 0.2, 0];
/** Chrome has a shader for each of these sizes, and draws larger blurs with the same ones on a smaller picture */
const REHEARSED_BLURS = [[0.15, 0.3], [0.5, 1], [2, 3, 4]]
  .map((radii) => radii.map((radius) => `blur(${radius}px)`).join(' '));

/** The browser keeps what it has got ready for the flight out of them */
const rehearsedSources = new WeakSet<ElementRef<HTMLElement>>();

/** Resolves once `mutate` has run in the next frame. What goes on after that is not in time to change the page itself. */
const runInNextFrame = (mutate?: NoneToVoidFunction) => new Promise<void>((resolve) => {
  requestMutation(() => {
    mutate?.();
    resolve();
  });
});

/** Draws the story with the same device that shows the page */
export interface StoryPainter {
  /** Has the device get ready to draw the story, each piece of the work after `waitForRest` */
  warmUp: (waitForRest?: StoryRehearsal['waitForRest']) => Promise<void>;
  /** Waits until the device is done with all it has been sent, by the page as well, or until it is late */
  finishWork: (getIsLate: () => boolean) => Promise<void>;
}

/** The rehearsal of the flight before the stories open */
export interface StoryRehearsal {
  /** Whether nobody sees that a frame of the page comes late */
  getIsAtRest: () => boolean;
  /** Resolves once the page is at rest. Returns nothing when it is already. */
  waitForRest: () => Promise<void> | undefined;
  /** The window has nothing left to get ready for */
  onEnd: NoneToVoidFunction;
}

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Point {
  x: number;
  y: number;
}

interface Source {
  element: HTMLElement;
  rect: Rect;
  /** The radius of round corners that look as the source's own */
  radius: number;
  /** The opaque color under the source, which a see-through source shows */
  backdropColor: string;
  /** The see-through colors that the source shows over `backdropColor`, its own on top */
  shownColors: string[];
  /** The source's own inline styles that the stories change while they close into it */
  inline: { filter: string; translate: string; scale: string };
}

/** The page's own layer beside the stories, which recedes toward the middle of the screen */
interface BehindLayer {
  element: HTMLElement;
  origin: string;
  inlineOrigin: string;
  inlineScale: string;
}

/** Everything a frame of the motion needs, measured when the stories open and again when the screen's size changes */
interface Stage {
  card: HTMLElement;
  /** The card's own rect, which the window maps onto its corners */
  cardRect: Rect;
  cardRadius: number;
  /** The story at the source's end of the way: in the screen's proportions, as wide as the source and from its top */
  sourceRect: Rect;
  source?: Source;
  /** The source is a pill, into which the story would squeeze, so the window takes the pill's shape and color, with
   * the pill's picture in its middle, at the pill's end of the way */
  isNarrow: boolean;
  /** The source, not a pill, is wider than half the open window, as a banner is: its picture is as wide as the window,
   * so its content never grows far past its size, and a flick carries the window on past it only a little */
  isWide: boolean;
  behind: BehindLayer[];
  /** The screen, which a dragged window and its flight stay within */
  screen: Rect;
  isSourceHidden?: boolean;
}

/** The parts of the stage that move with the layout */
interface StageGeometry {
  cardRect: Rect;
  cardRadius: number;
  screen: Rect;
  source?: Source;
  behindOrigins: string[];
}

type Leg = 'open' | 'close';

/** A corner of the window, with its own spring along the window's way: 0 at the source and 1 on the open screen */
interface Corner {
  progress: number;
  velocity: number;
  response: number;
  /** Where the corner stood off the way when this leg started, which it leaves behind as it goes */
  offset: Point;
  startProgress: number;
  position: Point;
  /** Where the window's own corner stands, and how fast it moved over the last frame, in pixels per second */
  windowPosition?: Point;
  speed: number;
}

/** A corner that follows a finger, with its own spring on the screen */
interface FollowingCorner {
  position: Point;
  velocity: Point;
  response: number;
}

/** Where the corners that follow the finger are going, on which spring, and what runs once they are there */
interface FollowingGoal {
  motionId: number;
  targets: Point[];
  spring: Spring;
  onPlace?: NoneToVoidFunction;
}

interface SpringState {
  value: number;
  /** In units per second */
  velocity: number;
}

/** Where a flight goes, and when it is in place */
interface FlightWay {
  spring: Spring;
  target: number;
  place: { distance: number; speed: number };
  /** Where the window's corners end */
  windowGoals: Point[];
}

interface Flight {
  leg: Leg;
  corners: Corner[];
  /** The story the closing window starts from: on the open screen, or where a drag left it */
  from: Rect;
  /** How far the story has crossfaded into the source's picture, from 0 to 1, on the crossfade's own clock */
  crossfade: number;
  /** How far the story's content has faded out over its background, from 0 to 1, on the fade's own clock */
  contentFade: number;
  /** The seconds the flight has run, by its own clock */
  elapsed: number;
  /** Closing, how long the content's fade and the crossfade take and when the crossfade starts, in seconds */
  fades?: { contentTime: number; crossfadeStart: number; crossfadeTime: number };
  /** Closing from where a finger left the window, how fast the finger went, in pixels a second */
  dragSpeed?: number;
  /** The window's scale beyond the way's, as a flick carries it on shrinking, and its speed */
  shrink?: SpringState;
  /** After a drag, the window's center on a spring of its own toward the source's, which starts at the finger's speed */
  center?: { position: Point; velocity: Point };
  /** A pill's own color, which fills the window under the pill's content as part of its picture */
  colorFill?: HTMLElement;
  /** Where the window stands on the screen in the latest frame */
  windowBounds?: Rect;
}

/** How the window looks in a frame, beside where its corners are */
interface WindowLook {
  /** How far along the way the window is, which blurs, dims and pushes back the page behind it */
  progress: number;
  /** How far along its way the window flies, from the source at 0 to open at 1, even after a drag */
  wayProgress?: number;
  /** The window's height to the story's at its width */
  shownShare: number;
  opacity: number;
  /** How much of the source's picture shows over the story, filling the window in its proportions through its warp */
  pictureOpacity?: number;
  /** How much the story's content shows over the story's background */
  contentOpacity?: number;
  /** The window is dragged or closes from a drag, so its corners round steadily as it shrinks, without the flight's swell */
  isFromDrag?: boolean;
}

interface FlightFrame {
  /** Where the corners of the window's story stand */
  positions: Point[];
  look: WindowLook;
}

interface Spring {
  dampingRatio: number;
  /** The period of the undamped oscillation, in seconds */
  response: number;
}

interface Drag {
  rect: Rect;
  /** Where the finger took the window, on the open window */
  grab: Point;
  offset: Point;
  /** The finger's speed, in pixels per second */
  velocity: Point;
  time: number;
  isMouse: boolean;
}

// The springs of iOS opening and closing an app, which settle in about 450 and 380 ms
const OPEN_SPRING: Spring = { dampingRatio: 0.86, response: 0.42 };
const CLOSE_SPRING: Spring = { dampingRatio: 0.9, response: 0.36 };
const FOLLOW_SPRING: Spring = { dampingRatio: 0.9, response: 0.15 };
const SPRING_BACK: Spring = { dampingRatio: 0.86, response: 0.36 };
const SETTLE_SPRING: Spring = { dampingRatio: 0.8, response: 0.3 };
// The corners ahead in the direction of travel take this share less time, and the trailing ones this share more. A
// pill's window leans less, so its long sides stay straight.
const CORNER_LEAD = 0.56;
const NARROW_CORNER_LEAD = 0.25;
// Directions of the corners from the middle of the window: top left, top right, bottom right and bottom left
const CORNER_DIRECTIONS: Point[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => ({
  x: x / Math.SQRT2, y: y / Math.SQRT2,
}));
// The window is in place once every corner stands this close to its place, in pixels, and moves slower than this, in
// pixels a second, without waiting for the springs' last tails
const OPEN_PLACE = { distance: 0.5, speed: 20 };
const CLOSE_PLACE = { distance: 3, speed: 150 };
const FOLLOW_PLACE = { distance: 0.3, speed: 5 };
const SETTLE_DISTANCE = 0.0005;
const SETTLE_VELOCITY = 0.01;
// A late frame slows the motion down rather than skipping part of it
const MAX_FRAME_TIME = 1 / 30;
// The window has the screen's proportions but for this share of the way at the source's end, where it takes the
// source's. The close is the open played backwards, so it shares the open's shape along the way.
const SHAPE_SHARE = 0.25;
// Opening, the source's picture crossfades into the story on its own clock over this many seconds from the first frame,
// however fast the window goes, and content faded by a close comes back over the second
const STORY_CROSSFADE_TIME = 0.15;
const CONTENT_FADE_TIME = 0.15;
// Closing, both fades fit into the flight, as long as the window's own model foretells when the close starts, so the
// window lands as the source. The content fades out over its background from the first frame, for this share of the
// flight within these seconds. The story crossfades into the source's picture from halfway through the content's
// fade, for this share of the flight within these seconds, and ends by the last share of the flight unless that is
// too short.
const CONTENT_FADE_SHARE = 0.5;
const CONTENT_FADE_TIMES = [0.06, 0.12];
const CROSSFADE_SHARE = 0.6;
const CROSSFADE_TIMES = [0.08, 0.15];
const FADES_END_SHARE = 0.9;
// The step, in seconds, of the model that foretells the landing, and the longest flight it looks ahead for
const LANDING_STEP = 1 / 120;
const MAX_LANDING_TIME = 3;
// The stories' styles fade their content by this property of the window
const CONTENT_OPACITY_PROPERTY = '--story-content-opacity';
// The source takes over from its picture, the same by then, a frame later, in seconds
const HAND_OVER_DURATION = 1 / 60;
// A source wider than this many times its height and round at its ends is a pill; a banner as wide is not. A pill's
// picture is its own color filling the window and its content in the middle at its own size, smaller only in a window
// smaller than the pill, so the content never grows.
const NARROW_SOURCE_RATIO = 3;
// Over the share of the way at a pill's end, its window keeps the pill's proportions, up to this much taller further
// out, so it starts softly, and its corners stand in line, so it never tapers; it then grows on a curve to the open
// window's height
const PILL_HEIGHT_EXTRA = 0.1;
// A picture this close to fully shown counts as shown
const FULL = 0.999;
// A pill takes over where the window lands, at its own size
const NARROW_CLOSE_PLACE = { distance: 1, speed: 60 };
// A source of parts takes them over where they land, so the window comes as close to it as it does opening
const MORPH_CLOSE_PLACE = OPEN_PLACE;
// The corners grow rounder in flight, except for a wide source's
const FLIGHT_ROUNDING = 32;
const BEHIND_BLUR = 20;
const BEHIND_SCALE = 0.94;
const LOST_SOURCE_SCALE = 0.92;
const CROSSFADE_DURATION = 200;
// A drag gets its release only once it has gone `MOVE_THRESHOLD` of `captureEvents`, so the window follows from there
const DRAG_START_DISTANCE = 15;
const DRAG_CLOSE_DISTANCE = 120;
// A quick flick down closes the stories after a shorter drag
const DRAG_CLOSE_VELOCITY = 800;
const DRAG_SMALLEST_SCALE = 0.7;
// A dragged window stays within the screen, its bottom this far above the screen's, and eases into the edges over the
// second distance. Across, as on iOS, it stays as far from the sides of its place at rest, or half its room to a side
// where it has less, and eases into that limit over the third distance at most.
const DRAG_EDGE = 16;
const RUBBER_BAND = 40;
const DRAG_SIDE_RUBBER = 60;
// The window reaches its smallest scale once dragged by half of its height
const DRAG_SCALE_DISTANCE_SHARE = 0.5;
// Closing from a drag, the window flies back on a spring as quick as the finger's speed, from the first response at no
// speed to the second from a flick's speed on, in pixels a second. A drag slower than the slow speed lands at the
// source's size.
const DRAG_RESPONSES = [0.42, 0.26];
const DRAG_SLOW_SPEED = 500;
const DRAG_FLICK_SPEED = 2000;
// The finger's speed, in pixels a second, beyond which a flick throws the window no faster
const DRAG_MAX_SPEED = 3000;
// A flick carries the window on shrinking in its proportions over the last of the way, to this scale of a pill, of a
// wide source and of another one, and the source springs back to its size from there
const FLICK_NARROW_SCALE = 0.88;
const FLICK_WIDE_SCALE = 0.94;
const FLICK_SCALE = 0.75;
const FLICK_LANDING_SPRING: Spring = { dampingRatio: 0.7, response: 0.3 };
const ZERO: Point = { x: 0, y: 0 };

const FADE_IN: Keyframe[] = [{ opacity: 0 }, { opacity: 1 }];
const FADE_OUT: Keyframe[] = [{ opacity: 1 }, { opacity: 0 }];

/**
 * The stories open and close as iOS opens and closes an app. A window comes out from under the button that opens them,
 * which keeps its own look, and grows to show the whole story. The page behind blurs and dims, and recedes when the
 * story fills the screen. Each corner runs its own spring along the way, the ones in the direction of travel ahead,
 * so in flight the window is a tapered shape with the story mapped onto it in perspective.
 *
 * The close is the open played backwards: the button hides, and the window shrinks in the screen's proportions toward
 * it, taking its shape over the last of the way. From the first frame, the story's content fades out over its
 * background, and then the story crossfades into the button's picture, which fills the window and goes through its
 * perspective, both fitted into the flight that the window's own model foretells, so the window lands as the button.
 * Once both have ended and the window is in place, the button itself takes over where the picture stands, and the
 * stories leave the page a frame later. The open crossfades the picture into the story from its first frame.
 *
 * A pill, into which the story would squeeze, is the window itself at its end of the way: the window grows out of it
 * in width and height independently, and the pill's picture is the pill's color filling the window with the pill's
 * content at its own size in its middle. The close plays this backwards to land as the pill at its own size.
 *
 * On a touch screen the window follows a finger that drags it down, and closes from where the drag left it at its
 * speed, its size on a spring of its own that the button goes on with. When the button has left the screen, the window
 * shrinks and fades.
 */
export default function useStoryWindow({
  isOpen, isMotionDisabled, sourceRef, sourceCopy, sourceMorph, painter, rehearsal, shouldStartOver, onStartOver,
  onDragStart, onDragCancel, onDragClose, onPreempt,
}: {
  isOpen: boolean;
  isMotionDisabled: boolean;
  sourceRef?: ElementRef<HTMLElement>;
  /** The source as the window shows it while it opens. Without it, that is the source as it is by then. */
  sourceCopy?: HTMLElement;
  /** The source is drawn of parts, which turn into the story's own */
  sourceMorph?: StorySourceMorph;
  /** With it, the window first opens only once the device is ready for the flight */
  painter?: StoryPainter;
  /** With it and a `painter`, the window of the stories that have not opened yet gets ready for their flight unseen */
  rehearsal?: StoryRehearsal;
  /**
   * The stories show a page they would not open on. Opened again while they close, they start over on the page they
   * open on: `onStartOver` shows it, and the window opens anew from the source once it shows.
   */
  shouldStartOver?: boolean;
  onStartOver?: NoneToVoidFunction;
  onDragStart: NoneToVoidFunction;
  onDragCancel: NoneToVoidFunction;
  onDragClose: NoneToVoidFunction;
  /** A dialog has opened while the window waited for the device, so the stories are to close without having shown */
  onPreempt: NoneToVoidFunction;
}) {
  const rootRef = useRef<HTMLDivElement>();
  const cardRef = useRef<HTMLDivElement>();
  const backdropRef = useRef<HTMLDivElement>();
  const stageRef = useRef<Stage>();
  // The window's way while it opens or closes
  const flightRef = useRef<Flight>();
  // The window's corners while a finger drags it, or as it springs back, and where they go while they move
  const followingRef = useRef<FollowingCorner[]>();
  const followingGoalRef = useRef<FollowingGoal>();
  const snapshotRef = useRef<HTMLElement>();
  // A source drawn of parts turns into the story part by part, its picture built of them. Where its parts and the
  // story's stand is measured as a drag starts, while the story is still at rest, for the closing that may follow.
  const morphRef = useRef<StoryMorph>();
  // Removes at once what is left of the source's picture, fading out over the story after the window landed
  const removeLeavingMorphRef = useRef<NoneToVoidFunction>();
  const morphLayoutRef = useRef<StoryMorphLayout>();
  const crossfadesRef = useRef<Animation[]>([]);
  // Only the latest motion runs, so a new one takes over from wherever the previous one left the window
  const motionIdRef = useRef(0);
  // The source settling after the stories have closed into it, which outlives them
  const settleRef = useRef<{ id: number; source: Source }>();
  // The picture fading over the source that has just taken over from it
  const handOverRef = useRef<{ id: number; snapshot: HTMLElement }>();
  const dragRef = useRef<Drag>();
  // The stories have been opened again while they closed, and open once they show the page they start on
  const isStartingOverRef = useRef(false);
  // Until then, the window waits over its source unseen
  const [isReady, markReady] = useFlag(!painter);
  const isUnseenRef = useRef(Boolean(painter && sourceRef));
  const isToOpenRef = useRef(false);
  const [isRendered, setIsRendered] = useState(false);
  // A finger may drag the window only once it has opened
  const [isShown, setIsShown] = useState(false);
  // The source's parts have turned into the story's, which may play from there
  const [hasMorphLanded, setHasMorphLanded] = useState(false);

  // A source of parts turns into the story part by part, unless it is a pill
  function canMorph(stage: Stage) {
    return Boolean(sourceMorph && stage.source && !stage.isNarrow);
  }

  function getClosePlace(stage: Stage) {
    if (stage.isNarrow) return NARROW_CLOSE_PLACE;

    return morphRef.current ? MORPH_CLOSE_PLACE : CLOSE_PLACE;
  }

  const stopMotion = useLastCallback(() => {
    motionIdRef.current++;
    if (removeLeavingMorphRef.current) {
      // What is left of the source's picture goes at once, with the story's parts back in their places
      removeLeavingMorphRef.current();
      removeLeavingMorphRef.current = undefined;
      if (snapshotRef.current === morphRef.current?.snapshot) snapshotRef.current = undefined;
      releaseMorph();
    }
    crossfadesRef.current.forEach((animation) => animation.cancel());
    crossfadesRef.current = [];
  });

  const showSource = useLastCallback((stage: Stage) => {
    if (!stage.isSourceHidden || !stage.source) return;

    stage.source.element.style.filter = stage.source.inline.filter;
    stage.isSourceHidden = false;
  });

  // Even a source that stays in place under the stories hides while the window flies over it, so it never shows twice
  const hideSource = useLastCallback((stage: Stage, opacity = 0) => {
    if (!stage.source) return;

    stage.source.element.style.filter = `opacity(${opacity})`;
    stage.isSourceHidden = true;
  });

  const stopSettle = useLastCallback(() => {
    const settle = settleRef.current;
    if (!settle) return;

    settleRef.current = undefined;
    const { element, inline } = settle.source;
    element.style.translate = inline.translate;
    element.style.scale = inline.scale;
  });

  // The page behind gets its own look back, and the source shows again
  const restorePage = useLastCallback(() => {
    const stage = stageRef.current;
    stageRef.current = undefined;
    flightRef.current?.colorFill?.remove();
    flightRef.current = undefined;
    followingRef.current = undefined;
    followingGoalRef.current = undefined;
    snapshotRef.current?.remove();
    snapshotRef.current = undefined;
    releaseMorph();
    if (!stage) return;

    restoreBehind(stage.behind);
    showSource(stage);
  });

  // The story's parts get their own places back, and the picture of the source's parts is done with
  const releaseMorph = useLastCallback(() => {
    const morph = morphRef.current;
    if (!morph) return;

    morphRef.current = undefined;
    releaseStoryParts(morph);
  });

  const applyWindow = useLastCallback((stage: Stage, corners: Point[], look: WindowLook) => {
    const { card, cardRect, source } = stage;
    const scale = (distance(corners[0], corners[1]) + distance(corners[3], corners[2])) / 2 / cardRect.width;
    const inset = getWindowInset(cardRect, look.shownShare);
    const radius = getWindowRadius(stage, corners, look);
    const quad = corners.map(({ x, y }) => ({ x: x - cardRect.left, y: y - cardRect.top }));
    const homography = buildHomography(cardRect.width, cardRect.height, quad);

    card.style.transformOrigin = '0 0';
    card.style.transform = buildTransform(homography);
    card.style.clipPath = `inset(0 0 ${inset}px round ${radius / scale}px)`;
    // The clip alone rounds the window: the warp would enlarge the card's own corners, which would cut the picture of a
    // source wider than the card more than the source's do
    card.style.overflow = 'visible';
    card.style.opacity = look.opacity < 1 ? String(look.opacity) : '';
    // A source built of parts turns into the story part by part along the way, and the story's content comes in with
    // its parts, rather than on the fades' own clocks
    const morph = morphRef.current;
    const morphProgress = look.wayProgress ?? look.progress;
    const isOpening = flightRef.current?.leg !== 'close';
    const contentOpacity = morph
      ? applyStoryMorph(morph, {
        progress: morphProgress,
        isOpening,
        frameWidth: cardRect.width,
        windowHeight: cardRect.height - inset,
        mapping: buildWindowMapping(cardRect, homography),
        landingScale: flightRef.current?.shrink?.value,
      })
      : look.contentOpacity;
    if (morph && isOpening && morphProgress >= STORY_MORPH_LANDING) landMorph();
    if (contentOpacity !== undefined && contentOpacity < 1) {
      card.style.setProperty(CONTENT_OPACITY_PROPERTY, String(contentOpacity));
    } else {
      card.style.removeProperty(CONTENT_OPACITY_PROPERTY);
    }

    const backdrop = backdropRef.current;
    if (backdrop) {
      backdrop.style.opacity = String(look.progress);
      backdrop.style.backdropFilter = `blur(${BEHIND_BLUR * look.progress}px)`;
    }

    scaleBehind(stage.behind, look.progress);

    // The picture lies in the story's own frame, which the window's warp carries, in the middle of the window's part of
    // it, which it fills, or a wide source's as wide as it, so its content never grows far past its size. A pill's
    // content stands in the middle of the pill's color, which fills the window, at its own size on the screen, smaller
    // only to fit a window smaller than the pill.
    const snapshot = snapshotRef.current;
    if (snapshot && source && look.pictureOpacity !== undefined && !morph) {
      const { width, height } = source.rect;
      const windowHeight = cardRect.height - inset;
      const pictureScale = stage.isNarrow
        ? Math.min(cardRect.width / width, windowHeight / height, 1 / scale)
        : stage.isWide
          ? cardRect.width / width
          : Math.max(cardRect.width / width, windowHeight / height);
      snapshot.style.transform = `translate(${(cardRect.width - width * pictureScale) / 2}px, `
        + `${(windowHeight - height * pictureScale) / 2}px) scale(${pictureScale})`;
      // The picture fades as a whole, so the story shows through it as much as it is faded
      const picture = flightRef.current?.colorFill ?? snapshot;
      picture.style.opacity = String(look.pictureOpacity);
    }
  });

  /**
   * How far along its way the corner `index` is drawn. A pill's window brings its corners in line as it nears the share
   * of the way at the pill's end, and keeps them so there, so it has the pill's proportions and never tapers.
   */
  function getDrawnProgress(stage: Stage, flight: Flight, index: number) {
    const { progress } = flight.corners[index];
    if (!stage.isNarrow) return progress;

    const mean = flight.corners.reduce((sum, corner) => sum + corner.progress, 0) / flight.corners.length;

    return mean + (progress - mean) * smoothStep((mean - SHAPE_SHARE) / SHAPE_SHARE);
  }

  /** Where the corner `index` is drawn on the flight's way, as far along it as `getDrawnProgress` has it */
  function getDrawnCornerPosition(stage: Stage, flight: Flight, index: number) {
    return getCornerPosition(stage, flight, index, getDrawnProgress(stage, flight, index));
  }

  /** Where the corner `index` stands `progress` along the flight's way, with the offset it started the leg with */
  function getCornerPosition(stage: Stage, flight: Flight, index: number, progress: number) {
    const { offset, startProgress } = flight.corners[index];
    const base = getRectCorner(getStoryRect(stage, flight, progress), index);
    const weight = getOffsetWeight(flight.leg, startProgress, progress);

    return { x: base.x + offset.x * weight, y: base.y + offset.y * weight };
  }

  /**
   * The story's rect `progress` along the way, from the source's end to the open screen or where a drag left it. The
   * story fills the window's width from the window's top, which goes straight along the way.
   */
  function getStoryRect(stage: Stage, flight: Flight, wayProgress: number): Rect {
    const { cardRect, sourceRect } = stage;
    const to = flight.leg === 'open' ? cardRect : flight.from;
    // A pill's window is never smaller than the pill however far its springs carry it
    const progress = stage.isNarrow ? Math.max(0, wayProgress) : wayProgress;
    const sourceCenter = getRectCenter(stage.source?.rect ?? sourceRect);
    const width = lerp(sourceRect.width, to.width, progress);
    const centerX = lerp(sourceCenter.x, to.left + to.width / 2, progress);
    const height = (width * cardRect.height) / cardRect.width;
    if (!stage.isWide) {
      // A window keeps its middle on the way straight from the source's to the story's
      const centerY = lerp(sourceCenter.y, to.top + to.height / 2, progress);
      const windowHeight = height * getShownShare(stage, clamp(progress, 0, 1));

      return {
        left: centerX - width / 2, top: centerY - windowHeight / 2, width, height,
      };
    }

    // A wide source's window has its top go straight from the source's to the story's, so that its edges only ever
    // close in on the source or open out from it
    return {
      left: centerX - width / 2, top: lerp(sourceRect.top, to.top, progress), width, height,
    };
  }

  /** The window's rect `progress` along the way: the top of the story that it shows */
  function getWindowRect(stage: Stage, flight: Flight, progress: number): Rect {
    const story = getStoryRect(stage, flight, progress);

    return { ...story, height: story.height * getShownShare(stage, clamp(progress, 0, 1), flight) };
  }

  /**
   * The window's height to the story's: the source's proportions at its end of the way, the screen's at the other. A
   * pill's window grows as `getPillHeight` has it.
   */
  function getShownShare(stage: Stage, progress: number, flight?: Flight) {
    const { cardRect, source } = stage;
    if (!source) return 1;

    const screenShape = cardRect.height / cardRect.width;
    if (stage.isNarrow) {
      const width = lerp(source.rect.width, cardRect.width, progress);

      return Math.min(1, getPillHeight(source.rect, cardRect, progress) / (width * screenShape));
    }

    const sourceShape = source.rect.height / source.rect.width;
    const share = lerp(sourceShape, screenShape, smoothStep(progress / SHAPE_SHARE)) / screenShape;
    if (!stage.isWide) return share;

    // A wide source's window has its bottom go straight from the source's to the open window's, as its top does, so it
    // grows only as fast as the parts inside it go their ways, and its edges only ever close in on the source or open
    // out from it
    const to = flight && flight.leg !== 'open' ? flight.from : cardRect;
    const { sourceRect } = stage;
    const width = lerp(sourceRect.width, to.width, progress);
    const top = lerp(sourceRect.top, to.top, progress);
    const storyHeight = width * screenShape;
    const sourceBottom = source.rect.top + source.rect.height;
    const toBottom = to.top + to.height;
    const bottom = lerp(sourceBottom, toBottom, clamp(progress, 0, 1));

    return (bottom - top) / storyHeight;
  }

  /**
   * The window's height to the story's. A wide source's window has it as far along as its bottom corners are on average,
   * and its bottom where they have their own windows' bottoms: the corners go along the way at their own paces, and a
   * share taken at the mean of all four, or measured from top corners that lag, would have the bottom wait for them or
   * pass the source's and come back.
   */
  function getFlightShownShare(stage: Stage, flight: Flight) {
    const { cardRect } = stage;
    if (!stage.isWide) {
      const mean = flight.corners.reduce((sum, corner) => sum + corner.progress, 0) / flight.corners.length;
      return getShownShare(stage, clamp(mean, 0, 1));
    }

    const progresses = [2, 3].map((i) => clamp(getDrawnProgress(stage, flight, i), 0, 1));
    const share = getShownShare(stage, (progresses[0] + progresses[1]) / 2, flight);
    const corners = flight.corners.map((_, i) => getDrawnCornerPosition(stage, flight, i));
    const bottoms = [2, 3].map((i, k) => ({
      x: corners[i].x,
      y: corners[i].y - getStoryRect(stage, flight, progresses[k]).height * (1 - share),
    }));
    const homography = buildHomography(
      cardRect.width, cardRect.height, corners.map(({ x, y }) => ({ x: x - cardRect.left, y: y - cardRect.top })),
    );
    const bottom = mapPoint(
      invertHomography(homography),
      (bottoms[0].x + bottoms[1].x) / 2 - cardRect.left,
      (bottoms[0].y + bottoms[1].y) / 2 - cardRect.top,
    );

    return clamp(bottom.y / cardRect.height, 0, 1);
  }

  /** How the window looks with its story's corners at `positions`, `time` seconds after the previous frame */
  const buildLook = (stage: Stage, flight: Flight, positions: Point[], time = 0): WindowLook => {
    const progresses = flight.corners.map((corner) => corner.progress);
    const wayProgress = clamp(progresses.reduce((sum, value) => sum + value, 0) / progresses.length, 0, 1);
    const shownShare = getFlightShownShare(stage, flight);
    const { source } = stage;
    // After a drag, the page behind comes back as much as the window has shrunk toward the source's width, as it did
    // while the finger held the window
    const progress = flight.dragSpeed !== undefined
      ? Math.min(wayProgress, getShrinkProgress(stage, positions))
      : wayProgress;

    // Without its source, the window fades as it shrinks
    if (!source) return { progress, shownShare, opacity: progress };

    // Closing, the story's content fades out from the first frame, and then the story, mostly its background by then,
    // crossfades into the source's picture, both by the landing. Opening, the picture crossfades into the story from the first frame. Each
    // fade runs on its own clock however fast the window goes, and a turn has it go back from where it stands.
    let { crossfade, contentFade } = flight;
    const { elapsed, fades } = flight;
    if (flight.leg === 'open') {
      crossfade = Math.max(0, crossfade - time / STORY_CROSSFADE_TIME);
      contentFade = Math.max(0, contentFade - time / CONTENT_FADE_TIME);
    } else if (fades) {
      contentFade = Math.min(1, contentFade + time / fades.contentTime);
      crossfade = Math.min(1, crossfade + getFadingTime(elapsed, fades.crossfadeStart, time) / fades.crossfadeTime);
    }
    flight.crossfade = crossfade;
    flight.contentFade = contentFade;

    return {
      progress,
      wayProgress,
      shownShare,
      opacity: 1,
      pictureOpacity: smoothStep(crossfade),
      // Easing out, the content's fade shows from its first frames
      contentOpacity: 1 - timingFunctions.easeOutQuad(contentFade),
      isFromDrag: flight.dragSpeed !== undefined,
    };
  };

  /**
   * Moves the flight's corners `time` seconds along its `way`, and tells whether the window is in place. The window is
   * in place once its own corners are, at whatever size, without waiting for the springs' last tails.
   */
  function moveFlight(stage: Stage, flight: Flight, way: FlightWay, time: number) {
    const { spring, target, place, windowGoals } = way;
    flight.corners.forEach((corner) => {
      [corner.progress, corner.velocity] = stepSpring(
        { dampingRatio: spring.dampingRatio, response: corner.response },
        corner.progress,
        corner.velocity,
        target,
        time,
      );
    });
    const mean = flight.corners.reduce((sum, corner) => sum + corner.progress, 0) / flight.corners.length;
    let framePositions = flight.corners.map((_, i) => getDrawnCornerPosition(stage, flight, i));
    // After a drag, the window's center goes its own way to the source's, which a throw sideways bends
    const { center, shrink, dragSpeed = 0 } = flight;
    if (center) {
      const goal = getRectCenter(stage.source?.rect ?? stage.sourceRect);
      const [x, velocityX] = stepSpring(spring, center.position.x, center.velocity.x, goal.x, time);
      const [y, velocityY] = stepSpring(spring, center.position.y, center.velocity.y, goal.y, time);
      center.position = { x, y };
      center.velocity = { x: velocityX, y: velocityY };
      const wayCenter = getRectCenter(getWindowRect(stage, flight, mean));
      // A wide window goes up or down only along its way, whose edges close in on the source, as a spring of its own
      // would have the window's middle reach the source's while the window is still tall and stretch past the source
      const shift = subtract(center.position, wayCenter);
      framePositions = translatePoints(framePositions, stage.isWide ? { x: shift.x, y: 0 } : shift);
    }
    // A flick carries the window on shrinking in its proportions over the last of the way
    const shownShare = getFlightShownShare(stage, flight);
    let positions = framePositions;
    if (shrink) {
      const smallest = stage.isNarrow ? FLICK_NARROW_SCALE : stage.isWide ? FLICK_WIDE_SCALE : FLICK_SCALE;
      const flick = clamp((dragSpeed - DRAG_SLOW_SPEED) / (DRAG_FLICK_SPEED - DRAG_SLOW_SPEED), 0, 1);
      const scale = 1 - (1 - smallest) * flick * smoothStep((SHAPE_SHARE - Math.max(0, mean)) / SHAPE_SHARE);
      if (time) shrink.velocity = (scale - shrink.value) / time;
      shrink.value = scale;
      const windowCenter = getBoundsCenter(getWindowCorners(stage.cardRect, framePositions, shownShare));
      positions = scaleAbout(framePositions, windowCenter, scale);
    }
    // A thrown window may reach the screen's edge, but not go past it
    if (center) {
      const bounds = getBounds(getWindowCorners(stage.cardRect, positions, shownShare));
      const shift = getShiftIntoRect(bounds, stage.screen);
      positions = translatePoints(positions, shift);
      framePositions = translatePoints(framePositions, shift);
    }
    flight.corners.forEach((corner, i) => {
      corner.position = positions[i];
    });

    let isInPlace = true;
    const windowCorners = getWindowCorners(stage.cardRect, framePositions, shownShare);
    flight.corners.forEach((corner, i) => {
      if (time && corner.windowPosition) corner.speed = distance(windowCorners[i], corner.windowPosition) / time;
      corner.windowPosition = windowCorners[i];
      isInPlace &&= distance(windowCorners[i], windowGoals[i]) < place.distance && corner.speed < place.speed;
    });

    return isInPlace;
  }

  /** How many seconds the closing window takes to come into place, by its own model run ahead without drawing it */
  function measureLandingTime(stage: Stage, flight: Flight, way: FlightWay) {
    const model = copyFlight(flight);
    let time = 0;
    while (time < MAX_LANDING_TIME) {
      time += LANDING_STEP;
      if (moveFlight(stage, model, way, LANDING_STEP)) break;
    }

    return time;
  }

  /** Gives the flight's corners their paces along its way on `spring`, each from where it is */
  function startOnWay(stage: Stage, flight: Flight, spring: Spring) {
    const isOpening = flight.leg === 'open';
    const target = isOpening ? 1 : 0;
    const way: FlightWay = {
      spring,
      target,
      // A pill takes over where the window lands
      place: isOpening ? OPEN_PLACE : getClosePlace(stage),
      // The window ends on the screen opening, and on the source's own frame closing
      windowGoals: rectToCorners(isOpening ? stage.cardRect : (stage.source?.rect ?? stage.sourceRect)),
    };
    const goals = flight.corners.map((_, i) => getCornerPosition(stage, flight, i, target));
    // The corners heading the way the window goes lead: for a wide source, the way the window that shows goes, from the
    // banner down to the screen and back up, rather than the story it is cut out of
    const progressNow = flight.corners.reduce((sum, corner) => sum + corner.progress, 0) / flight.corners.length;
    const direction = stage.isWide
      ? normalize(subtract(
        getCenter(way.windowGoals),
        getRectCenter(getWindowRect(stage, flight, clamp(progressNow, 0, 1))),
      ))
      : normalize(subtract(getCenter(goals), getCenter(flight.corners.map((c) => c.position))));
    const lead = stage.isNarrow ? NARROW_CORNER_LEAD : CORNER_LEAD;
    flight.corners.forEach((corner, i) => {
      corner.response = spring.response * (1 - lead * dot(CORNER_DIRECTIONS[i], direction));
    });

    return way;
  }

  /** The frames of the window's flight out of its source, as they would be drawn at an even pace */
  function modelOpening(stage: Stage, flight: Flight) {
    const model = copyFlight(flight);
    const way = startOnWay(stage, model, OPEN_SPRING);
    const frames: FlightFrame[] = [];
    let nextShare = 0;
    for (let time = 0; time < MAX_LANDING_TIME; time += REHEARSED_STEP) {
      const step = time ? REHEARSED_STEP : 0;
      const isInPlace = moveFlight(stage, model, way, step);
      const positions = model.corners.map(({ position }) => position);
      const look = buildLook(stage, model, positions, step);
      const share = getWayShare(look);
      if (isInPlace || share >= nextShare) {
        frames.push({ positions, look });
        nextShare = share + REHEARSED_SHARE;
      }
      if (isInPlace) break;
    }

    return frames;
  }

  /** Runs the flight's corners along its way on `spring`, and calls `onPlace` once in place */
  const runFlight = useLastCallback((stage: Stage, spring: Spring, onPlace: NoneToVoidFunction) => {
    const flight = flightRef.current!;
    const isOpening = flight.leg === 'open';
    const way = startOnWay(stage, flight, spring);
    if (!isOpening && stage.source) flight.fades = getCloseFades(measureLandingTime(stage, flight, way));

    stopMotion();
    const motionId = motionIdRef.current;
    let lastTime: number | undefined;
    animate(() => {
      if (motionId !== motionIdRef.current) return false;

      // The first frame moves nothing, so a slow first frame does not skip part of the way
      const now = performance.now();
      const time = lastTime === undefined ? 0 : Math.min((now - lastTime) / 1000, MAX_FRAME_TIME);
      lastTime = now;
      flight.elapsed += time;
      let isInPlace = moveFlight(stage, flight, way, time);
      const positions = flight.corners.map((corner) => corner.position);
      const look = buildLook(stage, flight, positions, time);
      flight.windowBounds = getBounds(getWindowCorners(stage.cardRect, positions, look.shownShare));
      // The source takes over once both the content's fade and the crossfade have ended
      if (!isOpening && look.pictureOpacity !== undefined) {
        isInPlace &&= look.pictureOpacity >= FULL && (look.contentOpacity ?? 0) <= 1 - FULL;
      }

      requestMutation(() => {
        if (motionId !== motionIdRef.current) return;

        applyWindow(stage, positions, look);
        if (isInPlace) onPlace();
      });

      return !isInPlace;
    }, requestMeasure);
  });

  /**
   * Sends the corners that follow the finger to `targetRect` on `spring`, the ones nearest `lead` faster. While they
   * already move, they go on toward the new goal on their own clock, so a finger or a mouse that moves more often than
   * the screen draws never holds them back.
   */
  const runFollowing = useLastCallback((
    stage: Stage, targetRect: Rect, spring: Spring, lead: Point, onPlace?: NoneToVoidFunction,
  ) => {
    const corners = followingRef.current!;
    corners.forEach((corner, i) => {
      corner.response = spring.response * (1 - CORNER_LEAD * dot(CORNER_DIRECTIONS[i], lead));
    });
    const goal = { targets: rectToCorners(targetRect), spring, onPlace };
    const running = followingGoalRef.current;
    if (running?.motionId === motionIdRef.current) {
      Object.assign(running, goal);
      return;
    }

    stopMotion();
    const motionId = motionIdRef.current;
    const following: FollowingGoal = { motionId, ...goal };
    followingGoalRef.current = following;
    let lastTime: number | undefined;
    animate(() => {
      if (motionId !== motionIdRef.current) return false;

      const { targets, onPlace: onArrival } = following;
      const now = performance.now();
      const time = lastTime === undefined ? 0 : Math.min((now - lastTime) / 1000, MAX_FRAME_TIME);
      lastTime = now;
      let isInPlace = true;
      corners.forEach((corner, i) => {
        const cornerSpring = { dampingRatio: following.spring.dampingRatio, response: corner.response };
        const [x, velocityX] = stepSpring(cornerSpring, corner.position.x, corner.velocity.x, targets[i].x, time);
        const [y, velocityY] = stepSpring(cornerSpring, corner.position.y, corner.velocity.y, targets[i].y, time);
        corner.position = { x, y };
        corner.velocity = { x: velocityX, y: velocityY };
        isInPlace &&= distance(corner.position, targets[i]) < FOLLOW_PLACE.distance
          && Math.hypot(velocityX, velocityY) < FOLLOW_PLACE.speed;
      });
      const positions = isInPlace ? targets : corners.map((corner) => corner.position);
      // The page behind comes back as much as the window has shrunk toward the source's width
      const progress = getShrinkProgress(stage, positions);

      // A goal set from here on starts the corners moving again
      if (isInPlace) followingGoalRef.current = undefined;

      requestMutation(() => {
        if (motionId !== motionIdRef.current) return;

        applyWindow(stage, positions, {
          progress, shownShare: 1, opacity: 1, isFromDrag: true,
        });
        if (isInPlace) onArrival?.();
      });

      return !isInPlace;
    }, requestMeasure);
  });

  const clearCard = useLastCallback((stage: Stage) => {
    stage.card.style.transformOrigin = '';
    stage.card.style.transform = '';
    stage.card.style.clipPath = '';
    stage.card.style.overflow = '';
    stage.card.style.opacity = '';
    stage.card.style.removeProperty(CONTENT_OPACITY_PROPERTY);
    flightRef.current?.colorFill?.remove();
    flightRef.current = undefined;
    followingRef.current = undefined;
    followingGoalRef.current = undefined;
  });

  // The stories are open. The source stays hidden under them until they close into it, as a card leaves the page around
  // it in view.
  const finishOpen = useLastCallback(() => {
    const stage = stageRef.current!;
    clearCard(stage);
    if (morphRef.current) {
      // The parts stand where the story's own do now that the window is at rest, and give their places back
      landMorph();
      releaseMorph();
    } else {
      snapshotRef.current?.remove();
    }
    snapshotRef.current = undefined;
    setIsShown(true);
  });

  // The parts have landed in the story's: what is left of the source's picture, its card over the story's, gives way to
  // the story, which goes on from there while the window settles, the parts kept in their places on the screen
  const landMorph = useLastCallback(() => {
    const morph = morphRef.current;
    if (!morph || removeLeavingMorphRef.current) return;

    removeLeavingMorphRef.current = leaveStoryMorph(morph);
    setHasMorphLanded(true);
  });

  /**
   * The source takes over from its picture where and as large as the picture stands, in the frame that removes the
   * picture and the window, and settles on its own spring; the stories leave the page a frame later
   */
  const handOver = useLastCallback(() => {
    const stage = stageRef.current!;
    const flight = flightRef.current;
    const { source } = stage;
    const snapshot = snapshotRef.current;
    restoreBehind(stage.behind);
    // Nothing of the dim and the blur is left over the source as it takes over
    if (backdropRef.current) backdropRef.current.style.opacity = '0';
    stage.card.style.opacity = '0';
    if (!source || !snapshot) {
      requestAnimationFrame(() => {
        setIsRendered(false);
      });
      return;
    }

    snapshotRef.current = undefined;
    const morph = morphRef.current;
    if (morph) {
      // The parts' picture is the source itself by now, which the source takes over from
      resetStoryMorphPicture(morph);
      releaseMorph();
    }
    showSource(stage);
    // The picture leaves the window, flat by now, for the page, where it stands as the window does
    const { rect } = source;
    const bounds = flight?.windowBounds ?? rect;
    const pictureScale = Math.max(bounds.width / rect.width, bounds.height / rect.height);
    const offset = subtract(getRectCenter(bounds), getRectCenter(rect));
    Object.assign(snapshot.style, {
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      transformOrigin: '',
      transform: `translate(${offset.x}px, ${offset.y}px) scale(${pictureScale})`,
      // A pill's picture takes its color along, so its content covers the pill's own rather than doubling it
      ...(stage.isNarrow && getShownBackground(source)),
    });
    rootRef.current!.appendChild(snapshot);
    // After a drag, the source goes on from the window's size and its speed. Otherwise, it settles into its place.
    const shrink = flight?.shrink;
    if (shrink) {
      settle(source, offset, { value: pictureScale, velocity: shrink.velocity }, FLICK_LANDING_SPRING, snapshot);
    } else if (!stage.isNarrow) {
      settle(source, offset, { value: pictureScale, velocity: 0 }, SETTLE_SPRING, snapshot);
    }

    // The picture fades over the source, which shows any difference between them without a blink, and the stories
    // leave the page after it
    const id = Date.now();
    const startOpacity = Number(snapshot.style.opacity || 1);
    handOverRef.current = { id, snapshot };
    let elapsed = 0;
    let lastTime: number | undefined;
    animate(() => {
      if (handOverRef.current?.id !== id) return false;

      const now = performance.now();
      elapsed += lastTime === undefined ? 0 : Math.min((now - lastTime) / 1000, MAX_FRAME_TIME);
      lastTime = now;
      const share = Math.min(1, elapsed / HAND_OVER_DURATION);
      requestMutation(() => {
        if (handOverRef.current?.id !== id) return;

        if (share < 1) {
          snapshot.style.opacity = String(startOpacity * (1 - share));
          return;
        }

        stopHandOver();
        setIsRendered(false);
      });

      return share < 1;
    }, requestMeasure);
  });

  const stopHandOver = useLastCallback(() => {
    const snapshot = handOverRef.current?.snapshot;
    handOverRef.current = undefined;
    snapshot?.remove();
  });

  /**
   * Brings the source back from `offset` and `scale` to its place and size, its scale on `scaleSpring`, with its
   * fading `picture` over it
   */
  const settle = useLastCallback((
    source: Source, offset: Point, scale: SpringState, scaleSpring: Spring, picture: HTMLElement,
  ) => {
    stopSettle();
    const id = Date.now();
    settleRef.current = { id, source };
    const { element } = source;
    let shift = 1;
    let shiftVelocity = 0;
    let lastTime: number | undefined;
    const draw = (shiftShare: number, scaleValue: number) => {
      const x = offset.x * shiftShare;
      const y = offset.y * shiftShare;
      element.style.translate = `${x}px ${y}px`;
      element.style.scale = String(scaleValue);
      if (picture.isConnected) picture.style.transform = `translate(${x}px, ${y}px) scale(${scaleValue})`;
    };
    draw(shift, scale.value);

    animate(() => {
      if (settleRef.current?.id !== id) return false;

      const now = performance.now();
      const time = lastTime === undefined ? 0 : Math.min((now - lastTime) / 1000, MAX_FRAME_TIME);
      lastTime = now;
      [shift, shiftVelocity] = stepSpring(SETTLE_SPRING, shift, shiftVelocity, 0, time);
      [scale.value, scale.velocity] = stepSpring(scaleSpring, scale.value, scale.velocity, 1, time);
      const isSettled = Math.abs(shift) < SETTLE_DISTANCE && Math.abs(shiftVelocity) < SETTLE_VELOCITY
        && Math.abs(scale.value - 1) < SETTLE_DISTANCE && Math.abs(scale.velocity) < SETTLE_VELOCITY;
      const shiftShare = shift;
      const scaleValue = scale.value;
      requestMutation(() => {
        if (settleRef.current?.id !== id) return;

        if (isSettled) {
          stopSettle();
        } else {
          draw(shiftShare, scaleValue);
        }
      });

      return !isSettled;
    }, requestMeasure);
  });

  /** Gives the window and the source back what the motion has changed, the window hidden */
  const hideWindow = useLastCallback(() => {
    stopMotion();
    if (stageRef.current) clearCard(stageRef.current);
    restorePage();
    if (cardRef.current) cardRef.current.style.opacity = '0';
    if (backdropRef.current) backdropRef.current.style.opacity = '0';
  });

  const open = useLastCallback(() => {
    // Still on the page, the stories are closing. From a later page they give the window and the source back at once,
    // the window hidden, and open from the source as they would from rest once their first page shows.
    if (isRendered && shouldStartOver && onStartOver && !isMotionDisabled) {
      stopSettle();
      stopHandOver();
      hideWindow();
      isStartingOverRef.current = true;
      onStartOver();
      return;
    }
    // Without motion, the page changes under the story as it fades in from nothing
    if (isRendered && shouldStartOver && isMotionDisabled) onStartOver?.();

    setIsRendered(true);
    setIsShown(false);
    setHasMorphLanded(false);
    stopSettle();
    stopHandOver();
    isToOpenRef.current = true;
    requestForcedReflow(() => {
      // The stories have closed again
      if (!isToOpenRef.current) return undefined;

      const card = cardRef.current!;
      const root = rootRef.current!;
      const stage = stageRef.current ?? measureStage(card, root, sourceRef?.current, isMotionDisabled);
      const shouldMorph = !snapshotRef.current && canMorph(stage);

      return () => {
        stopMotion();
        if (isMotionDisabled) {
          openStill();
          return;
        }

        if (!shouldMorph) {
          startOpen(stage);
          return;
        }

        // The story lays out its scene in this frame, so its parts are measured in the next one, while the story and
        // its dim stay hidden and the source shows on. A closing meanwhile only fades the hidden story out.
        card.style.opacity = '0';
        if (backdropRef.current) backdropRef.current.style.opacity = '0';
        const motionId = motionIdRef.current;
        requestMeasure(() => {
          const { source } = stage;
          if (motionId !== motionIdRef.current || !source) return;

          const layout = measureStoryMorph(card, source.element);
          requestMutation(() => {
            if (motionId !== motionIdRef.current) return;

            morphRef.current = buildStoryMorph(card, stage.cardRect.width, source, layout, sourceMorph);
            snapshotRef.current = morphRef.current.snapshot;
            startOpen(stage);
          });
        });
      };
    });
  });

  const startOpen = useLastCallback((stage: Stage) => {
    const { card } = stage;
    stageRef.current = stage;
    // The window may have resized while the story's parts were being laid out
    requestMeasure(remeasure);
    // Opening again while the stories close goes on from where the window is, each corner leaving its offset from
    // the opening's way behind as it goes
    const previous = flightRef.current;
    const flight: Flight = {
      leg: 'open',
      corners: [],
      from: stage.cardRect,
      crossfade: previous?.crossfade ?? 1,
      contentFade: previous?.contentFade ?? 0,
      elapsed: 0,
    };
    flight.corners = previous
      ? previous.corners.map((corner) => ({ ...corner, offset: ZERO, startProgress: corner.progress }))
      : rectToCorners(stage.sourceRect).map((position) => ({
        progress: 0, velocity: 0, response: 0, offset: ZERO, startProgress: 0, position, speed: 0,
      }));
    flight.corners.forEach((corner, i) => {
      corner.offset = subtract(corner.position, getDrawnCornerPosition(stage, flight, i));
    });
    flightRef.current = flight;
    const { source } = stage;
    if (source) {
      snapshotRef.current ??= appendSnapshot(card, source, stage.isNarrow, sourceCopy);
      if (stage.isNarrow) {
        flight.colorFill = wrapInColorFill(card, snapshotRef.current, source, previous?.colorFill);
      }
    }
    if (previous?.colorFill !== flight.colorFill) previous?.colorFill?.remove();
    if (!isUnseenRef.current) takeOff(stage, flight);
    else if (isToOpenRef.current) void rehearse(stage, flight, painter!);
    else void rehearseAhead(stage, flight, painter!, rehearsal!);
  });

  function markSeen() {
    isUnseenRef.current = false;
    markReady();
  }

  function openStill() {
    markSeen();
    if (cardRef.current) cardRef.current.style.opacity = '';
    if (backdropRef.current) Object.assign(backdropRef.current.style, { opacity: '', backdropFilter: '' });
    crossfade(true);
  }

  const takeOff = useLastCallback((stage: Stage, flight: Flight) => {
    markSeen();
    hideSource(stage);
    const positions = flight.corners.map((corner) => corner.position);
    applyWindow(stage, positions, buildLook(stage, flight, positions));
    runFlight(stage, OPEN_SPRING, finishOpen);
  });

  /** Tells whether the device has had much to do for the latest pose, which it gets after its frame */
  async function finishPose(companion: StoryPainter, getIsLate: () => boolean) {
    await runInNextFrame();
    const sentAt = performance.now();
    await companion.finishWork(getIsLate);
    const hasMore = performance.now() - sentAt > LONGEST_READY_WORK && !getIsLate();
    await runInNextFrame();

    return hasMore;
  }

  /**
   * Has the window take the poses of its flight, too faint to see over the source, until the browser has got ready all
   * they are drawn with. The first time, that takes many frames, which the flight would lose.
   */
  const rehearse = useLastCallback(async (stage: Stage, flight: Flight, companion: StoryPainter) => {
    stopMotion();
    const motionId = motionIdRef.current;
    const deadline = performance.now() + LONGEST_REHEARSAL;
    const getIsLate = () => performance.now() >= deadline;
    const warmingUp = companion.warmUp();

    async function takePoses(poses: FlightFrame[], shouldFinishEach?: boolean) {
      for (const pose of poses) {
        if (motionId !== motionIdRef.current || getIsLate()) return;

        await runInNextFrame(() => {
          if (motionId === motionIdRef.current) applyPose(stage, pose);
        });
        // The browser may still be drawing the pose's parts, which gives the device more to do
        while (shouldFinishEach && await finishPose(companion, getIsLate));
      }
    }

    const isRehearsed = rehearsedSources.has(sourceRef!);
    // The window is on the page already, and would show for a frame if it waited for the next one
    const frames = modelOpening(stage, flight);
    const poses = (isRehearsed ? HURRIED_POSES.slice(-1) : HURRIED_POSES).map((share) => (
      frames.find(({ look }) => getWayShare(look) >= share) ?? frames[frames.length - 1]
    ));
    applyPose(stage, poses[0]);
    if (!isRehearsed) {
      await takePoses(poses.slice(1));
      // A busy device takes only the latest of the poses that have come meanwhile
      if (await finishPose(companion, getIsLate)) await takePoses(poses, true);
    }
    await Promise.race([warmingUp, pause(Math.max(0, deadline - performance.now()))]);
    requestMutation(() => {
      if (motionId !== motionIdRef.current) return;

      rehearsedSources.add(sourceRef!);
      // The page may have changed meanwhile, so all is measured anew without the pose, which takes no frame of its own
      restoreBehind(stage.behind);
      showSource(stage);
      requestForcedReflow(() => {
        if (motionId !== motionIdRef.current) return undefined;

        const nextStage = measureStage(stage.card, rootRef.current!, sourceRef!.current, false);

        return () => endRehearsal(stage, flight, nextStage);
      });
    });
  });

  /**
   * Does the same before the user opens the stories, a frame of the flight at a time and only while the page is at rest.
   * While it is not, as when the user scrolls it, nothing of the window is left to draw.
   */
  const rehearseAhead = useLastCallback(async (
    stage: Stage, flight: Flight, companion: StoryPainter, { getIsAtRest, waitForRest, onEnd }: StoryRehearsal,
  ) => {
    stopMotion();
    const motionId = motionIdRef.current;
    const getIsCurrent = () => motionId === motionIdRef.current;

    const hide = () => {
      if (!getIsCurrent()) return;

      stage.card.style.opacity = '0';
      if (backdropRef.current) Object.assign(backdropRef.current.style, { opacity: '0', backdropFilter: '' });
      restoreBehind(stage.behind);
      showSource(stage);
    };

    hide();
    await companion.warmUp(waitForRest);
    // Chrome picks the size to draw a part at by the sizes it had before, so they come in the order of the flight
    const frames = modelOpening(stage, flight);
    const steps = [
      ...REHEARSED_BLURS.map((blurs) => [frames[0], blurs] as const),
      ...frames.map((frame) => [frame, ''] as const),
    ];
    for (const [frame, blurs] of steps) {
      const resting = waitForRest();
      if (resting) await runInNextFrame(hide);
      await resting;
      if (!getIsCurrent()) return;

      const deadline = performance.now() + LONGEST_POSE_AHEAD;
      const getIsLate = () => !getIsCurrent() || !getIsAtRest() || performance.now() >= deadline;
      await runInNextFrame(() => {
        if (getIsCurrent()) applyPose(stage, frame, blurs);
      });
      while (await finishPose(companion, getIsLate));
    }
    await runInNextFrame(hide);
    if (!getIsCurrent()) return;

    rehearsedSources.add(sourceRef!);
    onEnd();
  });

  const endRehearsal = useLastCallback((stage: Stage, flight: Flight, nextStage: Stage) => {
    // The window would come out under a dialog that has opened meanwhile
    if (getIsAnyModalOpen()) {
      onPreempt();
      return;
    }

    if (!isMotionDisabled && getIsInPlace(stage, nextStage)) {
      // The flight starts with what the browser has drawn for the last pose, in the colors that the page has by now
      stage.source = nextStage.source;
      if (flight.colorFill && stage.source) Object.assign(flight.colorFill.style, getShownBackground(stage.source));
      takeOff(stage, flight);
      return;
    }

    hideWindow();
    if (isMotionDisabled) {
      openStill();
      return;
    }

    isUnseenRef.current = false;
    startOpen(nextStage);
  });

  function applyPose(stage: Stage, { positions, look }: FlightFrame, blurs = REHEARSED_BLURS.join(' ')) {
    // The page behind stays as it is
    applyWindow(stage, positions, { ...look, progress: UNSEEN_PROGRESS, opacity: UNSEEN_OPACITY });
    const backdrop = backdropRef.current;
    if (backdrop) {
      backdrop.style.opacity = String(UNSEEN_OPACITY);
      backdrop.style.backdropFilter = blurs;
    }
    hideSource(stage, 1 - UNSEEN_OPACITY);
  }

  const close = useLastCallback(() => {
    const stage = stageRef.current;
    const drag = dragRef.current;
    dragRef.current = undefined;
    isToOpenRef.current = false;
    setIsShown(false);
    if (isUnseenRef.current) {
      hideWindow();
      setIsRendered(false);
      return;
    }
    if (isMotionDisabled || !stage) {
      crossfade(false);
      return;
    }

    // A source that has left the page since the opening has the window shrink and fade instead
    if (stage.source && !stage.source.element.isConnected) {
      stage.source = undefined;
      stage.sourceRect = scaleRect(stage.cardRect, LOST_SOURCE_SCALE);
      stage.isNarrow = false;
      stage.isWide = false;
      snapshotRef.current?.remove();
      snapshotRef.current = undefined;
      releaseMorph();
    }

    // What is left of the source's picture as it gives way to the story goes at once, so a close as it does turns the
    // story into the source anew, from where its parts stand
    if (removeLeavingMorphRef.current) stopMotion();

    // Where the story's parts stand is measured before the window leaves its rest, after a drag as it started
    const layout = drag ? morphLayoutRef.current : undefined;
    morphLayoutRef.current = undefined;
    if (stage.source && !snapshotRef.current && !layout && canMorph(stage)) {
      // A source of parts that has nothing of its picture in the window yet has its parts measured where they stand,
      // and the window starts closing in the next frame
      stopMotion();
      const motionId = motionIdRef.current;
      requestMeasure(() => {
        const { source } = stage;
        if (motionId !== motionIdRef.current || !source) return;

        const measured = measureStoryMorph(stage.card, source.element);
        requestMutation(() => {
          if (motionId === motionIdRef.current) startClose(stage, drag, measured);
        });
      });
      return;
    }

    startClose(stage, drag, layout);
  });

  const startClose = useLastCallback((stage: Stage, drag?: Drag, layout?: StoryMorphLayout) => {
    // The window closes from wherever it stands: open on the whole screen, still opening, or dragged
    const previous = flightRef.current;
    const following = followingRef.current;
    const from = drag?.rect ?? stage.cardRect;
    const flight: Flight = {
      leg: 'close',
      corners: [],
      from,
      crossfade: previous?.crossfade ?? 0,
      contentFade: previous?.contentFade ?? 0,
      elapsed: 0,
      // A flick's speed shortens the flight and carries the window on shrinking at its end
      dragSpeed: drag && Math.hypot(drag.velocity.x, drag.velocity.y),
      shrink: drag && { value: 1, velocity: 0 },
    };
    if (previous) {
      flight.corners = previous.corners.map((corner) => ({ ...corner }));
    } else {
      // The window starts from exactly where the finger left it, its center going on at the finger's speed
      const positions = following?.map((corner) => corner.position) ?? rectToCorners(from);
      flight.corners = positions.map((position) => ({
        progress: 1, velocity: 0, response: 0, offset: ZERO, startProgress: 1, position, speed: 0,
      }));
      if (drag) flight.center = { position: getRectCenter(from), velocity: limitLength(drag.velocity, DRAG_MAX_SPEED) };
    }
    // Each corner leaves its offset from the closing's way behind as it goes
    flight.corners.forEach((corner, i) => {
      corner.startProgress = corner.progress;
      corner.offset = ZERO;
      corner.offset = subtract(corner.position, getDrawnCornerPosition(stage, flight, i));
    });
    followingRef.current = undefined;
    followingGoalRef.current = undefined;
    flightRef.current = flight;

    const { source } = stage;
    if (source && !snapshotRef.current && layout) {
      morphRef.current = buildStoryMorph(stage.card, stage.cardRect.width, source, layout, sourceMorph);
      snapshotRef.current = morphRef.current.snapshot;
    }
    if (source) {
      snapshotRef.current ??= appendSnapshot(stage.card, source, stage.isNarrow);
      if (stage.isNarrow) {
        flight.colorFill = wrapInColorFill(stage.card, snapshotRef.current, source, previous?.colorFill);
      }
      hideSource(stage);
    }
    if (previous?.colorFill !== flight.colorFill) previous?.colorFill?.remove();
    // The picture comes in hidden or as faded as a turn left it, in this frame rather than the loop's first
    const positions = flight.corners.map((corner) => corner.position);
    applyWindow(stage, positions, buildLook(stage, flight, positions));

    const spring = flight.dragSpeed === undefined
      ? CLOSE_SPRING
      : {
        ...CLOSE_SPRING,
        response: lerp(DRAG_RESPONSES[0], DRAG_RESPONSES[1], Math.min(1, flight.dragSpeed / DRAG_FLICK_SPEED)),
      };
    runFlight(stage, spring, handOver);
  });

  /** Runs in the frame that shows the stories, which would otherwise show whole before they fade in */
  function crossfade(isOpening: boolean) {
    const plans: [Element | undefined, Keyframe[]][] = [
      [cardRef.current, isOpening ? FADE_IN : FADE_OUT],
      [backdropRef.current, isOpening ? FADE_IN : FADE_OUT],
    ];
    stopMotion();
    crossfadesRef.current = plans.flatMap(([element, keyframes]) => (
      element ? [element.animate(keyframes, { duration: CROSSFADE_DURATION, fill: 'both' })] : []
    ));
    crossfadesRef.current[0]?.finished.then(() => {
      if (!isOpening) {
        setIsRendered(false);
        return;
      }

      crossfadesRef.current.forEach((animation) => animation.cancel());
      crossfadesRef.current = [];
      setIsShown(true);
    }, () => undefined);
  }

  useLayoutEffect(() => {
    if (isOpen) {
      open();
    } else if (isStartingOverRef.current) {
      // Closed again before starting over, the stories have nothing left on the screen and leave the page
      isStartingOverRef.current = false;
      setIsRendered(false);
    } else if (cardRef.current) {
      close();
    }
  }, [isOpen, open, close]);

  const startRehearsal = useLastCallback(() => {
    if (isToOpenRef.current || isRendered) return;

    requestForcedReflow(() => {
      if (isToOpenRef.current || !cardRef.current) return undefined;

      const stage = measureStage(cardRef.current, rootRef.current!, sourceRef!.current, false);

      return () => {
        if (!isToOpenRef.current && cardRef.current) startOpen(stage);
      };
    });
  });

  // The stories that open in the same render go on with what the browser has drawn
  const stopRehearsal = useLastCallback(() => {
    if (!isOpen && !isRendered) hideWindow();
  });

  const shouldRehearse = Boolean(rehearsal && painter && sourceRef) && !isMotionDisabled;
  useLayoutEffect(() => {
    if (!shouldRehearse) return undefined;

    startRehearsal();

    return stopRehearsal;
  }, [shouldRehearse, startRehearsal, stopRehearsal]);

  // The stories opened again while closing show the page they start on now, and the window opens from the source
  useLayoutEffect(() => {
    if (shouldStartOver || !isStartingOverRef.current) return;

    isStartingOverRef.current = false;
    if (isOpen) open();
  }, [isOpen, shouldStartOver, open]);

  // Once the stories have left the page, nothing of their motion stays on it
  useLayoutEffect(() => {
    if (isOpen || isRendered) return;

    stopMotion();
    restorePage();
  }, [isOpen, isRendered, stopMotion, restorePage]);

  useLayoutEffect(() => () => {
    stopMotion();
    stopSettle();
    stopHandOver();
    restorePage();
  }, [stopMotion, stopSettle, stopHandOver, restorePage]);

  // A resized window or a turned device moves the card, the source and the middle of the screen after the opening, so
  // the open stories measure them again, and a window that a finger holds or that springs back goes to the card at once
  const updateGeometry = useLastCallback((stage: Stage, geometry: StageGeometry) => {
    if (followingRef.current) {
      stopMotion();
      clearCard(stage);
      if (dragRef.current) {
        dragRef.current = undefined;
        onDragCancel();
      }
    }

    const { source, behindOrigins } = geometry;
    stage.cardRect = geometry.cardRect;
    stage.cardRadius = geometry.cardRadius;
    stage.screen = geometry.screen;
    stage.behind.forEach((layer, i) => {
      layer.origin = behindOrigins[i];
    });
    if (stage.source && !source) {
      // A source that the new layout takes off the screen shows again, and the window closes as if it had none
      showSource(stage);
      stage.source = undefined;
    } else if (stage.source && source) {
      stage.source = { ...source, inline: stage.source.inline };
    }
    Object.assign(stage, getSourceShape(stage.cardRect, stage.source));
  });

  // The page follows the layout at once, but a window in flight keeps the path it started on
  const remeasure = useLastCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const { innerWidth, innerHeight } = window;
    const hasResized = stage.screen.width !== innerWidth || stage.screen.height !== innerHeight;
    const geometry = hasResized && !flightRef.current ? measureGeometry(stage) : undefined;
    const cardWidth = hasResized ? geometry?.cardRect.width ?? stage.card.offsetWidth : stage.cardRect.width;
    const shouldScalePage = !isMotionDisabled && cardWidth === innerWidth;
    if (!geometry && shouldScalePage === Boolean(stage.behind.length)) return;

    const newBehind = shouldScalePage && !stage.behind.length ? measureBehind(rootRef.current!) : undefined;
    requestMutation(() => {
      if (stageRef.current !== stage) return;
      if (geometry && !flightRef.current) updateGeometry(stage, geometry);

      if (newBehind) {
        stage.behind = newBehind;
      } else if (!shouldScalePage && stage.behind.length) {
        restoreBehind(stage.behind);
        stage.behind = [];
      }
      if (!flightRef.current) scaleBehind(stage.behind, 1);
    });
  });

  useEffect(() => {
    if (!isRendered) return undefined;

    // Catch up with a resize before the listener was in place, and with one during the opening once the window lands
    remeasure();
    if (isMotionDisabled) return undefined;

    const handleResize = throttleWith(requestMeasure, remeasure);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [isRendered, isMotionDisabled, isShown, remeasure]);

  const handleDrag = useLastCallback((
    e: Event,
    captureEvent: Event,
    { dragOffsetX, dragOffsetY }: { dragOffsetX: number; dragOffsetY: number },
  ) => {
    const stage = stageRef.current;
    if (!stage || !isOpen || !isShown || isMotionDisabled) return;

    const previous = dragRef.current;
    if (!previous) {
      // The window follows the finger once it clearly goes down
      if (dragOffsetY < DRAG_START_DISTANCE || Math.abs(dragOffsetX) > dragOffsetY) return;

      onDragStart();
      // The story stands at rest until the window follows the finger
      morphLayoutRef.current = canMorph(stage) ? measureStoryMorph(stage.card, stage.source!.element) : undefined;
      followingRef.current ??= rectToCorners(stage.cardRect).map((position) => ({
        position, velocity: ZERO, response: FOLLOW_SPRING.response,
      }));
      // The source stays hidden, as the window may go back into it
      requestMutation(() => hideSource(stage));
    }

    // The window shrinks around the point the finger took, and goes with the finger as far as the screen lets it
    const { cardRect, screen } = stage;
    const grab = previous?.grab ?? getEventPoint(captureEvent);
    const offset = { x: dragOffsetX, y: Math.max(0, dragOffsetY) };
    const scale = 1 - (1 - DRAG_SMALLEST_SCALE) * Math.min(1, offset.y / (cardRect.height * DRAG_SCALE_DISTANCE_SHARE));
    const shrunk = scaleRectAbout(cardRect, grab, scale);
    // Across, the window's middle follows the finger as far from where it rests as leaves it 16 px from the sides
    const room = (cardRect.width - shrunk.width) / 2;
    const reachable = Math.max(0, room - Math.min(DRAG_EDGE, room / 2));
    const restCenter = cardRect.left + cardRect.width / 2;
    const across = shrunk.left + shrunk.width / 2 + offset.x - restCenter;
    const held = easeIntoLimit(Math.abs(across), reachable, Math.min(DRAG_SIDE_RUBBER, reachable / 2));
    const rect = {
      ...shrunk,
      left: restCenter + Math.sign(across) * held - shrunk.width / 2,
      top: shrunk.top + rubberBand(
        offset.y, screen.top - shrunk.top, screen.top + screen.height - DRAG_EDGE - shrunk.top - shrunk.height,
      ),
    };
    const time = e.timeStamp;
    const elapsed = previous ? (time - previous.time) / 1000 : 0;
    const velocity = previous && elapsed > 0
      ? {
        x: lerp(previous.velocity.x, (offset.x - previous.offset.x) / elapsed, 0.5),
        y: lerp(previous.velocity.y, (offset.y - previous.offset.y) / elapsed, 0.5),
      }
      : ZERO;
    dragRef.current = {
      rect, grab, offset, velocity, time, isMouse: !captureEvent.type.startsWith('touch'),
    };

    // The corners nearest the finger lead
    const finger = getEventPoint(e);
    const lead = normalize(subtract(finger, getCenter(rectToCorners(rect))));
    runFollowing(stage, rect, FOLLOW_SPRING, lead);
  });

  // A drag that went far or fast enough closes the stories from where it left the window, and a shorter one springs back
  const handleRelease = useLastCallback(() => {
    const drag = dragRef.current;
    const stage = stageRef.current;
    if (!drag || !stage) return;

    // A mouse that lets go of the window does not also tap the page under it
    if (drag.isMouse) suppressNextClick();

    if (drag.offset.y >= DRAG_CLOSE_DISTANCE || drag.velocity.y >= DRAG_CLOSE_VELOCITY) {
      onDragClose();
      return;
    }

    dragRef.current = undefined;
    onDragCancel();
    runFollowing(stage, stage.cardRect, SPRING_BACK, { x: 0, y: -1 }, () => {
      clearCard(stage);
    });
  });

  return {
    shouldRender: isOpen || isRendered || shouldRehearse,
    /** The window has come to its place */
    isShown,
    isReady,
    // The story plays from the first frame of the window's flight, as an app shows its live content while it opens,
    // unless the source's parts turn into it, which it goes on from once they have landed
    canPlay: isReady && (!sourceMorph || isShown || hasMorphLanded),
    rootRef,
    cardRef,
    backdropRef,
    handleDrag,
    handleRelease,
  };
}

/**
 * The window's corner radius on the screen, which grows rounder in flight. A wide source's window keeps the source's
 * corners for most of the way, so the source is not seen changing its shape. A pill's window keeps the flight's radius
 * from the pill's end of the way and is a capsule wherever it is less than twice that tall, so its corners never dip.
 */
function getWindowRadius({
  cardRect, cardRadius, source, isNarrow, isWide,
}: Stage, corners: Point[], { progress, shownShare, isFromDrag }: WindowLook) {
  if (!isNarrow) {
    // A flying window swells its corners on the way. A held one only shrinks a little, so swelling there would round
    // its corners most as the finger sets off, and swelling once it is let go would round them in one frame.
    const swell = isFromDrag ? 0 : FLIGHT_ROUNDING * 4 * progress * (1 - progress);
    const sourceRadius = source?.radius ?? cardRadius;
    const radius = lerp(sourceRadius, cardRadius, progress) + swell;

    return isWide ? Math.min(radius, Math.max(sourceRadius, cardRadius)) : radius;
  }

  const { width, height } = getBounds(getWindowCorners(cardRect, corners, shownShare));
  const rounding = progress < 0.5 ? 1 : 4 * progress * (1 - progress);
  const flightRadius = cardRadius + (FLIGHT_ROUNDING - cardRadius) * rounding;

  return Math.min(width / 2, height / 2, flightRadius);
}

function getWayShare({ wayProgress, progress }: WindowLook) {
  return wayProgress ?? progress;
}

function copyFlight(flight: Flight): Flight {
  return {
    ...flight,
    corners: flight.corners.map((corner) => ({ ...corner })),
    center: flight.center && { ...flight.center },
    shrink: flight.shrink && { ...flight.shrink },
  };
}

/** How much larger than the source's width the story at `corners` is, from 0 at that width to 1 on the full screen */
function getShrinkProgress({ cardRect, sourceRect }: Stage, corners: Point[]) {
  const scale = (distance(corners[0], corners[1]) + distance(corners[3], corners[2])) / 2 / cardRect.width;
  const sourceScale = sourceRect.width / cardRect.width;

  return clamp((scale - sourceScale) / (1 - sourceScale), 0, 1);
}

/** How much of the offset a corner started its leg with is left `progress` along the way, which it leaves steadily */
function getOffsetWeight(leg: Leg, startProgress: number, progress: number) {
  if (leg === 'open') {
    return startProgress < 1 ? clamp((1 - progress) / (1 - startProgress), 0, 1) : 0;
  }

  return startProgress > 0 ? clamp(progress / startProgress, 0, 1) : 0;
}

function smoothStep(value: number) {
  const x = clamp(value, 0, 1);
  return x * x * (3 - 2 * x);
}

/**
 * A pill's window's height `progress` along its way from `pill` to `open`: over the share of the way at the pill's end
 * it keeps the pill's proportions, up to a tenth taller further out, so it starts softly; then it runs on to the open
 * window's height on a curve that sets off at that pace and meets the way's own pace at the end
 */
function getPillHeight(pill: Rect, open: Rect, progress: number) {
  const shape = pill.height / pill.width;
  const widthGrowth = open.width - pill.width;
  if (progress <= SHAPE_SHARE) {
    const width = pill.width + widthGrowth * Math.max(0, progress);

    return width * shape * (1 + PILL_HEIGHT_EXTRA * smoothStep(progress / SHAPE_SHARE));
  }
  if (progress >= 1) return open.height;

  // The cubic Hermite curve from the end of the soft start, at its pace, to the open window
  const joint = (pill.width + widthGrowth * SHAPE_SHARE) * shape * (1 + PILL_HEIGHT_EXTRA);
  const pace = widthGrowth * shape * (1 + PILL_HEIGHT_EXTRA);
  const length = 1 - SHAPE_SHARE;
  const s = (progress - SHAPE_SHARE) / length;

  return (2 * s ** 3 - 3 * s ** 2 + 1) * joint + (s ** 3 - 2 * s ** 2 + s) * length * pace
    + (-2 * s ** 3 + 3 * s ** 2) * open.height + (s ** 3 - s ** 2) * length * (open.height - pill.height);
}

/** A damped spring from `value` at `velocity` toward `target` after `time` seconds, solved exactly */
function stepSpring(
  { dampingRatio, response }: Spring, value: number, velocity: number, target: number, time: number,
): [value: number, velocity: number] {
  const frequency = (2 * Math.PI) / response;
  const decay = dampingRatio * frequency;
  const dampedFrequency = frequency * Math.sqrt(1 - dampingRatio ** 2);
  const a = value - target;
  const b = (velocity + decay * a) / dampedFrequency;
  const fade = Math.exp(-decay * time);
  const cos = Math.cos(dampedFrequency * time);
  const sin = Math.sin(dampedFrequency * time);

  return [
    target + fade * (a * cos + b * sin),
    fade * ((b * dampedFrequency - decay * a) * cos - (a * dampedFrequency + decay * b) * sin),
  ];
}

/** The homography that maps a `width` × `height` box onto the quad of `corners` (top left, top right, bottom right and
 * bottom left), through the unit square */
function buildHomography(width: number, height: number, corners: Point[]) {
  const [p0, p1, p2, p3] = corners;
  const dx1 = p1.x - p2.x;
  const dx2 = p3.x - p2.x;
  const dx3 = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y;
  const dy2 = p3.y - p2.y;
  const dy3 = p0.y - p1.y + p2.y - p3.y;
  const determinant = dx1 * dy2 - dx2 * dy1;
  const g = determinant ? (dx3 * dy2 - dx2 * dy3) / determinant : 0;
  const h = determinant ? (dx1 * dy3 - dx3 * dy1) / determinant : 0;

  return {
    a: (p1.x - p0.x + g * p1.x) / width,
    b: (p3.x - p0.x + h * p3.x) / height,
    c: p0.x,
    d: (p1.y - p0.y + g * p1.y) / width,
    e: (p3.y - p0.y + h * p3.y) / height,
    f: p0.y,
    g: g / width,
    h: h / height,
  };
}

/** The CSS transform of the homography for a box turned about its top left, given column by column */
function buildTransform({
  a, b, c, d, e, f, g, h,
}: ReturnType<typeof buildHomography>) {
  return `matrix3d(${[a, d, 0, g, b, e, 0, h, 0, 0, 1, 0, c, f, 0, 1].join(', ')})`;
}

function mapPoint({
  a, b, c, d, e, f, g, h,
}: ReturnType<typeof buildHomography>, x: number, y: number): Point {
  const w = g * x + h * y + 1;

  return { x: (a * x + b * y + c) / w, y: (d * x + e * y + f) / w };
}

/** The homography that undoes `homography`, through its adjugate */
function invertHomography({
  a, b, c, d, e, f, g, h,
}: ReturnType<typeof buildHomography>): ReturnType<typeof buildHomography> {
  const scale = a * e - b * d || 1;

  return {
    a: (e - f * h) / scale,
    b: (c * h - b) / scale,
    c: (b * f - c * e) / scale,
    d: (f * g - d) / scale,
    e: (a - c * g) / scale,
    f: (c * d - a * f) / scale,
    g: (d * h - e * g) / scale,
    h: (b * g - a * h) / scale,
  };
}

/** How the window carries the story's frame, which stands at `cardRect` at rest, on the screen */
function buildWindowMapping(cardRect: Rect, homography: ReturnType<typeof buildHomography>): StoryWindowMapping {
  const inverse = invertHomography(homography);

  return {
    toScreen: ({ x, y }) => {
      const point = mapPoint(homography, x, y);
      return { x: point.x + cardRect.left, y: point.y + cardRect.top };
    },
    toFrame: ({ x, y }) => mapPoint(inverse, x - cardRect.left, y - cardRect.top),
  };
}

/** How much of the story's bottom the window leaves out, as the story fills the window from its top */
function getWindowInset(cardRect: Rect, shownShare: number) {
  return cardRect.height * (1 - Math.min(1, shownShare));
}

/** Where the window's corners stand on the screen, the story's corners standing at `corners` */
function getWindowCorners(cardRect: Rect, corners: Point[], shownShare: number) {
  const homography = buildHomography(
    cardRect.width, cardRect.height, corners.map(({ x, y }) => ({ x: x - cardRect.left, y: y - cardRect.top })),
  );
  const bottom = cardRect.height - getWindowInset(cardRect, shownShare);

  return [[0, 0], [cardRect.width, 0], [cardRect.width, bottom], [0, bottom]]
    .map(([x, y]) => {
      const point = mapPoint(homography, x, y);
      return { x: point.x + cardRect.left, y: point.y + cardRect.top };
    });
}

function rectToCorners(rect: Rect): Point[] {
  return [0, 1, 2, 3].map((index) => getRectCorner(rect, index));
}

function getRectCorner({
  left, top, width, height,
}: Rect, index: number): Point {
  return {
    x: index === 1 || index === 2 ? left + width : left,
    y: index >= 2 ? top + height : top,
  };
}

function scaleRectAbout(rect: Rect, center: Point, scale: number): Rect {
  return {
    left: center.x + (rect.left - center.x) * scale,
    top: center.y + (rect.top - center.y) * scale,
    width: rect.width * scale,
    height: rect.height * scale,
  };
}

function scaleRect(rect: Rect, scale: number, shift: Point = ZERO): Rect {
  const width = rect.width * scale;
  const height = rect.height * scale;

  return {
    left: rect.left + (rect.width - width) / 2 + shift.x,
    top: rect.top + (rect.height - height) / 2 + shift.y,
    width,
    height,
  };
}

function getEventPoint(e: Event): Point {
  const touch = 'touches' in e ? ((e as TouchEvent).touches[0] ?? (e as TouchEvent).changedTouches[0]) : undefined;
  const { clientX, clientY } = touch ?? (e as MouseEvent);

  return { x: clientX, y: clientY };
}

/** `offset` as far as it goes between `min` and `max` around 0, easing into them so it never reaches past them */
function rubberBand(offset: number, min: number, max: number) {
  return offset >= 0 ? easeIntoLimit(offset, Math.max(0, max)) : -easeIntoLimit(-offset, Math.max(0, -min));
}

function easeIntoLimit(value: number, limit: number, softness = Math.min(RUBBER_BAND, limit)) {
  const start = limit - softness;
  if (value <= start) return value;

  return softness ? limit - softness * Math.exp(-(value - start) / softness) : limit;
}

/** Swallows the click that the browser sends as a mouse lets go after a drag */
function suppressNextClick() {
  const stop = (e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener('click', stop, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 0);
}

function getBounds(corners: Point[]): Rect {
  const xs = corners.map(({ x }) => x);
  const ys = corners.map(({ y }) => y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);

  return {
    left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top,
  };
}

function getBoundsCenter(corners: Point[]): Point {
  const {
    left, top, width, height,
  } = getBounds(corners);

  return { x: left + width / 2, y: top + height / 2 };
}

function translatePoints(points: Point[], shift: Point): Point[] {
  return points.map(({ x, y }) => ({ x: x + shift.x, y: y + shift.y }));
}

/** How far `bounds` move to stay within `rect`, as far as they fit in it */
function getShiftIntoRect(bounds: Rect, rect: Rect): Point {
  const shiftAxis = (start: number, size: number, rectStart: number, rectSize: number) => {
    if (size > rectSize) return 0;
    if (start < rectStart) return rectStart - start;
    return Math.min(0, rectStart + rectSize - (start + size));
  };

  return {
    x: shiftAxis(bounds.left, bounds.width, rect.left, rect.width),
    y: shiftAxis(bounds.top, bounds.height, rect.top, rect.height),
  };
}

function getRectCenter({
  left, top, width, height,
}: Rect): Point {
  return { x: left + width / 2, y: top + height / 2 };
}

function scaleAbout(points: Point[], center: Point, scale: number): Point[] {
  return points.map(({ x, y }) => ({ x: center.x + (x - center.x) * scale, y: center.y + (y - center.y) * scale }));
}

function getCenter(corners: Point[]): Point {
  return {
    x: corners.reduce((sum, { x }) => sum + x, 0) / corners.length,
    y: corners.reduce((sum, { y }) => sum + y, 0) / corners.length,
  };
}

function subtract(a: Point, b: Point): Point {
  return { x: a.x - b.x, y: a.y - b.y };
}

function dot(a: Point, b: Point) {
  return a.x * b.x + a.y * b.y;
}

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function limitLength(vector: Point, limit: number): Point {
  const length = Math.hypot(vector.x, vector.y);

  return length > limit ? { x: (vector.x / length) * limit, y: (vector.y / length) * limit } : vector;
}

function normalize(vector: Point): Point {
  const length = Math.hypot(vector.x, vector.y);

  return length ? { x: vector.x / length, y: vector.y / length } : ZERO;
}

function scaleBehind(behind: BehindLayer[], progress: number) {
  if (!behind.length) return;

  const scale = String(1 - (1 - BEHIND_SCALE) * progress);
  behind.forEach(({ element, origin }) => {
    element.style.transformOrigin = origin;
    element.style.scale = scale;
    // Without a layer of its own, the browser paints the whole page anew for every scale
    element.style.willChange = 'transform';
  });
}

function restoreBehind(behind: BehindLayer[]) {
  behind.forEach(({ element, inlineOrigin, inlineScale }) => {
    element.style.transformOrigin = inlineOrigin;
    element.style.scale = inlineScale;
    element.style.willChange = '';
  });
}

function measureStage(
  card: HTMLElement, root: HTMLElement, sourceElement: HTMLElement | undefined, isStatic: boolean,
): Stage {
  const cardRect = getLayoutRect(card);
  const source = isStatic ? undefined : measureSource(sourceElement);
  const screen = measureScreen();
  // Scaling a long feed under a desktop card makes Chromium redraw its tiles at every step and can leave blank frames
  const shouldScalePage = !isStatic && cardRect.width === screen.width;

  return {
    card,
    cardRect,
    cardRadius: parseFloat(getComputedStyle(card).borderTopLeftRadius) || 0,
    ...getSourceShape(cardRect, source),
    source,
    behind: shouldScalePage ? measureBehind(root) : [],
    screen,
  };
}

/**
 * The open stage in the layout as it stands now; the source keeps hiding, so its inline styles are left out. The source
 * is measured as it stands in the page once the layer it is in comes back from receding.
 */
function measureGeometry(stage: Stage): StageGeometry {
  const { card, source, behind } = stage;
  const behindRects = behind.map(({ element }) => getLayoutRect(element));
  const sourceLayerIndex = source ? behind.findIndex(({ element }) => element.contains(source.element)) : -1;
  const getPageRect = sourceLayerIndex === -1
    ? undefined
    : (rect: Rect) => getUnrecededRect(rect, behind[sourceLayerIndex].element, behindRects[sourceLayerIndex]);

  return {
    cardRect: getLayoutRect(card),
    cardRadius: parseFloat(getComputedStyle(card).borderTopLeftRadius) || 0,
    screen: measureScreen(),
    source: source && measureSource(source.element, getPageRect),
    behindOrigins: behindRects.map(getBehindOrigin),
  };
}

/** Whether the window and its source, if any, are in both stages in the same places */
function getIsInPlace(stage: Stage, nextStage: Stage) {
  const { cardRect, source } = nextStage;

  return getIsSameRect(cardRect, stage.cardRect)
    && source?.element === stage.source?.element
    && (!source || getIsSameRect(source.rect, stage.source!.rect));
}

function getIsSameRect(a: Rect, b: Rect) {
  return (['left', 'top', 'width', 'height'] as const).every((side) => Math.abs(a[side] - b[side]) < 1);
}

/** A rect on the screen inside a receding layer, where it stands with the layer at its own size */
function getUnrecededRect(rect: Rect, layer: HTMLElement, layerRect: Rect): Rect {
  const scale = parseFloat(layer.style.scale) || 1;
  const [originX, originY] = layer.style.transformOrigin.split(' ').map(parseFloat);
  if (scale === 1 || Number.isNaN(originX) || Number.isNaN(originY)) return rect;

  const centerX = layerRect.left + originX;
  const centerY = layerRect.top + originY;

  return {
    left: centerX + (rect.left - centerX) / scale,
    top: centerY + (rect.top - centerY) / scale,
    width: rect.width / scale,
    height: rect.height / scale,
  };
}

function measureScreen(): Rect {
  return {
    left: 0, top: 0, width: window.innerWidth, height: window.innerHeight,
  };
}

/** The story at the source's end of the way, and whether the source is a pill or, wider than half the window, wide */
function getSourceShape(cardRect: Rect, source?: Source) {
  const sourceRect = source
    ? {
      ...source.rect,
      height: (source.rect.width * cardRect.height) / cardRect.width,
    }
    : scaleRect(cardRect, LOST_SOURCE_SCALE);
  const isNarrow = Boolean(
    source
    && source.rect.width > NARROW_SOURCE_RATIO * source.rect.height
    && source.radius * 2 >= source.rect.height - 1,
  );

  return {
    sourceRect,
    isNarrow,
    isWide: Boolean(source && !isNarrow && source.rect.width > cardRect.width / 2),
  };
}

/** The middle of the screen, from an element's own top left corner */
function getBehindOrigin({ left, top }: Pick<Rect, 'left' | 'top'>) {
  return `${window.innerWidth / 2 - left}px ${window.innerHeight / 2 - top}px`;
}

/** The page's own layers beside the stories' portal container, each turned about the middle of the screen */
function measureBehind(root: HTMLElement): BehindLayer[] {
  const container = root.parentElement?.parentElement;
  const page = container?.parentElement;
  if (!container || !page) return [];

  return Array.from(page.children)
    .filter((element): element is HTMLElement => element !== container && element instanceof HTMLElement)
    .map((element) => {
      return {
        element,
        origin: getBehindOrigin(element.getBoundingClientRect()),
        inlineOrigin: element.style.transformOrigin,
        inlineScale: element.style.scale,
      };
    });
}

/**
 * The source as it stands on the page, `getPageRect` taking away a transform of the page that the stories leave on it.
 * The window lands only on a source that is on the screen whole, so a source partly off it fades with no source instead.
 */
function measureSource(element?: HTMLElement, getPageRect = (rect: Rect) => rect): Source | undefined {
  if (!element?.isConnected) return undefined;

  const {
    left, top, width, height,
  } = getPageRect(element.getBoundingClientRect());
  const isOnScreen = width > 0 && height > 0 && left > -1 && top > -1
    && left + width < window.innerWidth + 1 && top + height < window.innerHeight + 1;
  if (!isOnScreen) return undefined;

  const backdropColor = findBackdropColor(element);

  return {
    element,
    rect: {
      left, top, width, height,
    },
    radius: getClipCornerRadii(getComputedStyle(element))[0],
    backdropColor,
    shownColors: getShownColors(element),
    inline: { filter: element.style.filter, translate: element.style.translate, scale: element.style.scale },
  };
}

function findBackdropColor(element: HTMLElement) {
  for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
    const color = getComputedStyle(ancestor).backgroundColor;
    // A color with transparency is given as `rgba()`
    if (color.startsWith('rgb(')) return color;
  }

  return 'transparent';
}

/** The element's rect in the layout, leaving out its own transform */
function getLayoutRect(element: HTMLElement): Rect {
  const parentRect = (element.offsetParent ?? document.body).getBoundingClientRect();

  return {
    left: parentRect.left + element.offsetLeft,
    top: parentRect.top + element.offsetTop,
    width: element.offsetWidth,
    height: element.offsetHeight,
  };
}

/** A copy of the source, or of its other `look`, on what lies under it, at its size, on top of the story in its frame */
function appendSnapshot(card: HTMLElement, {
  element, rect, radius, backdropColor, inline,
}: Source, isNarrow: boolean, look = element) {
  const snapshot = document.createElement('div');
  snapshot.setAttribute('aria-hidden', 'true');
  snapshot.setAttribute(STORY_SNAPSHOT_ATTRIBUTE, '');
  snapshot.inert = true;
  Object.assign(snapshot.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    transformOrigin: '0 0',
    overflow: 'hidden',
    borderRadius: `${radius}px`,
    // A pill's picture is only its content, over the window that has the pill's color
    backgroundColor: isNarrow ? 'transparent' : backdropColor,
    pointerEvents: 'none',
  });

  // The copy shows the source as it is on its own, whatever the stories have done to it
  const copy = look.cloneNode(true) as HTMLElement;
  Object.assign(copy.style, {
    width: '100%',
    height: '100%',
    margin: '0',
    boxSizing: 'border-box',
    // An entrance of the source would play again
    animation: 'none',
    filter: inline.filter,
    translate: inline.translate,
    scale: inline.scale,
    ...(isNarrow && { backgroundColor: 'transparent' }),
  });
  snapshot.appendChild(copy);
  card.appendChild(snapshot);

  return snapshot;
}

/** How long the closing fades take, and when the crossfade starts, for a flight that lands in `landing` seconds */
function getCloseFades(landing: number) {
  const contentTime = clamp(CONTENT_FADE_SHARE * landing, CONTENT_FADE_TIMES[0], CONTENT_FADE_TIMES[1]);
  const crossfadeStart = contentTime / 2;
  let crossfadeTime = clamp(CROSSFADE_SHARE * landing, CROSSFADE_TIMES[0], CROSSFADE_TIMES[1]);
  if (crossfadeStart + crossfadeTime > FADES_END_SHARE * landing) {
    crossfadeTime = Math.max(CROSSFADE_TIMES[0], FADES_END_SHARE * landing - crossfadeStart);
  }

  return { contentTime, crossfadeStart, crossfadeTime };
}

/** How much of the latest `time` seconds, up to `elapsed`, a fade that starts at `start` has run */
function getFadingTime(elapsed: number, start: number, time: number) {
  return clamp(elapsed - start, 0, time);
}

/**
 * A pill's picture over the story: the pill's color filling the whole window, with the pill's `content` in its middle,
 * which fade together
 */
function wrapInColorFill(
  card: HTMLElement, content: HTMLElement, source: Source, fill: HTMLElement = createColorFill(source),
) {
  if (fill.parentElement !== card) card.appendChild(fill);
  if (content.parentElement !== fill) fill.appendChild(content);

  return fill;
}

function createColorFill(source: Source) {
  const fill = document.createElement('div');
  fill.setAttribute('aria-hidden', 'true');
  Object.assign(fill.style, {
    position: 'absolute',
    inset: '0',
    pointerEvents: 'none',
    ...getShownBackground(source),
  });

  return fill;
}

/**
 * The background that shows the color a see-through source shows: its see-through colors over its backdrop as the page
 * lays them, so the browser blends them into exactly that color
 */
function getShownBackground({ backdropColor, shownColors }: Source) {
  return {
    backgroundColor: backdropColor,
    backgroundImage: shownColors.map((color) => `linear-gradient(${color}, ${color})`).join(', '),
  };
}

/** The see-through colors of `element` and of its ancestors up to the first opaque one, the element's own first */
function getShownColors(element: HTMLElement) {
  const colors: string[] = [];
  for (let current: HTMLElement | null = element; current; current = current.parentElement) {
    const color = getComputedStyle(current).backgroundColor;
    // A color with transparency is given as `rgba()`
    if (current !== element && color.startsWith('rgb(')) break;
    if (parseCssColor(color)?.alpha) colors.push(color);
  }

  return colors;
}
