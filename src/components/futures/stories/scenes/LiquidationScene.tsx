import React, { memo } from '../../../../lib/teact/teact';

import type { LangCode } from '../../../../global/types';
import type { MotionStop } from '../helpers/storyMotion';
import type { SceneProps } from './StoryParts';

import buildClassName from '../../../../util/buildClassName';
import {
  buildRideStops,
  createChartScale,
  getDrawTimes,
  sampleIndices,
  toChartPoints,
} from '../helpers/storyChart';
import { DRAW_EASING, EASE_OUT, SHARED_EASE_OUT } from '../helpers/storyMotion';
import {
  HISTORY_PRICES, LIQUIDATION_PRICE, LIQUIDATION_PRICES, NOW_PRICE,
} from '../helpers/storySeries';

import useLang from '../../../../hooks/useLang';
import useUniqueId from '../../../../hooks/useUniqueId';

import {
  buildContentInStops,
  CHART_CARD_HEIGHT,
  ChartCard,
  ChartSeries,
  ChartTip,
  COLOR_ACCENT,
  COLOR_GRAY_3,
  COLOR_RED,
  EntryDisc,
  formatUsd,
  GROUP_WIDTH,
  HANDOFF_EXIT_DURATION,
  mapShapeToStage,
  PLOT_TOP,
  PlotLayer,
  StoryGroup,
  Ticker,
} from './StoryParts';

import styles from './Scene.module.scss';

import arUrl from '../../../../assets/futures/stories/liquidated/ar.svg';
import deUrl from '../../../../assets/futures/stories/liquidated/de.svg';
import enUrl from '../../../../assets/futures/stories/liquidated/en.svg';
import esUrl from '../../../../assets/futures/stories/liquidated/es.svg';
import faUrl from '../../../../assets/futures/stories/liquidated/fa.svg';
import itUrl from '../../../../assets/futures/stories/liquidated/it.svg';
import plUrl from '../../../../assets/futures/stories/liquidated/pl.svg';
import ruUrl from '../../../../assets/futures/stories/liquidated/ru.svg';
import thUrl from '../../../../assets/futures/stories/liquidated/th.svg';
import trUrl from '../../../../assets/futures/stories/liquidated/tr.svg';
import ukUrl from '../../../../assets/futures/stories/liquidated/uk.svg';
import zhHansUrl from '../../../../assets/futures/stories/liquidated/zh-Hans.svg';
import zhHantUrl from '../../../../assets/futures/stories/liquidated/zh-Hant.svg';

// The word of the GTA "wasted" screen in its own font, drawn as outlines for each language of the app
const LIQUIDATED_ART_URLS: Record<LangCode, string> = {
  ar: arUrl,
  de: deUrl,
  en: enUrl,
  es: esUrl,
  fa: faUrl,
  it: itUrl,
  pl: plUrl,
  ru: ruUrl,
  th: thUrl,
  tr: trUrl,
  uk: ukUrl,
  'zh-Hans': zhHansUrl,
  'zh-Hant': zhHantUrl,
};

const PLOT_HEIGHT = CHART_CARD_HEIGHT - PLOT_TOP - 16;
export const LIQUIDATION_GROUP_HEIGHT = CHART_CARD_HEIGHT;
// The word is centered on the card, across the whole stage
const WORD_BAND_HEIGHT = 132;

// The scene's own beats leave a moment after the hand-off from the previous page
const TIMELINE_SHIFT = 0.15;
const SLIDE_AT = 1 + TIMELINE_SHIFT;
const SLIDE_DURATION = 3.5;
const TOUCH_AT = SLIDE_AT + SLIDE_DURATION;
const TIP_SHOW_AT = 0.85 + TIMELINE_SHIFT;
const GRAY_AT = TOUCH_AT + 0.1;
const GRAY_DURATION = 0.8;
const ZOOM_DURATION = 2.5;
const WORD_AT = TOUCH_AT + 0.55;
const WORD_DURATION = 0.5;
// The ticker follows the tip at every third point of the slide
const PRICE_SAMPLE_STEP = 3;
// Lands the ticker on the liquidation price exactly at the touch
const LAST_PRICE_ADVANCE = 0.004;

