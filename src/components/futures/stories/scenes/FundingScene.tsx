import React, { memo, useRef } from '../../../../lib/teact/teact';

import type { MotionStop, MotionTrack, StoryMotion } from '../helpers/storyMotion';
import type { SceneProps } from './StoryParts';

import buildClassName from '../../../../util/buildClassName';
import {
  SHARED_EASE_IN_OUT, SHARED_EASE_OUT, sharedEaseInOut, STORY_DURATION_S,
} from '../helpers/storyMotion';

import useLang from '../../../../hooks/useLang';

import { LIQUIDATION_GROUP_HEIGHT, LIQUIDATION_LAST_FILTER, LIQUIDATION_LAST_ZOOM } from './LiquidationScene';
import {
  buildContentInStops,
  CARD_LOOK,
  COLOR_GRAY_3,
  DirectionIcon,
  GlassSurface,
  GROUP_WIDTH,
  HANDOFF_DURATION,
  mapPointToStage,
  mapShapeToStage,
  StoryGroup,
} from './StoryParts';

import styles from './Scene.module.scss';

import coinUrl from '../../../../assets/futures/stories/coin.svg';

interface Trip {
  leaveAt: number;
  landAt: number;
  isLongPaying: boolean;
}

const PADDING = 16;
const CHIP_TOP = PADDING;
const CHIP_HEIGHT = 32;
const CHIP_PADDING = 10;
const DISC_SIZE = 56;
const DISCS_TOP = CHIP_TOP + CHIP_HEIGHT + 24;
const DISC_CENTER_Y = DISCS_TOP + DISC_SIZE / 2;
export const FUNDING_GROUP_HEIGHT = DISCS_TOP + DISC_SIZE + 6 + 20 + PADDING;
const PARTY_WIDTH = 80;
const START_DISC_X = PADDING + PARTY_WIDTH / 2;
const END_DISC_X = GROUP_WIDTH - START_DISC_X;
// The connector spans between the discs, 8 px from each, and its arrowhead's vertex sits on the receiver's end
const LANE_START = START_DISC_X + DISC_SIZE / 2 + 8;
const LANE_WIDTH = END_DISC_X - DISC_SIZE / 2 - 8 - LANE_START;
const LANE_CLIP_HALF_HEIGHT = 4;
const ARROWHEAD_SIZE = 6;
const COIN_SIZE = 36;
const COIN_ARC_HEIGHT = 28;
const COIN_STEP = 0.05;
const COIN_STEP_COUNT = 20;
const COIN_FADE_DURATION = 0.15;
const COIN_FLIP_SCALE = 0.15;

// The scene's own beats leave a moment after the hand-off from the previous page
const TIMELINE_SHIFT = 0.6;
const CHIP_IN_AT = 0.6 + TIMELINE_SHIFT;
const CHIP_IN_DURATION = 0.25;
const LANE_DRAW_AT = 0.4 + TIMELINE_SHIFT;
const FLOW_AT = 0.7 + TIMELINE_SHIFT;
const SWITCH_AT = 3.2 + TIMELINE_SHIFT;
const SWITCH_SLOW_AT = 3.05 + TIMELINE_SHIFT;
const SWITCH_FULL_AT = 3.35 + TIMELINE_SHIFT;
const CHIP_ROLL_AT = 3.075 + TIMELINE_SHIFT;
const CHIP_ROLL_END = 3.325 + TIMELINE_SHIFT;
const FLOW_SPEED = 24;
const TRIPS: Trip[] = [
  { leaveAt: 1 + TIMELINE_SHIFT, landAt: 2 + TIMELINE_SHIFT, isLongPaying: true },
  { leaveAt: 3.5 + TIMELINE_SHIFT, landAt: 4.5 + TIMELINE_SHIFT, isLongPaying: false },
];
// The previous page's gray, which the card sheds as it takes over
const GRAY_STOPS: MotionStop[] = [
  [0, { filter: LIQUIDATION_LAST_FILTER }, SHARED_EASE_IN_OUT],
  [HANDOFF_DURATION, { filter: 'none' }],
];
const POSITIVE_TINT = 'rgba(44, 211, 111, 0.14)';
const NEGATIVE_TINT = 'rgba(243, 91, 91, 0.14)';

