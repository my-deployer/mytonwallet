import { useEffect, useRef } from '../../../lib/teact/teact';

import type { CardController } from '../../../util/card/types';
import type { GarlandView } from '../helpers/GarlandRenderer';
import type GarlandSimulation from '../helpers/GarlandSimulation';

import { requestMeasure, requestMutation } from '../../../lib/fasterdom/fasterdom';
import { animate } from '../../../util/animation';

import useLastCallback from '../../../hooks/useLastCallback';

import { GarlandMode } from '../helpers/GarlandSimulation';

interface OwnProps {
  simulation: GarlandSimulation;
  view: GarlandView;
  controller: CardController;
  isStill: boolean;
  isVisible: boolean;
  draw: NoneToVoidFunction;
}

const IDLE_FRAME_INTERVAL = 1000 / 30;
const STEADY_IDLE_FRAME_INTERVAL = 1000 / 15;

export default function useGarlandLoop({
  simulation, view, controller, isStill, isVisible, draw,
}: OwnProps) {
  const wakeRef = useRef<NoneToVoidFunction>();

  useEffect(() => {
    if (isStill) {
      view.tiltX = 0;
      view.tiltY = 0;
      requestMutation(draw);
      return undefined;
    }

    if (!isVisible) return undefined;

    let isActive = true;
    let isRunning = false;
    let isDrawQueued = false;
    let idleTimeout: number | undefined;
    let lastTime = 0;

    function handleCardMotion() {
      queueDraw();
      wake();
    }

    function tick() {
      if (!isActive) {
        isRunning = false;
        return false;
      }

      const now = performance.now();
      readTilt();
      simulation.setCardTilt(view.tiltX, view.tiltY);
      simulation.advance((now - lastTime) / 1000);
      lastTime = now;
      queueDraw();
      if (!simulation.isAtRest()) return true;

      isRunning = false;

      if (!simulation.areLightsStatic()) {
        const interval = simulation.mode === GarlandMode.Steady ? STEADY_IDLE_FRAME_INTERVAL : IDLE_FRAME_INTERVAL;
        idleTimeout = window.setTimeout(runFrames, interval);
      }

      return false;
    }

    function wake() {
      if (isRunning || !isActive) return;

      if (idleTimeout) {
        window.clearTimeout(idleTimeout);
      } else {
        lastTime = performance.now();
        simulation.centerStepPhase();
      }

      runFrames();
    }

    function runFrames() {
      idleTimeout = undefined;
      isRunning = true;
      animate(tick, requestMeasure);
    }

    function queueDraw() {
      if (isDrawQueued) return;

      isDrawQueued = true;
      requestMutation(drawQueued);
    }

    function drawQueued() {
      isDrawQueued = false;
      readTilt();
      draw();
    }

    function readTilt() {
      const press = controller.motion?.press;
      view.tiltX = press?.[0] ?? 0;
      view.tiltY = press?.[1] ?? 0;
    }

    controller.wakeDecoration = handleCardMotion;
    wakeRef.current = wake;
    wake();

    return () => {
      isActive = false;
      if (idleTimeout) window.clearTimeout(idleTimeout);
      wakeRef.current = undefined;
      if (controller.wakeDecoration === handleCardMotion) controller.wakeDecoration = undefined;
    };
  }, [controller, draw, isStill, isVisible, simulation, view]);

  return useLastCallback(() => wakeRef.current?.());
}
