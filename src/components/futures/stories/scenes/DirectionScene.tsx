import type { TeactNode } from '../../../../lib/teact/teact';
import React, { memo, useRef } from '../../../../lib/teact/teact';

import type { MotionStop, MotionStyle } from '../helpers/storyMotion';
import type { SceneProps } from './StoryParts';

import buildClassName from '../../../../util/buildClassName';
import buildStyle from '../../../../util/buildStyle';
import {
  buildRideStops,
  createChartScale,
  getDrawTimes,
  getPaddedRange,
  sampleIndices,
  toChartPoints,
} from '../helpers/storyChart';
import {
  buildFadeInStops, DRAW_EASING, EASE_OUT, PRESS_EASING, SHARED_EASE_IN_OUT, SHARED_EASE_OUT, SPRING, STEP_EASING,
} from '../helpers/storyMotion';
import {
  FALL_PRICES, HISTORY_PRICES, NOW_PRICE, RISE_PRICES,
} from '../helpers/storySeries';

import useLang from '../../../../hooks/useLang';
import useUniqueId from '../../../../hooks/useUniqueId';

import { IntroProjections } from './IntroScene';
import {
  ActionButtonShape,
  CHART_CARD_HEIGHT,
  ChartCard,
  ChartSeries,
  ChartTip,
  COLOR_ACCENT,
  COLOR_BLACK,
  COLOR_GRAY_2,
  COLOR_GRAY_3,
  COLOR_GREEN,
  COLOR_GREEN_TEXT,
  COLOR_RED,
  DirectionIcon,
  EntryDisc,
  formatUsd,
  GROUP_WIDTH,
  HANDOFF_CARD_EXIT_DURATION,
  HANDOFF_DURATION,
  HANDOFF_EXIT_DURATION,
  PLOT_TOP,
  PlotLayer,
  StoryGroup,
  SURFACE_GAP,
  Ticker,
} from './StoryParts';

import styles from './Scene.module.scss';

type OwnProps = SceneProps & {
  isLong: boolean;
};

interface PillMeasures {
  labelWidth: number;
  amountWidths: number[];
  /** The width of Long's label in Short's pill, which turns from Long's as Short takes over */
  longLabelWidth?: number;
}

interface PillState {
  shellX: number;
  shellY: number;
  shellWidth: number;
  shellHeight: number;
  color: string;
  labelColor: string;
  contentStart: number;
  centerY: number;
  labelGap: number;
  labelScale: number;
  /** The label's width at its scale */
  labelWidth: number;
  amountGap: number;
  /** How much of the amount's slot, as wide as the longest amount, is hidden */
  amountHidden: number;
  isAmountShown: boolean;
}

// The pill stands on the card's bottom edge, and the plot keeps half of it and 8 px clear
const PILL_HEIGHT = 40;
const PLOT_HEIGHT = CHART_CARD_HEIGHT - PLOT_TOP - PILL_HEIGHT / 2 - 8;
export const DIRECTION_GROUP_HEIGHT = CHART_CARD_HEIGHT + PILL_HEIGHT / 2;
const BUTTON_WIDTH = (GROUP_WIDTH - SURFACE_GAP) / 2;
const BUTTON_HEIGHT = 48;
const BUTTONS_TOP = CHART_CARD_HEIGHT + SURFACE_GAP;
const MORPH_LAYER_HEIGHT = BUTTONS_TOP + BUTTON_HEIGHT;
const PILL_TOP = CHART_CARD_HEIGHT - PILL_HEIGHT / 2;
const PILL_CENTER_X = GROUP_WIDTH / 2;
// Paddings and gaps of `ActionButton` and of the pill: the disc, the label and the amount
const BUTTON_PADDING = 12;
const BUTTON_ICON_GAP = 6;
const BUTTON_FONT_SIZE = 16;
const PILL_FONT_SIZE = 15;
const PILL_START_PADDING = 10;
const PILL_END_PADDING = 14;
const PILL_DISC_SIZE = 20;
const PILL_GAP = 8;
const PILL_ICON_SCALE = 0.667;
const OTHER_BUTTON_SHIFT = 16;
const AMOUNT_SHIFT = 6;