const LANE_DRAW_STOPS: MotionStop[] = [
  [0, { clipPath: buildLaneClip(LANE_WIDTH) }],
  [LANE_DRAW_AT, { clipPath: buildLaneClip(LANE_WIDTH) }, SHARED_EASE_OUT],
  [FLOW_AT, { clipPath: buildLaneClip(0) }],
];
const FLOW_STOPS = buildFlowStops();
const TO_SHORT_HEAD_STOPS: MotionStop[] = [
  [0, { opacity: 0, transform: 'scale(0.6)' }],
  [FLOW_AT, { opacity: 0, transform: 'scale(0.6)' }, SHARED_EASE_OUT],
  [FLOW_AT + 0.15, { opacity: 1, transform: 'scale(1)' }],
  [SWITCH_SLOW_AT, { opacity: 1, transform: 'scale(1)' }, SHARED_EASE_OUT],
  [SWITCH_AT, { opacity: 0, transform: 'scale(0.6)' }],
];
const TO_LONG_HEAD_STOPS: MotionStop[] = [
  [0, { opacity: 0, transform: 'scale(0.6)' }],
  [SWITCH_AT, { opacity: 0, transform: 'scale(0.6)' }, SHARED_EASE_OUT],
  [SWITCH_FULL_AT, { opacity: 1, transform: 'scale(1)' }],
];
const CHIP_IN_STOPS: MotionStop[] = [
  [0, { opacity: 0, transform: 'scale(0.9)' }],
  [CHIP_IN_AT, { opacity: 0, transform: 'scale(0.9)' }, SHARED_EASE_OUT],
  [CHIP_IN_AT + CHIP_IN_DURATION, { opacity: 1, transform: 'scale(1)' }],
];
const POSITIVE_ROLL_STOPS: MotionStop[] = [
  [0, { opacity: 1, transform: 'translateY(0)' }],
  [CHIP_ROLL_AT, { opacity: 1, transform: 'translateY(0)' }, SHARED_EASE_IN_OUT],
  [CHIP_ROLL_END, { opacity: 0, transform: `translateY(${-CHIP_HEIGHT}px)` }],
];
const NEGATIVE_ROLL_STOPS: MotionStop[] = [
  [0, { opacity: 0, transform: `translateY(${CHIP_HEIGHT}px)` }],
  [CHIP_ROLL_AT, { opacity: 0, transform: `translateY(${CHIP_HEIGHT}px)` }, SHARED_EASE_IN_OUT],
  [CHIP_ROLL_END, { opacity: 1, transform: 'translateY(0)' }],
];
const COIN_POP_STOPS = buildCoinPopStops();
const COIN_SPIN_STOPS = buildCoinSpinStops();

