import React, { memo } from '../../../../lib/teact/teact';

import type { ChartPoint } from '../helpers/storyChart';
import type { MotionStop } from '../helpers/storyMotion';
import type { SceneProps } from './StoryParts';

import {
  buildRideStops,
  buildSmoothPath,
  createChartScale,
  getDrawTimes,
  getPaddedRange,
  sampleIndices,
  toChartPoints,
  translate,
} from '../helpers/storyChart';
import {
  DRAW_EASING, EASE_OUT, easeOut, SPRING,
} from '../helpers/storyMotion';
import { FALL_PRICES, HISTORY_PRICES, RISE_PRICES } from '../helpers/storySeries';

import useLang from '../../../../hooks/useLang';
import useUniqueId from '../../../../hooks/useUniqueId';

import {
  ActionButtonShape,
  CHART_CARD_HEIGHT,
  ChartCard,
  ChartSeries,
  ChartTip,
  COLOR_ACCENT,
  COLOR_GREEN,
  COLOR_RED,
  formatUsd,
  GROUP_WIDTH,
  INTRO_PLOT_HEIGHT,
  PlotLayer,
  StoryGroup,
  SURFACE_GAP,
  Ticker,
} from './StoryParts';

import styles from './Scene.module.scss';

const PLOT_HEIGHT = INTRO_PLOT_HEIGHT;
const BUTTON_WIDTH = (GROUP_WIDTH - SURFACE_GAP) / 2;
const BUTTONS_TOP = CHART_CARD_HEIGHT + SURFACE_GAP;
export const INTRO_GROUP_HEIGHT = BUTTONS_TOP + 48;

const DRAW_START = 0.3;
const DRAW_DURATION = 2;
const HALO_TIMES = [2.35, 3.85, 5.35];
// The buttons and both projections come in together, and each projection's end dot rides on its drawing head
const BUTTONS_APPEAR_AT = 2.4;
const BRANCH_START = BUTTONS_APPEAR_AT;
const BRANCH_DURATION = 0.6;
const BRANCH_DOT_IN_DURATION = 0.15;
const BUTTON_INVITE_AT = 4.4;
const BUTTON_INVITE_STAGGER = 0.15;
// The ticker follows the tip at every sixth point of the history
const PRICE_SAMPLE_STEP = 6;

const SCALE = createChartScale(
  GROUP_WIDTH,
  PLOT_HEIGHT,
  HISTORY_PRICES.length + RISE_PRICES.length - 2,
  getPaddedRange(HISTORY_PRICES, RISE_PRICES, FALL_PRICES),
);
const HISTORY_POINTS = toChartPoints(SCALE, HISTORY_PRICES, 0);
const NOW_POINT = HISTORY_POINTS[HISTORY_POINTS.length - 1];
const HISTORY_TIMES = getDrawTimes(HISTORY_POINTS, DRAW_START, DRAW_DURATION);
const RIDE_STOPS = buildRideStops(HISTORY_POINTS, HISTORY_TIMES);
const BRANCHES = [
  { points: toChartPoints(SCALE, RISE_PRICES, HISTORY_PRICES.length - 1), color: COLOR_GREEN },
  { points: toChartPoints(SCALE, FALL_PRICES, HISTORY_PRICES.length - 1), color: COLOR_RED },
].map((branch) => ({
  ...branch,
  rideStops: buildRideStops(branch.points, [BRANCH_START, BRANCH_START + BRANCH_DURATION], easeOut),
}));
const BRANCH_DOT_STOPS: MotionStop[] = [
  [0, { opacity: 0, transform: 'scale(0.3)' }],
  [BRANCH_START, { opacity: 0, transform: 'scale(0.3)' }, EASE_OUT],
  [BRANCH_START + BRANCH_DOT_IN_DURATION, { opacity: 1, transform: 'scale(1)' }],
];
const PRICE_INDICES = sampleIndices(HISTORY_PRICES.length, PRICE_SAMPLE_STEP);
const PRICE_STATES = PRICE_INDICES.map((i) => ({ text: formatUsd(HISTORY_PRICES[i], true) }));
const PRICE_TIMES = PRICE_INDICES.slice(1).map((i) => HISTORY_TIMES[i]);
// Until the buttons come in, the card alone stays centered
const GROUP_RIDE_STOPS: MotionStop[] = [
  [0, { transform: `translateY(${(INTRO_GROUP_HEIGHT - CHART_CARD_HEIGHT) / 2}px)` }],
  [BUTTONS_APPEAR_AT, { transform: `translateY(${(INTRO_GROUP_HEIGHT - CHART_CARD_HEIGHT) / 2}px)` }, EASE_OUT],
  [BUTTONS_APPEAR_AT + 0.45, { transform: 'translateY(0)' }],
];

