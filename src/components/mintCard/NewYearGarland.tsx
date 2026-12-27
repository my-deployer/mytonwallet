import React, { memo, useEffect, useRef } from '../../lib/teact/teact';

import type { CardController } from '../../util/card/types';
import type { GarlandFeedback } from './helpers/GarlandSimulation';

import { getIsInBackground } from '../../util/backgroundMode';
import buildClassName from '../../util/buildClassName';
import { vibrate } from '../../util/haptics';
import { isGarlandLensSupported } from './helpers/garlandLens';

import useBackgroundMode from '../../hooks/useBackgroundMode';
import useElementVisibility from '../../hooks/useElementVisibility';
import useFlag from '../../hooks/useFlag';
import useIsMotionDisabled from '../../hooks/useIsMotionDisabled';
import useLastCallback from '../../hooks/useLastCallback';
import useGarlandCanvas from './hooks/useGarlandCanvas';
import useGarlandLoop from './hooks/useGarlandLoop';
import useGarlandPointer from './hooks/useGarlandPointer';
import useGarlandSensors from './hooks/useGarlandSensors';

import GarlandSimulation from './helpers/GarlandSimulation';

import styles from './NewYearGarland.module.scss';

export interface NewYearGarlandProps {
  animationLevel: number;
  isPaused?: boolean;
  isLightCard?: boolean;
  isMenuOpen?: boolean;
  controller: CardController;
}

const VISIBILITY_ROOT_MARGIN = '0px';
const VISIBILITY_THRESHOLD = [0];

function NewYearGarland({
  animationLevel, isPaused, isLightCard, isMenuOpen, controller,
}: NewYearGarlandProps) {
  const rootRef = useRef<HTMLDivElement>();
  const canvasRef = useRef<HTMLCanvasElement>();
  const lightCanvasRef = useRef<HTMLCanvasElement>();
  const lensRef = useRef<HTMLDivElement>();
  const simulationRef = useRef<GarlandSimulation>();
  const isMotionDisabled = useIsMotionDisabled(animationLevel);
  const isStill = isMotionDisabled || Boolean(isPaused);
  const [isInBackground, markInBackground, unmarkInBackground] = useFlag(getIsInBackground());

  simulationRef.current ??= createSimulation(isMotionDisabled);
  const simulation = simulationRef.current;

  const { view, draw, isReady } = useGarlandCanvas({
    rootRef,
    canvasRef,
    lightCanvasRef,
    lensRef,
    simulation,
    isLightCard,
    hasLens: !isStill && isGarlandLensSupported(),
  });

  const isInteractive = isReady && !isStill;

  const { isVisible } = useElementVisibility({
    rootMargin: VISIBILITY_ROOT_MARGIN,
    threshold: VISIBILITY_THRESHOLD,
    targetRef: rootRef,
    isDisabled: !isInteractive,
  });

  useBackgroundMode(markInBackground, unmarkInBackground);
  const isShown = isVisible && !isInBackground;

  const wake = useGarlandLoop({
    simulation, view, controller, isStill: !isInteractive, isVisible: isShown, draw,
  });

  useGarlandPointer({
    rootRef, simulation, isDisabled: !isInteractive || Boolean(isMenuOpen), onInput: wake,
  });

  useGarlandSensors({ simulation, isDisabled: !isInteractive || !isShown, onChange: wake });

  useEffect(() => {
    if (isMotionDisabled) simulation.lightUp();
  }, [isMotionDisabled, simulation]);

  const handleKeyDown = useLastCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!isInteractive || (e.key !== 'Enter' && e.key !== ' ')) return;

    e.preventDefault();
    simulation.switchToNextMode();
    wake();
  });

  return (
    <div ref={rootRef} className={styles.garland} role="button" tabIndex={0} onKeyDown={handleKeyDown}>
      <div ref={lensRef} className={styles.lens} aria-hidden />
      <canvas ref={canvasRef} className={buildClassName(styles.canvas, isReady && styles.ready)} aria-hidden />
      <canvas
        ref={lightCanvasRef}
        className={buildClassName(
          styles.canvas, styles.light, isReady && styles.ready, isLightCard && styles.lightOnLightCard,
        )}
        aria-hidden
      />
    </div>
  );
}

export default memo(NewYearGarland);

function createSimulation(isMotionDisabled: boolean) {
  const simulation = new GarlandSimulation();
  simulation.onFeedback = handleFeedback;
  if (!isMotionDisabled) simulation.startSweep();

  return simulation;
}

function handleFeedback(kind: GarlandFeedback) {
  if (kind !== 'clink') vibrate();
}
