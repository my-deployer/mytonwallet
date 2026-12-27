import { useEffect } from '../../../lib/teact/teact';

import type GarlandSimulation from '../helpers/GarlandSimulation';

import { clamp } from '../../../util/math';

interface OwnProps {
  simulation: GarlandSimulation;
  isDisabled: boolean;
  onChange: NoneToVoidFunction;
}

const MAX_BETA = 130;
const MIN_BETA = -10;
const ORIENTATION_DEAD_ZONE = 1;
const DEGREES_TO_RADIANS = Math.PI / 180;

export default function useGarlandSensors({ simulation, isDisabled, onChange }: OwnProps) {
  useEffect(() => {
    if (isDisabled || !getHasSensors()) return undefined;

    let appliedBeta = NaN;
    let appliedGamma = NaN;

    function handleOrientation(e: DeviceOrientationEvent) {
      if (typeof e.beta !== 'number' || typeof e.gamma !== 'number') return;

      const isWithinDeadZone = Math.abs(e.beta - appliedBeta) < ORIENTATION_DEAD_ZONE
        && Math.abs(e.gamma - appliedGamma) < ORIENTATION_DEAD_ZONE;
      if (isWithinDeadZone) return;

      appliedBeta = e.beta;
      appliedGamma = e.gamma;
      const beta = clamp(e.beta, MIN_BETA, MAX_BETA) * DEGREES_TO_RADIANS;
      const gamma = e.gamma * DEGREES_TO_RADIANS;
      const betaCosine = Math.cos(beta);
      const [x, y] = rotateToScreen(Math.sin(gamma) * betaCosine, Math.sin(beta));
      simulation.setGravity(x, y, -Math.cos(gamma) * betaCosine);
      if (!simulation.isAtRest()) onChange();
    }

    function handleMotion(e: DeviceMotionEvent) {
      const { acceleration } = e;
      if (typeof acceleration?.x !== 'number' || typeof acceleration.y !== 'number') return;

      const [x, y] = rotateToScreen(acceleration.x, -acceleration.y);
      simulation.setAcceleration(x, y);
      if (!simulation.isAtRest()) onChange();
    }

    window.addEventListener('deviceorientation', handleOrientation);
    window.addEventListener('devicemotion', handleMotion);

    return () => {
      window.removeEventListener('deviceorientation', handleOrientation);
      window.removeEventListener('devicemotion', handleMotion);
    };
  }, [isDisabled, onChange, simulation]);
}

function getHasSensors() {
  return 'DeviceOrientationEvent' in window
    && typeof (DeviceOrientationEvent as { requestPermission?: unknown }).requestPermission !== 'function';
}

function rotateToScreen(x: number, y: number) {
  const angle = (screen.orientation?.angle ?? 0) * DEGREES_TO_RADIANS;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);

  return [x * cosine + y * sine, -x * sine + y * cosine];
}
