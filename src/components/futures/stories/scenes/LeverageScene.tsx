import React, {
  memo, useEffect, useLayoutEffect, useRef, useState,
} from '../../../../lib/teact/teact';

import type { GlassLook, GlassShape, SceneProps } from './StoryParts';

import { requestMeasure } from '../../../../lib/fasterdom/fasterdom';
import { animate } from '../../../../util/animation';
import buildClassName from '../../../../util/buildClassName';
import { vibrate } from '../../../../util/haptics';
import { clamp } from '../../../../util/math';
import { formatLeverage } from '../../helpers/formatPerps';
import { leverageToPosition, positionToLeverage } from '../../helpers/leverageScale';
import buildSquirclePath from '../helpers/squirclePath';
import { drawEase } from '../helpers/storyMotion';

import useLang from '../../../../hooks/useLang';
import useLastCallback from '../../../../hooks/useLastCallback';

import RangeSlider from '../../../ui/RangeSlider';
import {
  buildContentInStops, CARD_RADIUS, formatUsd, GlassSurface, GROUP_WIDTH, mapShapeToStage, StoryGroup,
} from './StoryParts';

import styles from './Scene.module.scss';

// The panel holds the leverage control of the order form at its real size
const PANEL_PADDING = 12;
const PANEL_RADIUS = CARD_RADIUS + PANEL_PADDING;
const PANEL_LOOK: GlassLook = {
  background: 'rgba(255, 255, 255, 0.78)',
  backdrop: 'blur(30px) saturate(1.6)',
  shadow: [[0, 1, 3, 0, 'rgba(0, 0, 0, 0.1)'], [0, 18, 40, -14, 'rgba(0, 0, 0, 0.38)']],
  hasRim: false,
};
const VALUE_TOP = 54;
const VALUE_HEIGHT = 60;
const VALUE_WIDTH = 92;
const VALUE_RADIUS = 16;
// The slider's row of Min, the value and Max, and the track under it, as `RangeSlider` lays them out
const SLIDER_ROW_HEIGHT = 56;
const SLIDER_TRACK_HEIGHT = 44;
const SLIDER_TOP = VALUE_TOP + (VALUE_HEIGHT - SLIDER_ROW_HEIGHT) / 2;
export const DEFAULT_LEVERAGE = 5;
const MAX_LEVERAGE = 40;
// The order form's slider of a 40x market: its stops and where they stand on the track
const LEVERAGE_SCALE = { stops: [1, 2, 5, 10, 20, 40], positions: [0, 0.06, 0.353, 0.647, 0.94, 1] };
const TARGET_POSITION = leverageToPosition(LEVERAGE_SCALE, DEFAULT_LEVERAGE);
const MARGIN_USD = 10;
const METRICS_TOP = SLIDER_TOP + SLIDER_ROW_HEIGHT + SLIDER_TRACK_HEIGHT + 16;
const METRIC_ROW_HEIGHT = 48;
const METRICS_WIDTH = GROUP_WIDTH - 2 * PANEL_PADDING;
export const LEVERAGE_GROUP_HEIGHT = METRICS_TOP + 2 * METRIC_ROW_HEIGHT + PANEL_PADDING;
/** The panel, as the next page's card takes it over */
export const LEVERAGE_PANEL_SHAPE: GlassShape = {
  x: 0, y: 0, width: GROUP_WIDTH, height: LEVERAGE_GROUP_HEIGHT, radius: PANEL_RADIUS, look: PANEL_LOOK,
};

// The scene's own beats leave a moment after the hand-off from the previous page
const TIMELINE_SHIFT = 0.3;
const DRAG_AT = 0.9 + TIMELINE_SHIFT;
const DRAG_DURATION = 2.2;
// The keys that move the slider or press a button
const CONTROL_KEYS = new Set([
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Enter', ' ',
]);

/**
 * The order form's leverage slider. Until the user takes it, the story sets its value along its own timeline; the user's
 * first touch or key on it leaves the value to the user until the page is left. The page pauses only while the user
 * holds the slider or Min or Max.
 */