// Long's pressed button turns straight into the pill with its amount
const PRESS_AT = 1;
const MORPH_AT = 1.2;
const PILL_AT = 1.8;
const RESIZE_DURATION = 0.15;
const ENTRY_AT = 1.35;
const ENTRY_LINE_DURATION = 0.6;
const MARKER_AT = 1.6;
const LONG_RUN_AT = 2.2;
// Short starts with its pill on the card, so its line runs a second earlier
const SHORT_LEAD = 1;
const RUN_DURATION = 2.6;
const IDLE_HALO_TIMES = [0.6];
const LONG_TIP_HALO_TIMES = [4.85, 6.2];
// Taking over from Long, Short fades Long's rise out, crossfades the price and the amount back to where they started, and
// turns the pill into its own in place
const RISE_OUT_DURATION = 0.2;
const VALUE_OUT_DURATION = 0.12;
const VALUE_IN_AT = 0.08;
const VALUE_IN_DURATION = 0.17;
const TURN_AT = 0.1;
const HISTORY_DIM_OPACITY = 0.4;
// The ticker and the P&L follow the tip at every third point of the continuation
const VALUE_SAMPLE_STEP = 3;
const POSITION_USD = 500;

const SCALE = createChartScale(
  GROUP_WIDTH,
  PLOT_HEIGHT,
  HISTORY_PRICES.length + RISE_PRICES.length - 2,
  getPaddedRange(HISTORY_PRICES, RISE_PRICES, FALL_PRICES),
);
const HISTORY_POINTS = toChartPoints(SCALE, HISTORY_PRICES, 0);
const NOW_POINT = HISTORY_POINTS[HISTORY_POINTS.length - 1];
const SIDES = {
  long: buildSide(true),
  short: buildSide(false),
};

const GROUP_RIDE_STOPS: MotionStop[] = [
  [0, { transform: `translateY(${(DIRECTION_GROUP_HEIGHT - MORPH_LAYER_HEIGHT) / 2}px)` }],
  [MORPH_AT, { transform: `translateY(${(DIRECTION_GROUP_HEIGHT - MORPH_LAYER_HEIGHT) / 2}px)` }, EASE_OUT],
  [PILL_AT, { transform: 'translateY(0)' }],
];
const HISTORY_DIM_STOPS: MotionStop[] = [[0, { opacity: 1 }], [ENTRY_AT, { opacity: 1 }, EASE_OUT],
  [ENTRY_AT + 0.5, { opacity: HISTORY_DIM_OPACITY }]];
const HISTORY_DIMMED_STOPS: MotionStop[] = [[0, { opacity: HISTORY_DIM_OPACITY }]];
const ENTRY_LABEL_STOPS: MotionStop[] = [[0, { opacity: 0 }], [ENTRY_AT + 0.3, { opacity: 0 }, EASE_OUT],
  [ENTRY_AT + 0.6, { opacity: 1 }]];
const ENTRY_DISC_STOPS: MotionStop[] = [
  [0, { opacity: 0, transform: 'scale(0.2)' }],
  [MARKER_AT, { opacity: 0, transform: 'scale(0.2)' }, SPRING],
  [MARKER_AT + 0.4, { opacity: 1, transform: 'scale(1)' }],
];
const PRESS_STOPS: MotionStop[] = [
  [0, { opacity: 1 }],
  [PRESS_AT, { opacity: 1 }, PRESS_EASING],
  [PRESS_AT + 0.12, { opacity: 0.85 }],
  [PRESS_AT + 0.36, { opacity: 0.85 }, EASE_OUT],
  [PRESS_AT + 0.6, { opacity: 1 }],
];
// The pill's shadow comes in while the button turns into it
const NO_LIFT = 'drop-shadow(0 0 0 rgba(0, 0, 0, 0)) drop-shadow(0 0 0 rgba(0, 0, 0, 0))';
const LIFT = 'drop-shadow(0 0 10px rgba(0, 0, 0, 0.12)) drop-shadow(0 6px 8px rgba(0, 0, 0, 0.18))';
const LIFT_STOPS: MotionStop[] = [[0, { filter: NO_LIFT }], [MORPH_AT, { filter: NO_LIFT }, EASE_OUT],
  [PILL_AT, { filter: LIFT }]];
const DISC_STOPS: MotionStop[] = [[0, { transform: 'scale(0)' }], [MORPH_AT, { transform: 'scale(0)' }, EASE_OUT],
  [PILL_AT, { transform: 'scale(1)' }]];