function FundingScene({
  motion, isRtl, handoff,
}: SceneProps) {
  const lang = useLang();
  const positiveRef = useRef<HTMLSpanElement>();
  const negativeRef = useRef<HTMLSpanElement>();
  // The discs and the coin trade places in a right-to-left language, as the rows of the app do
  const longX = isRtl ? END_DISC_X : START_DISC_X;
  const shortX = isRtl ? START_DISC_X : END_DISC_X;

  // The chip hugs its text, so its widths are measured once the scene is laid out
  // The card takes over the liquidation card at its zoom, about the same point, and settles at its own size
  const zoomTrack: MotionTrack = () => {
    const { x, y } = mapPointToStage(GROUP_WIDTH / 2, LIQUIDATION_GROUP_HEIGHT / 2, handoff!.getStageShift());
    const zoomAbout = (zoom: number) => `translate(${x}px, ${y}px) scale(${zoom}) translate(${-x}px, ${-y}px)`;

    return [
      [0, { transform: zoomAbout(LIQUIDATION_LAST_ZOOM) }, SHARED_EASE_IN_OUT],
      [HANDOFF_DURATION, { transform: zoomAbout(1) }],
    ];
  };

  const chipTrack = () => {
    const positiveWidth = positiveRef.current!.offsetWidth + 2 * CHIP_PADDING;
    const negativeWidth = negativeRef.current!.offsetWidth + 2 * CHIP_PADDING;

    return [
      [0, { clipPath: buildChipClip(positiveWidth), backgroundColor: POSITIVE_TINT }],
      [CHIP_ROLL_AT, { clipPath: buildChipClip(positiveWidth), backgroundColor: POSITIVE_TINT }, SHARED_EASE_IN_OUT],
      [CHIP_ROLL_END, { clipPath: buildChipClip(negativeWidth), backgroundColor: NEGATIVE_TINT }],
    ] as MotionStop[];
  };

  return (
    <StoryGroup motion={motion} height={FUNDING_GROUP_HEIGHT} noEntrance={Boolean(handoff)}>
      {/* The card is grayed and zoomed in layers as the liquidation card is, so it takes that card over exactly */}
      <div ref={handoff ? motion(GRAY_STOPS) : undefined} className={styles.layer}>
        <div ref={handoff ? motion(zoomTrack) : undefined} className={styles.layer} style="transform-origin: 0 0">
          <GlassSurface
            x={0}
            y={0}
            width={GROUP_WIDTH}
            height={FUNDING_GROUP_HEIGHT}
            look={CARD_LOOK}
            part="card"
            isUnlikeSource
            morph={handoff?.fromCard && {
              motion,
              getFrom: () => mapShapeToStage(handoff.fromCard!, handoff.getStageShift()),
            }}
            contentRef={handoff ? motion(buildContentInStops()) : undefined}
          >
            {renderCardContent()}
          </GlassSurface>
        </div>
      </div>
    </StoryGroup>
  );

  function renderCardContent() {
    return (
      <>
        <div ref={motion(CHIP_IN_STOPS)} className={styles.fundingChipRow}>
          <div ref={motion(chipTrack)} className={styles.fundingChip}>
            <span ref={motion(POSITIVE_ROLL_STOPS)} className={buildClassName(styles.fundingRate, styles.positiveRate)}>
              <span ref={positiveRef} className={styles.fundingRateText}>{lang('Positive Rate')}</span>
            </span>
            <span ref={motion(NEGATIVE_ROLL_STOPS)} className={buildClassName(styles.fundingRate, styles.negativeRate)}>
              <span ref={negativeRef} className={styles.fundingRateText}>{lang('Negative Rate')}</span>
            </span>
          </div>
        </div>
        {renderLane()}
        <div ref={motion(buildCoinMoveStops(longX, shortX))} className={styles.coin}>
          <div ref={motion(COIN_POP_STOPS)}>
            <div ref={motion(COIN_SPIN_STOPS)}>
              <img src={coinUrl} alt="" className={styles.coinArt} />
            </div>
          </div>
        </div>
        <Party motion={motion} isLong x={longX} label={lang('Long')} />
        <Party motion={motion} isLong={false} x={shortX} label={lang('Short')} />
      </>
    );
  }

  function renderLane() {
    // The connector flows from Long to Short, so it is drawn mirrored where Long stands on the right
    const laneStyle = `left: ${LANE_START}px; width: ${LANE_WIDTH}px; height: ${FUNDING_GROUP_HEIGHT}px`
      + (isRtl ? '; transform: scaleX(-1)' : '');

    return (
      <>
        <svg
          ref={motion(LANE_DRAW_STOPS)}
          className={styles.plotLayer}
          style={laneStyle}
          viewBox={`0 0 ${LANE_WIDTH} ${FUNDING_GROUP_HEIGHT}`}
          fill="none"
        >
          <path
            ref={motion(FLOW_STOPS)}
            d={`M0 ${DISC_CENTER_Y} H${LANE_WIDTH}`}
            stroke={COLOR_GRAY_3}
            stroke-width="2"
            stroke-dasharray="6 5"
          />
        </svg>
        <svg
          className={styles.plotLayer}
          style={laneStyle}
          viewBox={`0 0 ${LANE_WIDTH} ${FUNDING_GROUP_HEIGHT}`}
          fill="none"
        >
          {renderArrowhead(LANE_WIDTH, 1, TO_SHORT_HEAD_STOPS, true)}
          {renderArrowhead(0, -1, TO_LONG_HEAD_STOPS)}
        </svg>
      </>
    );
  }

  /** The open chevron with its vertex on the span's end, pointing right (`1`) or left (`-1`) */
  function renderArrowhead(x: number, pointing: number, stops: MotionStop[], isHiddenAtEnd?: boolean) {
    const back = -pointing * ARROWHEAD_SIZE;

    return (
      <g style={`transform: translate(${x}px, ${DISC_CENTER_Y}px)`}>
        <g ref={motion(stops)} style={isHiddenAtEnd ? 'opacity: 0; transform: scale(0.6)' : undefined}>
          <path
            d={`M${back} ${-ARROWHEAD_SIZE}L0 0L${back} ${ARROWHEAD_SIZE}`}
            stroke={COLOR_GRAY_3}
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </g>
      </g>
    );
  }
}