// The history before the entry, every third point of the intro's, ending at the entry price
const ENTRY_HISTORY = HISTORY_PRICES
  .filter((_, i) => i % 3 === 0)
  .map((price, i, prices) => (price * NOW_PRICE) / prices[prices.length - 1]);
const SCALE = createChartScale(
  GROUP_WIDTH,
  PLOT_HEIGHT,
  ENTRY_HISTORY.length + LIQUIDATION_PRICES.length - 2,
  [
    LIQUIDATION_PRICE - (NOW_PRICE - LIQUIDATION_PRICE) * 0.12,
    Math.max(...ENTRY_HISTORY, ...LIQUIDATION_PRICES) + (NOW_PRICE - LIQUIDATION_PRICE) * 0.08,
  ],
);
const HISTORY_POINTS = toChartPoints(SCALE, ENTRY_HISTORY, 0);
const ENTRY_POINT = HISTORY_POINTS[HISTORY_POINTS.length - 1];
const SLIDE_POINTS = toChartPoints(SCALE, LIQUIDATION_PRICES, ENTRY_HISTORY.length - 1);
const SLIDE_TIMES = getDrawTimes(SLIDE_POINTS, SLIDE_AT, SLIDE_DURATION);
const LIQUIDATION_Y = SCALE.y(LIQUIDATION_PRICE);
const PRICE_INDICES = sampleIndices(LIQUIDATION_PRICES.length, PRICE_SAMPLE_STEP);
const PRICE_STATES = PRICE_INDICES.map((i) => ({ text: formatUsd(LIQUIDATION_PRICES[i], true) }));
const PRICE_TIMES = PRICE_INDICES.slice(1).map((i, k, indices) => (
  SLIDE_TIMES[i] - (k === indices.length - 1 ? LAST_PRICE_ADVANCE : 0)
));
const RIDE_STOPS = buildRideStops(SLIDE_POINTS, SLIDE_TIMES);

export const LIQUIDATION_LAST_FILTER = 'grayscale(1) brightness(0.72)';
/** The background and the card go gray and darker after the touch, as in the GTA "wasted" screen */
export const LIQUIDATION_GRAY_STOPS: MotionStop[] = [
  [0, { filter: 'grayscale(0) brightness(1)' }],
  [GRAY_AT, { filter: 'grayscale(0) brightness(1)' }, EASE_OUT],
  [GRAY_AT + GRAY_DURATION, { filter: LIQUIDATION_LAST_FILTER }],
];
/** The card's zoom at the end, about the center of the group, which the next page's card takes over */
export const LIQUIDATION_LAST_ZOOM = 1.04;
const ZOOM_STOPS: MotionStop[] = [
  [0, { transform: 'scale(1)' }],
  [GRAY_AT, { transform: 'scale(1)' }, EASE_OUT],
  [GRAY_AT + ZOOM_DURATION, { transform: `scale(${LIQUIDATION_LAST_ZOOM})` }],
];
const WORD_EXIT_STOPS: MotionStop[] = [
  [0, { transform: 'scale(1)' }, SHARED_EASE_OUT],
  [HANDOFF_EXIT_DURATION, { transform: 'scale(1.06)' }],
];
const WORD_STOPS: MotionStop[] = [
  [0, { opacity: 0, transform: 'scale(1.3)' }],
  [WORD_AT, { opacity: 0, transform: 'scale(1.3)' }, EASE_OUT],
  [WORD_AT + WORD_DURATION, { opacity: 1, transform: 'scale(1)' }],
];