function LeverageScene({
  motion, handoff, isFrozen, frozenLeverage, controls, getTime,
}: SceneProps) {
  const lang = useLang();
  const sliderRef = useRef<HTMLDivElement>();
  const canUse = Boolean(controls) && !isFrozen;
  const isTaken = canUse && controls.isTaken;
  // Ends the hold of the slider that a pointer is pressing
  const releaseRef = useRef<NoneToVoidFunction>();
  // A frozen page stands where it ended: at the user's leverage, or at the script's
  const endPosition = frozenLeverage !== undefined
    ? leverageToPosition(LEVERAGE_SCALE, frozenLeverage)
    : TARGET_POSITION;
  const [scriptPosition, setScriptPosition] = useState(isFrozen ? endPosition : 0);
  const position = isTaken ? leverageToPosition(LEVERAGE_SCALE, controls.leverage) : scriptPosition;
  const leverage = isTaken ? controls.leverage : positionToLeverage(LEVERAGE_SCALE, scriptPosition);

  // The story drags the slider to 5x on its timeline, which pauses with the story
  useEffect(() => {
    if (!getTime || isTaken || isFrozen) return undefined;

    let isActive = true;
    let lastPosition: number | undefined;
    animate(() => {
      if (!isActive) return false;

      const time = getTime();
      const nextPosition = TARGET_POSITION * drawEase(clamp((time - DRAG_AT) / DRAG_DURATION, 0, 1));
      if (nextPosition !== lastPosition) {
        lastPosition = nextPosition;
        setScriptPosition(nextPosition);
      }

      return time < DRAG_AT + DRAG_DURATION;
    }, requestMeasure);

    return () => {
      isActive = false;
    };
  }, [getTime, isFrozen, isTaken]);

  // A story that hands over to the next page shows the slider as it ended, and takes no input
  useLayoutEffect(() => {
    sliderRef.current!.inert = !canUse;
  }, [canUse]);

  // The user takes the slider where it stands, so a slider the story is still moving keeps the leverage it shows
  const takeSlider = useLastCallback(() => {
    if (!controls || isTaken) return;

    controls.onLeverageChange(leverage);
    controls.onTake();
  });

  const setLeverage = useLastCallback((nextLeverage: number) => {
    takeSlider();
    if (nextLeverage === controls!.leverage && isTaken) return;

    // Each step of the leverage gives a tick, as on the order form
    vibrate();
    controls!.onLeverageChange(nextLeverage);
  });

  const handleSliderChange = useLastCallback((nextPosition: number) => {
    setLeverage(positionToLeverage(LEVERAGE_SCALE, nextPosition));
  });

  const handleMinClick = useLastCallback(() => setLeverage(1));
  const handleMaxClick = useLastCallback(() => setLeverage(MAX_LEVERAGE));

  const releaseSlider = useLastCallback(() => {
    controls?.onRelease();
  });

  // Pressing the slider or Min or Max takes the slider and pauses the page until the pointer lifts
  const handlePointerDown = useLastCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!controls || !(e.target as HTMLElement).closest('button, input')) return;

    takeSlider();
    controls.onHold();
    releaseRef.current?.();
    const release = () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      releaseRef.current = undefined;
      releaseSlider();
    };
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    releaseRef.current = release;
  });

  useEffect(() => () => releaseRef.current?.(), []);

  // A key takes the slider without pausing the page
  const handleKeyDown = useLastCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (CONTROL_KEYS.has(e.key)) takeSlider();
  });

  return (
    <StoryGroup motion={motion} height={LEVERAGE_GROUP_HEIGHT} noEntrance={Boolean(handoff)}>
      <GlassSurface
        x={0}
        y={0}
        width={GROUP_WIDTH}
        height={LEVERAGE_GROUP_HEIGHT}
        radius={PANEL_RADIUS}
        look={PANEL_LOOK}
        isBare={isFrozen}
        part="card"
        isUnlikeSource
        morph={handoff?.fromCard && {
          motion,
          getFrom: () => mapShapeToStage(handoff.fromCard!, handoff.getStageShift()),
        }}
      />
      {/* The panel's controls lie beside it rather than in it, so they go along with it as it turns into the banner */}
      <div ref={handoff ? motion(buildContentInStops()) : undefined} className={styles.layer} data-story-follows-card>
        {/* Once the user has taken the slider, a tap that misses it on the panel does not leave the page */}
        {isTaken && <div className={buildClassName(styles.layer, styles.touchCatcher)} />}
        <div className={styles.leverageTitle} aria-hidden>{lang('Leverage')}</div>
        <div
          ref={sliderRef}
          className={styles.leverageSlider}
          style={`top: ${SLIDER_TOP}px`}
          onPointerDown={handlePointerDown}
          onKeyDown={handleKeyDown}
        >
          <RangeSlider
            position={position}
            tickPositions={LEVERAGE_SCALE.positions}
            ariaLabel={lang('Leverage')}
            ariaValueText={formatLeverage(leverage)}
            onChange={handleSliderChange}
            onMinClick={handleMinClick}
            onMaxClick={handleMaxClick}
          >
            <div
              className={styles.leverageValueField}
              style={`clip-path: path('${buildSquirclePath(VALUE_WIDTH, VALUE_HEIGHT, VALUE_RADIUS)}')`}
              aria-hidden
            >
              <span className={buildClassName(styles.leverageValue, 'rounded-font')}>
                {leverage}
                <span className={styles.leverageSuffix}>x</span>
              </span>
            </div>
          </RangeSlider>
        </div>
        <GlassSurface x={PANEL_PADDING} y={METRICS_TOP} width={METRICS_WIDTH} height={2 * METRIC_ROW_HEIGHT}>
          <div className={styles.metricRow}>
            <span className={styles.metricLabel}>{lang('Amount')}</span>
            <span className={styles.metricValue}>{formatUsd(MARGIN_USD, true)}</span>
            <div className={styles.metricSeparator} />
          </div>
          <div className={styles.metricRow} style={`top: ${METRIC_ROW_HEIGHT}px`}>
            <span className={styles.metricLabel}>{lang('Position Size')}</span>
            <span className={styles.metricValue}>{formatUsd(MARGIN_USD * leverage, true)}</span>
          </div>
        </GlassSurface>
      </div>
    </StoryGroup>
  );
}

export default memo(LeverageScene);