const ICON_STOPS: MotionStop[] = [[0, { transform: 'scale(1)' }], [MORPH_AT, { transform: 'scale(1)' }, EASE_OUT],
  [PILL_AT, { transform: `scale(${PILL_ICON_SCALE})` }]];
// The pressed button is the real button until it starts turning into the pill, so it matches the intro's buttons
const BUTTON_SWAP_STOPS: MotionStop[] = [[0, { opacity: 1 }, STEP_EASING], [MORPH_AT, { opacity: 0 }]];
const SHELL_SWAP_STOPS: MotionStop[] = [[0, { opacity: 0 }, STEP_EASING], [MORPH_AT, { opacity: 1 }]];
const PROJECTIONS_FADE_STOPS: MotionStop[] = [
  [0, { opacity: 1 }, SHARED_EASE_OUT], [HANDOFF_CARD_EXIT_DURATION, { opacity: 0 }],
];
const PILL_EXIT_STOPS: MotionStop[] = [
  [0, { transform: 'scale(1)' }, SHARED_EASE_OUT],
  [HANDOFF_EXIT_DURATION, { transform: 'scale(0.9)' }],
];
// What Long's pill and entry show gives way to Short's
const TURN_OUT_STOPS: MotionStop[] = [[0, { opacity: 1 }], [TURN_AT, { opacity: 1 }, SHARED_EASE_IN_OUT],
  [HANDOFF_DURATION, { opacity: 0 }]];
const TURN_IN_STOPS: MotionStop[] = [[0, { opacity: 0 }], [TURN_AT, { opacity: 0 }, SHARED_EASE_IN_OUT],
  [HANDOFF_DURATION, { opacity: 1 }]];
// Short's discs show only once Long's start fading over them, so not even their rims show before
const TURN_UNDER_STOPS: MotionStop[] = [[0, { opacity: 0 }, STEP_EASING], [TURN_AT, { opacity: 1 }]];
const RISE_OUT_STOPS: MotionStop[] = [[0, { opacity: 1 }, SHARED_EASE_OUT], [RISE_OUT_DURATION, { opacity: 0 }]];
const VALUE_OUT_STOPS: MotionStop[] = [[0, { opacity: 1 }, SHARED_EASE_OUT], [VALUE_OUT_DURATION, { opacity: 0 }]];
const VALUE_IN_STOPS = buildFadeInStops(VALUE_IN_AT, VALUE_IN_DURATION, SHARED_EASE_OUT);

