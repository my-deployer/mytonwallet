import type { ElementRef, TeactNode } from '../../../../lib/teact/teact';
import React from '../../../../lib/teact/teact';

import type { StoryPartName } from '../../../common/stories/storyMorph';
import type { ChartPoint } from '../helpers/storyChart';
import type { MotionStop, MotionStyle, StoryMotion } from '../helpers/storyMotion';

import buildClassName from '../../../../util/buildClassName';
import buildStyle from '../../../../util/buildStyle';
import buildSquirclePath from '../helpers/squirclePath';
import { SCREEN_WIDTH } from '../helpers/storyBackground';
import { buildSmoothPath, translate } from '../helpers/storyChart';
import {
  EASE_OUT, SHARED_EASE_IN_OUT, SHARED_EASE_OUT, SPRING, STEP_EASING,
} from '../helpers/storyMotion';

import styles from './Scene.module.scss';

import bitcoinLogoUrl from '../../../../assets/blockchain/chain_bitcoin.svg';

export interface SceneProps {
  motion: StoryMotion;
  isRtl?: boolean;
  /** The page took over from the previous one as it ran out, which it starts from */
  handoff?: SceneHandoff;
  /** The page's surfaces come in with the parts of the source the stories open from, rather than on their own */
  noEntrance?: boolean;
  /** The page is the previous one, standing at its last frame while the next page takes over from it */
  isFrozen?: boolean;
  /** The leverage the user set on a frozen page, in place of the one its script ends at */
  frozenLeverage?: number;
  /** The motion of the page that takes over, for the parts of a frozen page that leave in their own way */
  exitMotion?: StoryMotion;
  /** What the user can do on the shown page */
  controls?: StoryControls;
  /** Where the page's timeline stands, in seconds, for a part that follows it in a frame loop */
  getTime?: () => number;
}

/** A market of the finale's tiles, which the user can open */
export interface StoryMarket {
  assetId: string;
  /** The market's change over 24 hours, in percent */
  change: number;
}

export interface StoryControls {
  leverage: number;
  /** The user has set a control of the page, which the story no longer moves until the user leaves the page */
  isTaken: boolean;
  isOpen: boolean;
  onLeverageChange: (leverage: number) => void;
  onTake: NoneToVoidFunction;
  /** The page pauses while the user holds a control */
  onHold: NoneToVoidFunction;
  onRelease: NoneToVoidFunction;
  onMarketSelect: (assetId: string) => void;
}

export interface SceneHandoff {
  /** The previous page's card, in its own group */
  fromCard?: GlassShape;
  /** Where the previous page's stage stands on this page's stage, known once both are laid out */
  getStageShift: () => StageShift;
}

export interface StageShift {
  x: number;
  y: number;
  scale: number;
}

/** Offset, blur, spread and color of one layer of a surface's shadow, as in `box-shadow` */
type ShadowLayer = [dx: number, dy: number, blur: number, spread: number, color: string];

export interface GlassLook {
  background: string;
  backdrop: string;
  shadow: ShadowLayer[];
  hasRim: boolean;
}

export interface GlassShape {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  look: GlassLook;
}

interface GlassMorph {
  motion: StoryMotion;
  /** The surface it turns from, in this surface's group */
  getFrom: () => GlassShape;
}

interface GlassPaths {
  body: string;
  highlight: string;
  rim: string;
  rimOpacity: number;
  cutout: string;
  background: string;
  backdrop: string;
  shadows: { clip: string; filter: string; color: string }[];
}

interface TickerState {
  text: TeactNode;
  color?: string;
}

