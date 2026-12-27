import type { GlassFrame } from './frame';
import type { Vec2, Vec3 } from './math';

import {
  createRotation, invertRotation, multiplyRotations, rotate, subtract3,
} from './math';
import { GlassPose } from './pose';

/** The middle of an artwork, which it tips around toward the viewer and away */
const TIP_CENTER: Vec3 = [0, 40, 0];

/**
 * Adds a scene to the frame, turned as far as the user has turned it. Aside, it goes around the way up of the `ground`
 * it stands on, so that a tree or a candle stays upright there.
 */
export function addTurned(frame: GlassFrame, scene: GlassFrame, [aside, down]: Vec2, ground: GlassPose) {
  if (!aside && !down) {
    frame.addScene(scene);
    return;
  }

  const spin = createTurnAround(ground.position, multiplyRotations(
    multiplyRotations(ground.rotation, createRotation(aside, [0, 1, 0])), invertRotation(ground.rotation),
  ));
  frame.addScene(scene, createTurnAround(TIP_CENTER, createRotation(down, [1, 0, 0])).place(spin));
}

function createTurnAround(center: Vec3, rotation: GlassPose['rotation']) {
  return new GlassPose(subtract3(center, rotate(rotation, center)), rotation, 1);
}