function IntroScene({ motion, isRtl, noEntrance }: SceneProps) {
  const lang = useLang();
  const gradientId = useUniqueId('perps-story-intro-');

  return (
    <StoryGroup motion={motion} height={INTRO_GROUP_HEIGHT} noEntrance={noEntrance}>
      <div ref={motion(GROUP_RIDE_STOPS)} className={styles.layer}>
        <ChartCard
          plotHeight={PLOT_HEIGHT}
          label={lang('Price')}
          price={<Ticker motion={motion} states={PRICE_STATES} times={PRICE_TIMES} lineHeight={28} />}
          layers={renderLayers()}
        />
        {renderButton(true, 0)}
        {renderButton(false, 1)}
      </div>
    </StoryGroup>
  );

  function renderLayers() {
    return (
      <>
        <PlotLayer
          motion={motion}
          height={PLOT_HEIGHT}
          reveal={{
            x0: 0, x1: NOW_POINT[0], start: DRAW_START, duration: DRAW_DURATION, easing: DRAW_EASING,
          }}
        >
          <ChartSeries
            points={HISTORY_POINTS}
            color={COLOR_ACCENT}
            plotHeight={PLOT_HEIGHT}
            gradientId={gradientId}
          />
        </PlotLayer>
        {BRANCHES.map(({ points, color }) => (
          <PlotLayer
            motion={motion}
            height={PLOT_HEIGHT}
            reveal={{
              x0: NOW_POINT[0],
              x1: points[points.length - 1][0] + 2,
              start: BRANCH_START,
              duration: BRANCH_DURATION,
              easing: EASE_OUT,
            }}
          >
            {renderProjection(points, color)}
          </PlotLayer>
        ))}
        <PlotLayer motion={motion} height={PLOT_HEIGHT}>
          {BRANCHES.map(({ points, color, rideStops }) => (
            <g ref={motion(rideStops)} style={`transform: ${translate(...points[points.length - 1])}`}>
              <g ref={motion(BRANCH_DOT_STOPS)}>
                {renderProjectionEnd(color)}
              </g>
            </g>
          ))}
          <ChartTip
            motion={motion}
            point={NOW_POINT}
            color={COLOR_ACCENT}
            rideStops={RIDE_STOPS}
            showAt={DRAW_START}
            haloTimes={HALO_TIMES}
          />
        </PlotLayer>
      </>
    );
  }

  function renderButton(isLong: boolean, order: number) {
    const x = order * (BUTTON_WIDTH + SURFACE_GAP);

    return (
      <div
        ref={motion(buildButtonStops(BUTTONS_APPEAR_AT, BUTTON_INVITE_AT + BUTTON_INVITE_STAGGER * order))}
        className={styles.box}
        style={`left: ${isRtl ? GROUP_WIDTH - x - BUTTON_WIDTH : x}px; top: ${BUTTONS_TOP}px`}
      >
        <ActionButtonShape isLong={isLong} width={BUTTON_WIDTH} label={lang(isLong ? 'Long' : 'Short')} />
      </div>
    );
  }
}

export default memo(IntroScene);

/** The two projections with their end dots, as the intro ends */
export function IntroProjections() {
  return (
    <>
      {BRANCHES.map(({ points, color }) => renderProjection(points, color))}
      {BRANCHES.map(({ points, color }) => (
        <g style={`transform: ${translate(...points[points.length - 1])}`}>
          {renderProjectionEnd(color)}
        </g>
      ))}
    </>
  );
}

function renderProjection(points: ChartPoint[], color: string) {
  return (
    <path
      d={buildSmoothPath(points)}
      stroke={color}
      stroke-width="3"
      stroke-linecap="round"
      stroke-dasharray="8 7"
    />
  );
}

function renderProjectionEnd(color: string) {
  return (
    <>
      <circle r="6" fill="#FFFFFF" />
      <circle r="4" fill={color} />
    </>
  );
}

/** The button comes in, and later grows a little to invite a tap */
function buildButtonStops(appearAt: number, inviteAt: number): MotionStop[] {
  const hidden = { opacity: 0, transform: 'translateY(12px) scale(0.94)' };
  const shown = { opacity: 1, transform: 'translateY(0) scale(1)' };

  return [
    [0, hidden],
    [appearAt, hidden, SPRING],
    [appearAt + 0.5, shown],
    [inviteAt, shown, 'ease-in-out'],
    [inviteAt + 0.3, { opacity: 1, transform: 'translateY(0) scale(1.05)' }, 'ease-in-out'],
    [inviteAt + 0.6, shown],
  ];
}