// The group sits 40 px from both edges of the 402 px stage
export const GROUP_WIDTH = 322;
export const SURFACE_GAP = 12;
export const CARD_RADIUS = 24;
export const CHART_CARD_HEIGHT = 360;
// The card's padding, the 48 px header row and the gap under it
export const PLOT_TOP = 76;
// The intro's plot, as tall as on Long and Short, so Long starts from the intro's last frame
export const INTRO_PLOT_HEIGHT = CHART_CARD_HEIGHT - PLOT_TOP - 28;
const CARD_SHADOW: ShadowLayer[] = [
  [0, 1, 3, 0, 'rgba(0, 0, 0, 0.08)'],
  [0, 14, 32, -12, 'rgba(0, 0, 0, 0.32)'],
];
// The glass of the cards over the page's background
export const CARD_BACKGROUND = 'rgba(255, 255, 255, 0.86)';
const PLAIN_LOOK: GlassLook = {
  background: CARD_BACKGROUND, backdrop: 'blur(20px) saturate(1.4)', shadow: [], hasRim: true,
};
export const CARD_LOOK: GlassLook = { ...PLAIN_LOOK, shadow: CARD_SHADOW };
// A page takes over from the previous one in this time: the previous page's parts leave over its first part, a whole
// card over a little more, and this page's own content comes in over the rest
export const HANDOFF_DURATION = 0.35;
export const HANDOFF_EXIT_DURATION = 0.15;
export const HANDOFF_CARD_EXIT_DURATION = 0.2;
const HANDOFF_CONTENT_IN_AT = HANDOFF_EXIT_DURATION;
/** The chart card, as the next page's card takes it over */
export const CHART_CARD_SHAPE: GlassShape = {
  x: 0, y: 0, width: GROUP_WIDTH, height: CHART_CARD_HEIGHT, radius: CARD_RADIUS, look: CARD_LOOK,
};

// The stories look the same in both themes, in the colors of the light one
export const COLOR_BLACK = '#2C333E';
export const COLOR_GRAY_2 = '#8B8F96';
export const COLOR_GRAY_3 = '#A5A8AD';
export const COLOR_ACCENT = '#2C92F0';
export const COLOR_GREEN = '#2CD36F';
export const COLOR_RED = '#F35B5B';
export const COLOR_GREEN_TEXT = '#10B853';

// The shadow blobs are cut away inside the shape, so a translucent body never shows them
const SHADOW_CUTOUT_MARGIN = 400;
// Room around the shape for a shadow blob, which reaches a few pixels past it before the blur
const SHADOW_MARGIN = 24;
const MORPH_MARGIN = 160;
const GROUP_LEFT = (SCREEN_WIDTH - GROUP_WIDTH) / 2;
const AREA_OPACITY = 0.2;
const LINE_WIDTH = 3;
// The line is clipped a little above and below the plot, so its round caps and the tip stay whole
const REVEAL_OVERFLOW = 20;

const ENTRANCE_STOPS: MotionStop[] = [
  [0, { opacity: 0, transform: 'translateY(24px) scale(0.97)' }, SPRING],
  [0.3, { opacity: 1, transform: 'translateY(0) scale(1)' }],
];
const HALO_PEAK_OPACITY = 0.4;
const HALO_DURATION = 1.2;
const TIP_SHOW_DURATION = 0.15;
const TIP_HIDE_DURATION = 0.1;

const DIRECTION_ICON_PATHS = {
  long: 'M2 13l4.5-4.5 3 3L16 5m0 0h-4.5M16 5v4.5',
  short: 'M2 5l4.5 4.5 3-3L16 13m0 0h-4.5m4.5 0V8.5',
};

/** The surfaces of a page, centered on the stage, coming in together unless the page takes over from the previous one */
export function StoryGroup({
  motion, height, noEntrance, children,
}: {
  motion: StoryMotion;
  height: number;
  noEntrance?: boolean;
  children: TeactNode;
}) {
  return (
    <div ref={noEntrance ? undefined : motion(ENTRANCE_STOPS)} className={styles.group} style={`height: ${height}px`}>
      {children}
    </div>
  );
}