function DirectionScene({
  motion, isRtl, isLong, handoff, isFrozen, exitMotion,
}: OwnProps) {
  const lang = useLang();
  const gradientId = useUniqueId('perps-story-direction-');
  const labelRef = useRef<HTMLSpanElement>();
  const longLabelRef = useRef<HTMLSpanElement>();
  const amountColumnRef = useRef<HTMLSpanElement>();
  const pillStatesRef = useRef<[number, PillState, string?][]>();
  const side = SIDES[isLong ? 'long' : 'short'];
  const label = lang(isLong ? 'Long' : 'Short');
  const direction = isRtl ? -1 : 1;
  // Short starts where Long's entry has settled
  const isEntrySettled = !isLong;
  const isTurning = !isLong && Boolean(handoff);
  const long = SIDES.long;

  // The pill hugs its label and amount, so its motion is built from them once they are laid out
  function getPillStates() {
    pillStatesRef.current ??= buildPillStates(isLong, isTurning, {
      ...measurePill(labelRef.current!, amountColumnRef.current!),
      longLabelWidth: longLabelRef.current && measureWidth(longLabelRef.current),
    });
    return pillStatesRef.current;
  }

  function trackPill(buildPillStyle: (state: PillState, final: PillState) => MotionStyle) {
    return motion(() => {
      const states = getPillStates();
      const final = states[states.length - 1][1];
      return states.map(([time, state, easing]): MotionStop => [time, buildPillStyle(state, final), easing]);
    });
  }

  function translateFrom(x: number, finalX: number, state: PillState) {
    return `translate(${direction * (x - finalX)}px, ${state.centerY - (PILL_TOP + PILL_HEIGHT / 2)}px)`;
  }

  const labelMotionRef = trackPill((state, final) => ({
    transform: `${translateFrom(getLabelX(state), getLabelX(final), state)} scale(${state.labelScale})`,
    color: state.labelColor,
  }));

  return (
    <StoryGroup motion={motion} height={DIRECTION_GROUP_HEIGHT} noEntrance={Boolean(handoff)}>
      <div ref={isLong ? motion(GROUP_RIDE_STOPS) : undefined} className={styles.layer}>
        <ChartCard
          plotHeight={PLOT_HEIGHT}
          label={lang('Price')}
          price={renderTurning(
            <Ticker motion={motion} states={side.priceStates} times={side.valueTimes} lineHeight={28} />,
            long.priceStates[long.priceStates.length - 1],
            28,
          )}
          layers={renderLayers()}
          overlays={renderOverlays()}
          isBare={isFrozen}
        />
        {isLong && renderButtons()}
        {/* The result's pill stands on the card's edge, so it goes along with the card between the stories and the
        banner */}
        <div
          ref={isFrozen ? exitMotion?.(PILL_EXIT_STOPS) : undefined}
          className={styles.layer}
          style={`transform-origin: ${PILL_CENTER_X}px ${PILL_TOP + PILL_HEIGHT / 2}px`}
          data-story-follows-card
        >
          <div ref={isLong ? motion(SHELL_SWAP_STOPS) : undefined} className={styles.layer}>
            {renderPill()}
          </div>
        </div>
      </div>
    </StoryGroup>
  );

  // Long's pill is pressed out of its button, and the other button fades out toward its edge of the screen
  function renderButtons() {
    const otherX = BUTTON_WIDTH + SURFACE_GAP;
    const otherLeft = isRtl ? GROUP_WIDTH - otherX - BUTTON_WIDTH : otherX;
    const pressedLeft = isRtl ? GROUP_WIDTH - BUTTON_WIDTH : 0;

    return (
      <>
        <div
          ref={motion(buildOtherButtonStops(direction * OTHER_BUTTON_SHIFT))}
          className={styles.box}
          style={`left: ${otherLeft}px; top: ${BUTTONS_TOP}px; opacity: 0`}
        >
          <ActionButtonShape isLong={false} width={BUTTON_WIDTH} label={lang('Short')} />
        </div>
        <div
          ref={motion(BUTTON_SWAP_STOPS)}
          className={styles.box}
          style={`left: ${pressedLeft}px; top: ${BUTTONS_TOP}px; opacity: 0`}
        >
          <ActionButtonShape isLong width={BUTTON_WIDTH} label={label} contentRef={motion(PRESS_STOPS)} />
        </div>
      </>
    );
  }

  function renderLayers() {
    return (
      <>
        <PlotLayer
          motion={motion}
          height={PLOT_HEIGHT}
          reveal={isEntrySettled ? undefined : {
            x0: 0, x1: SCALE.lineEnd, start: ENTRY_AT, duration: ENTRY_LINE_DURATION, easing: EASE_OUT,
          }}
        >
          <line
            x1="0"
            y1={NOW_POINT[1]}
            x2={SCALE.lineEnd}
            y2={NOW_POINT[1]}
            stroke={COLOR_GRAY_3}
            stroke-width="1"
            stroke-dasharray="4 4"
          />
        </PlotLayer>
        <PlotLayer
          motion={motion}
          height={PLOT_HEIGHT}
          opacityStops={isEntrySettled ? HISTORY_DIMMED_STOPS : HISTORY_DIM_STOPS}
        >
          <ChartSeries
            points={HISTORY_POINTS}
            color={COLOR_ACCENT}
            plotHeight={PLOT_HEIGHT}
            gradientId={`${gradientId}h`}
          />
        </PlotLayer>
        <PlotLayer
          motion={motion}
          height={PLOT_HEIGHT}
          reveal={{
            x0: NOW_POINT[0],
            x1: side.points[side.points.length - 1][0],
            start: side.runAt,
            duration: RUN_DURATION,
            easing: DRAW_EASING,
          }}
        >
          <ChartSeries
            points={side.points}
            color={side.color}
            plotHeight={PLOT_HEIGHT}
            gradientId={`${gradientId}c`}
          />
        </PlotLayer>
        {handoff && isLong && (
          <PlotLayer motion={motion} height={PLOT_HEIGHT} opacityStops={PROJECTIONS_FADE_STOPS}>
            <IntroProjections />
          </PlotLayer>
        )}
        {isTurning && (
          <PlotLayer motion={motion} height={PLOT_HEIGHT} opacityStops={RISE_OUT_STOPS}>
            <ChartSeries
              points={long.points}
              color={long.color}
              plotHeight={PLOT_HEIGHT}
              gradientId={`${gradientId}l`}
            />
            <ChartTip motion={motion} point={long.points[long.points.length - 1]} color={long.color} />
          </PlotLayer>
        )}
        <PlotLayer motion={motion} height={PLOT_HEIGHT}>
          {isLong && (
            <ChartTip
              motion={motion}
              point={NOW_POINT}
              color={COLOR_ACCENT}
              hideAt={MARKER_AT}
              haloTimes={IDLE_HALO_TIMES}
              isHiddenAtEnd
            />
          )}
          <ChartTip
            motion={motion}
            point={side.points[side.points.length - 1]}
            color={side.color}
            rideStops={side.rideStops}
            showAt={side.runAt - 0.12}
            haloTimes={side.haloTimes}
          />
        </PlotLayer>
      </>
    );
  }

  function renderOverlays() {
    return (
      <>
        {/* The label stands above the entry line on Long and Short alike */}
        <span
          ref={isEntrySettled ? undefined : motion(ENTRY_LABEL_STOPS)}
          className={buildClassName(styles.levelLabel, styles.entryLabel)}
          style={`top: ${NOW_POINT[1] - 20}px`}
        >
          {lang('$perps_chart_entry')}
        </span>
        <EntryDisc
          point={NOW_POINT}
          color={side.color}
          elementRef={isTurning ? motion(TURN_UNDER_STOPS) : isEntrySettled ? undefined : motion(ENTRY_DISC_STOPS)}
        />
        {isTurning && (
          <EntryDisc point={NOW_POINT} color={SIDES.long.color} elementRef={motion(TURN_OUT_STOPS)} />
        )}
      </>
    );
  }

  // Taking over from Long, the value Long ended with fades out over the start of Short's own value
  function renderTurning(value: TeactNode, longValue: { text: string; color?: string }, lineHeight: number) {
    if (!isTurning) return value;

    return (
      <span className={styles.turningValue}>
        <span ref={motion(VALUE_IN_STOPS)} className={styles.turningValueAfter}>{value}</span>
        <span
          ref={motion(VALUE_OUT_STOPS)}
          className={styles.turningValueBefore}
          style={buildStyle(`line-height: ${lineHeight}px`, longValue.color && `color: ${longValue.color}`)}
        >
          {longValue.text}
        </span>
      </span>
    );
  }

  function renderPill() {
    return (
      <div
        ref={isLong ? motion(LIFT_STOPS) : undefined}
        className={styles.pillShadow}
        style={buildStyle(`height: ${MORPH_LAYER_HEIGHT}px`, !isLong && `filter: ${LIFT}`)}
      >
        <div
          ref={trackPill((state) => ({
            clipPath: buildShellClip(state, isRtl),
            backgroundColor: state.color,
          }))}
          className={styles.pillShell}
        >
          <div ref={isLong ? motion(PRESS_STOPS) : undefined} className={styles.layer}>
            <div className={styles.pillRow} style={`top: ${PILL_TOP}px`}>
              <span
                ref={trackPill((state, final) => ({
                  transform: translateFrom(state.contentStart, final.contentStart, state),
                }))}
                className={styles.pillDiscSlot}
              >
                <span
                  ref={isLong ? motion(DISC_STOPS) : isTurning ? motion(TURN_UNDER_STOPS) : undefined}
                  className={buildClassName(styles.pillDisc, isLong ? styles.longDisc : styles.shortDisc)}
                />
                {isTurning && (
                  <span ref={motion(TURN_OUT_STOPS)} className={buildClassName(styles.pillDisc, styles.longDisc)} />
                )}
                <span
                  ref={isLong ? motion(ICON_STOPS) : undefined}
                  className={styles.pillIcon}
                  style={isLong ? undefined : `transform: scale(${PILL_ICON_SCALE})`}
                >
                  <span ref={isTurning ? motion(TURN_IN_STOPS) : undefined} className={styles.pillIconArt}>
                    <DirectionIcon isLong={isLong} size={18} strokeWidth={2} />
                  </span>
                  {isTurning && (
                    <span ref={motion(TURN_OUT_STOPS)} className={styles.pillIconArt}>
                      <DirectionIcon isLong size={18} strokeWidth={2} />
                    </span>
                  )}
                </span>
              </span>
              <span
                ref={(element) => {
                  labelRef.current = element;
                  labelMotionRef(element);
                }}
                className={styles.pillLabel}
                style={`transform-origin: ${isRtl ? 'right' : 'left'} center`}
              >
                <span ref={isTurning ? motion(TURN_IN_STOPS) : undefined}>{label}</span>
                {isTurning && (
                  <span ref={longLabelRef} className={styles.pillLabelBefore}>
                    <span ref={motion(TURN_OUT_STOPS)}>{lang('Long')}</span>
                  </span>
                )}
              </span>
              <span
                ref={trackPill((state, final) => {
                  // The amount slides in from the label's side
                  const shift = state.isAmountShown ? 0 : -AMOUNT_SHIFT;

                  return {
                    opacity: state.isAmountShown ? 1 : 0,
                    transform: translateFrom(getAmountX(state) + shift, getAmountX(final), state),
                    clipPath: isRtl ? `inset(0 0 0 ${state.amountHidden}px)` : `inset(0 ${state.amountHidden}px 0 0)`,
                  };
                })}
                className={styles.pillAmount}
              >
                {renderTurning(
                  <Ticker
                    motion={motion}
                    states={side.pnlStates}
                    times={side.valueTimes}
                    lineHeight={20}
                    className={isRtl ? styles.pillAmountEnd : undefined}
                    columnRef={amountColumnRef}
                  />,
                  long.pnlStates[long.pnlStates.length - 1],
                  20,
                )}
              </span>
            </div>
          </div>
        </div>
      </div>
    );
  }
}