export default memo(FundingScene);

/** Long or Short with its disc, which dips as it pays and bounces as it receives */
function Party({
  motion, isLong, x, label,
}: {
  motion: StoryMotion;
  isLong: boolean;
  x: number;
  label: string;
}) {
  const dips = TRIPS.filter(({ isLongPaying }) => isLongPaying === isLong).map(({ leaveAt }) => leaveAt);
  const lands = TRIPS.filter(({ isLongPaying }) => isLongPaying !== isLong).map(({ landAt }) => landAt);

  return (
    <div className={styles.fundingParty} style={`left: ${x - PARTY_WIDTH / 2}px`}>
      <div
        ref={motion(buildDiscStops(dips, lands))}
        className={buildClassName(styles.fundingDisc, isLong ? styles.longDisc : styles.shortDisc)}
      >
        <DirectionIcon isLong={isLong} size={30} strokeWidth={2} />
      </div>
      <span className={styles.fundingPartyLabel}>{label}</span>
    </div>
  );
}

function buildDiscStops(dips: number[], lands: number[]): MotionStop[] {
  const events = [
    ...dips.map((time) => ({ time, isDip: true })),
    ...lands.map((time) => ({ time, isDip: false })),
  ].sort((a, b) => a.time - b.time);
  const stops: MotionStop[] = [[0, { transform: 'scale(1)' }]];
  events.forEach(({ time, isDip }) => {
    if (isDip) {
      stops.push(
        [time, { transform: 'scale(1)' }, SHARED_EASE_OUT],
        [time + 0.08, { transform: 'scale(0.94)' }, SHARED_EASE_OUT],
        [time + 0.25, { transform: 'scale(1)' }],
      );
    } else {
      stops.push(
        [time, { transform: 'scale(1)' }, SHARED_EASE_OUT],
        [time + 0.12, { transform: 'scale(1.1)' }, SHARED_EASE_IN_OUT],
        [time + 0.35, { transform: 'scale(1)' }],
      );
    }
  });

  return stops;
}

/**
 * The coin flies over an arc from the payer to the receiver, stopping every 0.05 s: across on the in-out curve, up
 * and down by a parabola
 */
function buildCoinMoveStops(longX: number, shortX: number): MotionStop[] {
  const position = (x: number, y: number) => ({
    transform: `translate(${x - COIN_SIZE / 2}px, ${y - COIN_SIZE / 2}px)`,
  });
  const stops: MotionStop[] = [[0, position(longX, DISC_CENTER_Y)]];
  TRIPS.forEach(({ leaveAt, isLongPaying }) => {
    const [fromX, toX] = isLongPaying ? [longX, shortX] : [shortX, longX];
    stops.push([leaveAt, position(fromX, DISC_CENTER_Y)]);
    for (let i = 1; i <= COIN_STEP_COUNT; i++) {
      const progress = sharedEaseInOut(i / COIN_STEP_COUNT);
      stops.push([leaveAt + COIN_STEP * i, position(
        fromX + (toX - fromX) * progress,
        DISC_CENTER_Y - COIN_ARC_HEIGHT * 4 * progress * (1 - progress),
      )]);
    }
  });

  return stops;
}

