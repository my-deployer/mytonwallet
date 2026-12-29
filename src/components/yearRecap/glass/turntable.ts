import {
  invertRotation, multiplyRotations, rotate, smoothstep, subtract3,
} from './math';
import { createPose, GlassPose } from './pose';

/** In degrees */
const TURN_ANGLE = 8;
/** How long it takes to turn to one side, to the other one and back */
const TURN_PERIOD = 6;
/** For how long the turns grow to the whole angle */
const TURN_GROWTH = 2;

/** How far an artwork that turns slowly to and fro is turned `time` seconds after its page has opened, in degrees */
export function getTurn(time: number) {
  return TURN_ANGLE * smoothstep(0, TURN_GROWTH, time) * Math.sin(2 * Math.PI * time / TURN_PERIOD);
}

/**
 * Turns a scene by `turn` degrees around the way up of the `ground` it stands on, so that a tree or a candle stays
 * upright there
 */
export function createTurnPose(ground: GlassPose, turn: number) {
  const rotation = multiplyRotations(
    multiplyRotations(ground.rotation, createPose([0, 0, 0], { yaw: turn }).rotation), invertRotation(ground.rotation),
  );

  return new GlassPose(subtract3(ground.position, rotate(rotation, ground.position)), rotation, 1);
}