function LiquidationScene({
  motion, handoff, isFrozen, exitMotion,
}: SceneProps) {
  const lang = useLang();
  const gradientId = useUniqueId('perps-story-liquidation-');

  return (
    <>
      <StoryGroup motion={motion} height={LIQUIDATION_GROUP_HEIGHT} noEntrance={Boolean(handoff)}>
        <div ref={motion(LIQUIDATION_GRAY_STOPS)} className={styles.layer}>
          <div ref={motion(ZOOM_STOPS)} className={styles.layer}>
            <ChartCard
              plotHeight={PLOT_HEIGHT}
              label={lang('Price')}
              price={<Ticker motion={motion} states={PRICE_STATES} times={PRICE_TIMES} lineHeight={28} />}
              layers={renderLayers()}
              overlays={renderOverlays()}
              isBare={isFrozen}
              isUnlikeSource
              morph={handoff?.fromCard && {
                motion,
                getFrom: () => mapShapeToStage(handoff.fromCard!, handoff.getStageShift()),
              }}
              contentRef={handoff ? motion(buildContentInStops()) : undefined}
            />
          </div>
        </div>
      </StoryGroup>
      <div
        className={styles.liquidatedWord}
        style={`top: ${LIQUIDATION_GROUP_HEIGHT / 2 - WORD_BAND_HEIGHT / 2}px`}
      >
        <div ref={isFrozen ? exitMotion?.(WORD_EXIT_STOPS) : undefined}>
          <div ref={motion(WORD_STOPS)}>
            <img src={lang.code ? LIQUIDATED_ART_URLS[lang.code] : enUrl} alt="" className={styles.liquidatedArt} />
          </div>
        </div>
      </div>
    </>
  );

  function renderLayers() {
    return (
      <>
        <PlotLayer motion={motion} height={PLOT_HEIGHT}>
          {renderLevel(ENTRY_POINT[1], COLOR_GRAY_3)}
          {renderLevel(LIQUIDATION_Y, COLOR_RED)}
          <g opacity="0.4">
            <ChartSeries points={HISTORY_POINTS} color={COLOR_ACCENT} plotHeight={PLOT_HEIGHT} />
          </g>
        </PlotLayer>
        <PlotLayer
          motion={motion}
          height={PLOT_HEIGHT}
          reveal={{
            x0: ENTRY_POINT[0],
            x1: SLIDE_POINTS[SLIDE_POINTS.length - 1][0],
            start: SLIDE_AT,
            duration: SLIDE_DURATION,
            easing: DRAW_EASING,
          }}
        >
          <ChartSeries
            points={SLIDE_POINTS}
            color={COLOR_RED}
            plotHeight={PLOT_HEIGHT}
            gradientId={gradientId}
          />
        </PlotLayer>
        <PlotLayer motion={motion} height={PLOT_HEIGHT}>
          <ChartTip
            motion={motion}
            point={SLIDE_POINTS[SLIDE_POINTS.length - 1]}
            color={COLOR_RED}
            rideStops={RIDE_STOPS}
            showAt={TIP_SHOW_AT}
            haloTimes={[TOUCH_AT]}
          />
        </PlotLayer>
      </>
    );
  }

  function renderOverlays() {
    // The price only falls, so both labels sit above their lines
    return (
      <>
        <span className={buildClassName(styles.levelLabel, styles.entryLabel)} style={`top: ${ENTRY_POINT[1] - 20}px`}>
          {lang('$perps_chart_entry')}
        </span>
        <span
          className={buildClassName(styles.levelLabel, styles.liquidationLabel)}
          style={`top: ${LIQUIDATION_Y - 20}px`}
        >
          {lang('Liquidation')}
        </span>
        <EntryDisc point={ENTRY_POINT} color={COLOR_RED} />
      </>
    );
  }
}

export default memo(LiquidationScene);

function renderLevel(y: number, color: string) {
  return (
    <line x1="0" y1={y} x2={SCALE.lineEnd} y2={y} stroke={color} stroke-width="1" stroke-dasharray="4 4" />
  );
}