/** The coin comes out from behind the payer's disc and sinks behind the receiver's */
function buildCoinPopStops(): MotionStop[] {
  const hidden = { opacity: 0, transform: 'scale(0.6)' };
  const shown = { opacity: 1, transform: 'scale(1)' };
  const stops: MotionStop[] = [[0, hidden]];
  TRIPS.forEach(({ leaveAt, landAt }) => {
    stops.push(
      [leaveAt, hidden, SHARED_EASE_OUT],
      [leaveAt + COIN_FADE_DURATION, shown],
      [landAt - COIN_FADE_DURATION, shown, SHARED_EASE_OUT],
      [landAt, hidden],
    );
  });

  return stops;
}

/** The coin turns over twice on the way, as a tossed coin does */
function buildCoinSpinStops(): MotionStop[] {
  const stops: MotionStop[] = [[0, { transform: 'scaleX(1)' }]];
  TRIPS.forEach(({ leaveAt, landAt }) => {
    const quarter = (landAt - leaveAt) / 4;
    stops.push(
      [leaveAt, { transform: 'scaleX(1)' }, SHARED_EASE_IN_OUT],
      [leaveAt + quarter, { transform: `scaleX(${COIN_FLIP_SCALE})` }, SHARED_EASE_IN_OUT],
      [leaveAt + 2 * quarter, { transform: 'scaleX(1)' }, SHARED_EASE_IN_OUT],
      [leaveAt + 3 * quarter, { transform: `scaleX(${COIN_FLIP_SCALE})` }, SHARED_EASE_IN_OUT],
      [landAt, { transform: 'scaleX(1)' }],
    );
  });

  return stops;
}

/**
 * The dashes flow toward Short from the end of the drawing, slow to a stop at the switch and flow back toward Long.
 * Their offset is the integrated speed, so they never jump.
 */
function buildFlowStops(): MotionStop[] {
  const knots = [0, FLOW_AT];
  for (let i = 0; i <= 30; i++) knots.push(Math.round((SWITCH_SLOW_AT + 0.01 * i) * 1000) / 1000);
  knots.push(STORY_DURATION_S);

  const stops: MotionStop[] = [];
  let distance = 0;
  let time = 0;
  knots.forEach((knot) => {
    while (time < knot - 1e-9) {
      const step = Math.min(0.001, knot - time);
      distance += getFlowSpeed(time + step / 2) * step;
      time += step;
    }
    stops.push([knot, { strokeDashoffset: `${(-distance).toFixed(2)}px` }]);
  });

  return stops;
}

function getFlowSpeed(time: number) {
  if (time < FLOW_AT) return 0;
  if (time < SWITCH_SLOW_AT) return FLOW_SPEED;
  if (time < SWITCH_AT) {
    return FLOW_SPEED * (1 - sharedEaseInOut((time - SWITCH_SLOW_AT) / (SWITCH_AT - SWITCH_SLOW_AT)));
  }
  if (time < SWITCH_FULL_AT) {
    return -FLOW_SPEED * sharedEaseInOut((time - SWITCH_AT) / (SWITCH_FULL_AT - SWITCH_AT));
  }
  return -FLOW_SPEED;
}

function buildLaneClip(hiddenWidth: number) {
  return `inset(${DISC_CENTER_Y - LANE_CLIP_HALF_HEIGHT}px ${hiddenWidth}px `
    + `${FUNDING_GROUP_HEIGHT - DISC_CENTER_Y - LANE_CLIP_HALF_HEIGHT}px 0)`;
}

function buildChipClip(width: number) {
  const side = (GROUP_WIDTH - width) / 2;
  return `inset(0 ${side}px 0 ${side}px round ${CHIP_HEIGHT / 2}px)`;
}