/** Light glass with superellipse corners: the body clipped to the shape, its rim and highlight drawn inside it */
export function GlassSurface({
  x, y, width, height, radius = CARD_RADIUS, look = PLAIN_LOOK, isBare, morph, part, isUnlikeSource,
  elementRef, contentRef, children,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  radius?: number;
  look?: GlassLook;
  /** Only the shape's clip, for a card whose glass another page's card has taken over */
  isBare?: boolean;
  /** Turns the surface from another one into itself over the hand-off between pages */
  morph?: GlassMorph;
  /** The part of the source the stories open from that turns into the surface */
  part?: StoryPartName;
  /** The surface looks unlike that part, which turns into it rather than covering it at once */
  isUnlikeSource?: boolean;
  elementRef?: (element?: Element) => void;
  contentRef?: (element?: Element) => void;
  children?: TeactNode;
}) {
  const shape: GlassShape = {
    x, y, width, height, radius, look,
  };
  // A morphing surface draws in a frame that holds both shapes, the width of the stage and well above and below
  const frame = morph
    ? {
      x: -GROUP_LEFT, y: y - MORPH_MARGIN, width: SCREEN_WIDTH, height: height + 2 * MORPH_MARGIN,
    }
    : {
      x, y, width, height,
    };
  const paths = buildGlassPaths(shape, frame);
  const shadow = isBare ? [] : look.shadow;
  const hasRim = !isBare && look.hasRim;
  const frameStyle = `width: ${frame.width}px; height: ${frame.height}px`;
  const trackMorph = (buildMorphStyle: (from: GlassPaths, to: GlassPaths) => MotionStyle) => morph?.motion(() => {
    const from = buildGlassPaths(morph.getFrom(), frame);
    return [[0, buildMorphStyle(from, paths), SHARED_EASE_IN_OUT], [HANDOFF_DURATION, buildMorphStyle(paths, paths)]];
  });

  return (
    <div
      ref={elementRef}
      className={styles.surface}
      style={buildStyle(`left: ${frame.x}px`, `top: ${frame.y}px`, frameStyle)}
      data-story-part={part}
      data-story-unlike={isUnlikeSource ? '' : undefined}
      data-story-shown={part && morph ? `${x - frame.x} ${y - frame.y} ${width} ${height}` : undefined}
    >
      {Boolean(shadow.length) && (
        <div
          ref={trackMorph((from) => ({ clipPath: from.cutout }))}
          className={styles.overlay}
          style={buildStyle(frameStyle, `clip-path: ${paths.cutout}`)}
        >
          {shadow.map((layer, i) => (
            <div
              ref={trackMorph((from) => ({ filter: from.shadows[i].filter }))}
              className={styles.shadowBlob}
              style={buildStyle(
                `inset: ${-SHADOW_MARGIN}px`,
                `filter: ${paths.shadows[i].filter}`,
              )}
            >
              <div
                ref={trackMorph((from) => ({ clipPath: from.shadows[i].clip, backgroundColor: from.shadows[i].color }))}
                className={styles.shadowShape}
                style={`clip-path: ${paths.shadows[i].clip}; background-color: ${layer[4]}`}
              />
            </div>
          ))}
        </div>
      )}
      <div
        ref={trackMorph((from) => ({
          clipPath: from.body, backgroundColor: from.background, backdropFilter: from.backdrop,
        }))}
        className={styles.surfaceBody}
        style={buildStyle(
          frameStyle,
          `clip-path: ${paths.body}`,
          !isBare && `background-color: ${look.background}`,
          !isBare && `-webkit-backdrop-filter: ${look.backdrop}`,
          !isBare && `backdrop-filter: ${look.backdrop}`,
        )}
      >
        {(hasRim || morph) && (
          <>
            <div
              ref={trackMorph((from) => ({ clipPath: from.highlight, opacity: from.rimOpacity }))}
              className={buildClassName(styles.overlay, styles.glassHighlight)}
              style={buildStyle(frameStyle, `clip-path: ${paths.highlight}`, !hasRim && 'opacity: 0')}
            />
            <div
              ref={trackMorph((from) => ({ clipPath: from.rim, opacity: from.rimOpacity }))}
              className={buildClassName(styles.overlay, styles.glassRim)}
              style={buildStyle(frameStyle, `clip-path: ${paths.rim}`, !hasRim && 'opacity: 0')}
            />
          </>
        )}
        <div
          ref={contentRef}
          className={styles.surfaceContent}
          style={`left: ${x - frame.x}px; top: ${y - frame.y}px; width: ${width}px; height: ${height}px`}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

/** The chart card of the Futures market: token logo, `Price` and the price over the plot */
export function ChartCard({
  plotHeight, label, price, layers, overlays, isBare, isUnlikeSource, morph, contentRef,
}: {
  plotHeight: number;
  label: string;
  price: TeactNode;
  layers: TeactNode;
  overlays?: TeactNode;
  isBare?: boolean;
  /** The card looks unlike the onboarding banner's, which turns into it rather than covering it at once */
  isUnlikeSource?: boolean;
  morph?: GlassMorph;
  contentRef?: (element?: Element) => void;
}) {
  return (
    <GlassSurface
      x={0}
      y={0}
      width={GROUP_WIDTH}
      height={CHART_CARD_HEIGHT}
      look={CARD_LOOK}
      isBare={isBare}
      morph={morph}
      part="card"
      isUnlikeSource={isUnlikeSource}
      contentRef={contentRef}
    >
      <div className={styles.chartHeader}>
        <img src={bitcoinLogoUrl} alt="" className={styles.chartLogo} />
        <div className={styles.chartHeading}>
          <span className={styles.priceLabel}>{label}</span>
          <span className={styles.price}>{price}</span>
        </div>
      </div>
      <div className={styles.plot} style={`top: ${PLOT_TOP}px; width: ${GROUP_WIDTH}px; height: ${plotHeight}px`}>
        {layers}
        {overlays}
      </div>
    </GlassSurface>
  );
}

/** A plot layer, optionally drawn from left to right: revealed from `x0` to `x1` from `start` over `duration` */
export function PlotLayer({
  motion, height, reveal, opacityStops, children,
}: {
  motion: StoryMotion;
  height: number;
  reveal?: { x0: number; x1: number; start: number; duration: number; easing: string };
  opacityStops?: MotionStop[];
  children: TeactNode;
}) {
  const stops = reveal ? buildRevealStops(reveal) : opacityStops;

  return (
    <svg
      ref={stops ? motion(stops) : undefined}
      className={styles.plotLayer}
      width={GROUP_WIDTH}
      height={height}
      viewBox={`0 0 ${GROUP_WIDTH} ${height}`}
      fill="none"
    >
      {children}
    </svg>
  );
}

/** A chart line in `color`, with its fading area under it when given an id for the area's gradient */
/** The area under a line of `points` down to the plot's bottom, `plotHeight` down */
export function buildAreaPath(points: ChartPoint[], plotHeight: number) {
  const [firstX] = points[0];
  const [lastX] = points[points.length - 1];

  return `${buildSmoothPath(points)} L${lastX} ${plotHeight} L${firstX} ${plotHeight} Z`;
}

export function ChartSeries({
  points, color, plotHeight, gradientId,
}: {
  points: ChartPoint[];
  color: string;
  plotHeight: number;
  gradientId?: string;
}) {
  return (
    <>
      {gradientId && (
        <>
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stop-color={color} stop-opacity={AREA_OPACITY} />
              <stop offset="1" stop-color={color} stop-opacity="0" />
            </linearGradient>
          </defs>
          <path d={buildAreaPath(points, plotHeight)} fill={`url(#${gradientId})`} />
        </>
      )}
      <path
        d={buildSmoothPath(points)}
        stroke={color}
        stroke-width={LINE_WIDTH}
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </>
  );
}

/**
 * The tip dot at `point`, or riding along the line with `rideStops`; `showAt` and `hideAt` fade it, and each of
 * `haloTimes` sends a pulse out of it
 */
export function ChartTip({
  motion, point, color, rideStops, showAt, hideAt, haloTimes, isHiddenAtEnd,
}: {
  motion: StoryMotion;
  point: ChartPoint;
  color: string;
  rideStops?: MotionStop[];
  showAt?: number;
  hideAt?: number;
  haloTimes?: number[];
  isHiddenAtEnd?: boolean;
}) {
  const opacityStops: MotionStop[] = [];
  if (showAt !== undefined) {
    opacityStops.push(
      [0, { opacity: 0 }],
      [showAt, { opacity: 0 }, EASE_OUT],
      [showAt + TIP_SHOW_DURATION, { opacity: 1 }],
    );
  }
  if (hideAt !== undefined) {
    if (!opacityStops.length) opacityStops.push([0, { opacity: 1 }]);
    opacityStops.push([hideAt, { opacity: 1 }, EASE_OUT], [hideAt + TIP_HIDE_DURATION, { opacity: 0 }]);
  }

  return (
    <g ref={rideStops ? motion(rideStops) : undefined} style={`transform: ${translate(...point)}`}>
      <g
        ref={opacityStops.length ? motion(opacityStops) : undefined}
        style={isHiddenAtEnd ? 'opacity: 0' : undefined}
      >
        {haloTimes && (
          <circle
            ref={motion(buildHaloStops(haloTimes))}
            r="8.125"
            stroke={color}
            stroke-width="2.5"
            style="opacity: 0"
          />
        )}
        <g className={styles.tipShadow}>
          <circle r="9" fill="#FFFFFF" />
          <circle r="6" fill={color} />
        </g>
      </g>
    </g>
  );
}

/** The entry marker: a disc in the line's color with a white ring */
export function EntryDisc({
  point: [x, y], color, elementRef,
}: {
  point: ChartPoint;
  color: string;
  elementRef?: (element?: Element) => void;
}) {
  return (
    <span className={styles.entryDisc} style={`left: ${x - 7.5}px; top: ${y - 7.5}px`}>
      <svg ref={elementRef} className={styles.entryDiscArt} width="15" height="15" viewBox="0 0 15 15">
        <circle cx="7.5" cy="7.5" r="7.5" fill="#FFFFFF" />
        <circle cx="7.5" cy="7.5" r="5" fill={color} />
      </svg>
    </span>
  );
}

/** A value that changes at `times` in place, as the chart's tip moves */
export function Ticker({
  motion, states, times, lineHeight, className, columnRef,
}: {
  motion: StoryMotion;
  states: TickerState[];
  times: number[];
  lineHeight: number;
  className?: string;
  columnRef?: ElementRef<HTMLSpanElement>;
}) {
  const stops: MotionStop[] = [[0, { transform: 'translateY(0px)' }, STEP_EASING]];
  times.forEach((time, i) => {
    stops.push([time, { transform: `translateY(${-(i + 1) * lineHeight}px)` }, STEP_EASING]);
  });
  const motionRef = motion(stops);

  return (
    <span className={buildClassName(styles.ticker, className)} style={`height: ${lineHeight}px`}>
      <span
        ref={(element) => {
          motionRef(element);
          if (columnRef) columnRef.current = element;
        }}
        className={styles.tickerColumn}
        style={`transform: translateY(${-(states.length - 1) * lineHeight}px)`}
      >
        {states.map(({ text, color }) => (
          <span
            className={styles.tickerItem}
            style={buildStyle(`height: ${lineHeight}px`, `line-height: ${lineHeight}px`, color && `color: ${color}`)}
          >
            <span>{text}</span>
          </span>
        ))}
      </span>
    </span>
  );
}

/** The trend arrow of the Long and Short buttons */
export function DirectionIcon({
  isLong, size, strokeWidth, className,
}: {
  isLong: boolean;
  size: number;
  strokeWidth: number;
  className?: string;
}) {
  return (
    <svg
      className={buildClassName(styles.directionIcon, className)}
      width={size}
      height={size}
      viewBox="0 0 18 18"
      fill="none"
    >
      <path
        d={DIRECTION_ICON_PATHS[isLong ? 'long' : 'short']}
        stroke="#FFFFFF"
        stroke-width={strokeWidth}
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}

/** The Long or Short button of the Futures market */
export function ActionButtonShape({
  isLong, width, label, contentRef,
}: {
  isLong: boolean;
  width: number;
  label: string;
  contentRef?: (element?: Element) => void;
}) {
  return (
    <div
      className={buildClassName(styles.actionButton, isLong ? styles.long : styles.short)}
      style={`width: ${width}px`}
    >
      <div ref={contentRef} className={styles.actionButtonContent}>
        <DirectionIcon isLong={isLong} size={18} strokeWidth={2} />
        <span>{label}</span>
      </div>
    </div>
  );
}

export function formatUsd(value: number, isWhole?: boolean) {
  return `$${value.toLocaleString('en-US', {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: isWhole ? 0 : 2,
  })}`;
}

function buildRevealStops({
  x0, x1, start, duration, easing,
}: { x0: number; x1: number; start: number; duration: number; easing: string }): MotionStop[] {
  const clip = (x: number) => ({
    clipPath: `inset(${-REVEAL_OVERFLOW}px ${GROUP_WIDTH - x}px ${-REVEAL_OVERFLOW}px ${x0}px)`,
  });

  return [[0, clip(x0)], [start, clip(x0), easing], [start + duration, clip(x1)]];
}

function buildHaloStops(times: number[]): MotionStop[] {
  const stops: MotionStop[] = [[0, { opacity: 0, transform: 'scale(1)' }]];
  times.forEach((time) => {
    stops.push(
      [time - 0.01, { opacity: 0, transform: 'scale(1)' }],
      [time, { opacity: HALO_PEAK_OPACITY, transform: 'scale(1)' }, EASE_OUT],
      [time + HALO_DURATION, { opacity: 0, transform: 'scale(3)' }],
    );
  });

  return stops;
}

/** A point of the previous page's group, in this page's group */
export function mapPointToStage(pointX: number, pointY: number, { x, y, scale }: StageShift) {
  return { x: x + scale * (GROUP_LEFT + pointX) - GROUP_LEFT, y: y + scale * pointY };
}

/** A shape of the previous page's group, in this page's group */
export function mapShapeToStage(shape: GlassShape, shift: StageShift): GlassShape {
  return {
    ...shape,
    ...mapPointToStage(shape.x, shape.y, shift),
    width: shift.scale * shape.width,
    height: shift.scale * shape.height,
    radius: shift.scale * shape.radius,
  };
}

/** A card's own content comes in once the previous page's content has left */
export function buildContentInStops(): MotionStop[] {
  return [
    [0, { opacity: 0 }],
    [HANDOFF_CONTENT_IN_AT, { opacity: 0 }, SHARED_EASE_OUT],
    [HANDOFF_DURATION, { opacity: 1 }],
  ];
}

/** The clips and looks of every layer of a glass surface, drawn in `frame` */
function buildGlassPaths(
  {
    x, y, width, height, radius, look,
  }: GlassShape,
  frame: { x: number; y: number; width: number; height: number },
): GlassPaths {
  const dx = x - frame.x;
  const dy = y - frame.y;
  const shape = buildSquirclePath(width, height, radius, dx, dy);
  const innerShape = buildSquirclePath(width - 2, height - 2, Math.max(0, radius - 1), dx + 1, dy + 1);
  const outer = `M ${-SHADOW_CUTOUT_MARGIN} ${-SHADOW_CUTOUT_MARGIN} H ${frame.width + SHADOW_CUTOUT_MARGIN} `
    + `V ${frame.height + SHADOW_CUTOUT_MARGIN} H ${-SHADOW_CUTOUT_MARGIN} Z`;

  return {
    body: `path('${shape}')`,
    // A line along the top edge, and a line inside the whole edge
    highlight: `path(evenodd, '${shape} ${buildSquirclePath(width, height, radius, dx, dy + 1)}')`,
    rim: `path(evenodd, '${shape} ${innerShape}')`,
    rimOpacity: look.hasRim ? 1 : 0,
    cutout: `path(evenodd, '${outer} ${shape}')`,
    background: look.background,
    backdrop: look.backdrop,
    shadows: look.shadow.map(([shadowX, shadowY, blur, spread, color]) => ({
      clip: `path('${buildSquirclePath(
        width + 2 * spread,
        height + 2 * spread,
        Math.max(0, radius + spread),
        dx + shadowX - spread + SHADOW_MARGIN,
        dy + shadowY - spread + SHADOW_MARGIN,
      )}')`,
      filter: `blur(${blur / 2}px)`,
      color,
    })),
  };
}