const DirectionSceneMemo = memo(DirectionScene);

export function LongScene(props: SceneProps) {
  return <DirectionSceneMemo {...props} isLong />;
}

export function ShortScene(props: SceneProps) {
  return <DirectionSceneMemo {...props} isLong={false} />;
}

function buildSide(isLong: boolean) {
  const prices = isLong ? RISE_PRICES : FALL_PRICES;
  const runAt = isLong ? LONG_RUN_AT : LONG_RUN_AT - SHORT_LEAD;
  const points = toChartPoints(SCALE, prices, HISTORY_PRICES.length - 1);
  const times = getDrawTimes(points, runAt, RUN_DURATION);
  const indices = sampleIndices(prices.length, VALUE_SAMPLE_STEP);

  return {
    points,
    runAt,
    haloTimes: LONG_TIP_HALO_TIMES.map((time) => (isLong ? time : time - SHORT_LEAD)),
    color: isLong ? COLOR_GREEN : COLOR_RED,
    rideStops: buildRideStops(points, times),
    valueTimes: indices.slice(1).map((i) => times[i]),
    priceStates: indices.map((i) => ({ text: formatUsd(prices[i], true) })),
    // The position of $500 earns as the price moves its way, and is never shown at a loss
    pnlStates: indices.map((i) => {
      const pnl = Math.round(POSITION_USD * (prices[i] / NOW_PRICE - 1) * (isLong ? 1 : -1) * 100) / 100;
      return pnl === 0
        ? { text: '$0.00', color: COLOR_GRAY_2 }
        : { text: `+${formatUsd(pnl)}`, color: COLOR_GREEN_TEXT };
    }),
  };
}

// The label's width with its fraction, so Short's pill turns from exactly where Long's pill stands
function measurePill(label: HTMLElement, amountColumn: HTMLElement): PillMeasures {
  return {
    labelWidth: measureWidth(label),
    amountWidths: Array.from(amountColumn.children, (item) => (item.firstElementChild as HTMLElement).offsetWidth),
  };
}

function measureWidth(element: HTMLElement) {
  return parseFloat(getComputedStyle(element).width);
}

/**
 * The moments the pill changes shape, staying centered on the card: Long's pressed button turns into the pill with its
 * amount, and Short's pill turns from Long's when Short takes over from it; then the pill widens just before each
 * longer amount shows
 */
function buildPillStates(
  isLong: boolean, isTurning: boolean, { labelWidth, amountWidths, longLabelWidth }: PillMeasures,
) {
  const { valueTimes } = SIDES[isLong ? 'long' : 'short'];
  const slotWidth = Math.max(...amountWidths);
  const buttonContentWidth = PILL_DISC_SIZE + BUTTON_ICON_GAP + (labelWidth * BUTTON_FONT_SIZE) / PILL_FONT_SIZE;
  const button: PillState = {
    shellX: 0,
    shellY: BUTTONS_TOP,
    shellWidth: BUTTON_WIDTH,
    shellHeight: BUTTON_HEIGHT,
    color: COLOR_GREEN,
    labelColor: '#FFFFFF',
    contentStart: BUTTON_PADDING + (BUTTON_WIDTH - 2 * BUTTON_PADDING - buttonContentWidth) / 2,
    centerY: BUTTONS_TOP + BUTTON_HEIGHT / 2,
    labelGap: BUTTON_ICON_GAP,
    labelScale: BUTTON_FONT_SIZE / PILL_FONT_SIZE,
    labelWidth: (labelWidth * BUTTON_FONT_SIZE) / PILL_FONT_SIZE,
    amountGap: 0,
    amountHidden: slotWidth,
    isAmountShown: false,
  };
  const buildPill = (amountWidth: number, shownLabelWidth = labelWidth): PillState => {
    const width = PILL_START_PADDING + PILL_DISC_SIZE + PILL_GAP + shownLabelWidth + PILL_END_PADDING
      + PILL_GAP + amountWidth;
    const shellX = PILL_CENTER_X - width / 2;

    return {
      shellX,
      shellY: PILL_TOP,
      shellWidth: width,
      shellHeight: PILL_HEIGHT,
      color: '#FFFFFF',
      labelColor: COLOR_BLACK,
      contentStart: shellX + PILL_START_PADDING,
      centerY: PILL_TOP + PILL_HEIGHT / 2,
      labelGap: PILL_GAP,
      labelScale: 1,
      labelWidth: shownLabelWidth,
      amountGap: PILL_GAP,
      amountHidden: slotWidth - amountWidth,
      isAmountShown: true,
    };
  };

  const pill = buildPill(amountWidths[0]);
  const states: [number, PillState, string?][] = isLong
    ? [[0, button], [MORPH_AT, button, EASE_OUT], [PILL_AT, pill]]
    : [[0, pill]];
  // Long ended with the same amount as Short's longest, so its pill turns from that width
  if (isTurning && longLabelWidth !== undefined) {
    const longPill = buildPill(amountWidths[amountWidths.length - 1], longLabelWidth);
    states.splice(0, 1, [0, longPill], [VALUE_IN_AT, longPill, SHARED_EASE_IN_OUT], [HANDOFF_DURATION, pill]);
  }
  valueTimes.forEach((time, i) => {
    if (amountWidths[i + 1] === amountWidths[i]) return;

    states.push(
      [time - RESIZE_DURATION, buildPill(amountWidths[i]), SHARED_EASE_OUT],
      [time, buildPill(amountWidths[i + 1])],
    );
  });

  return states;
}

function getLabelX(state: PillState) {
  return state.contentStart + PILL_DISC_SIZE + state.labelGap;
}

function getAmountX(state: PillState) {
  return getLabelX(state) + state.labelWidth + state.amountGap;
}

function buildShellClip({
  shellX, shellY, shellWidth, shellHeight,
}: PillState, isRtl?: boolean) {
  const start = isRtl ? GROUP_WIDTH - shellX - shellWidth : shellX;
  const end = GROUP_WIDTH - start - shellWidth;

  return `inset(${shellY}px ${end}px ${MORPH_LAYER_HEIGHT - shellY - shellHeight}px ${start}px `
    + `round ${shellHeight / 2}px)`;
}

function buildOtherButtonStops(shift: number): MotionStop[] {
  return [
    [0, { opacity: 1, transform: 'translateX(0) scale(1)' }],
    [MORPH_AT, { opacity: 1, transform: 'translateX(0) scale(1)' }, EASE_OUT],
    [MORPH_AT + 0.25, { opacity: 0, transform: `translateX(${shift}px) scale(0.92)` }],
  ];
}
