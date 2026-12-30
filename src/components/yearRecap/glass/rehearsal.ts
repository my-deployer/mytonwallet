import type { Stage } from './renderer';

import { GlassFrame } from './frame';
import { buildMesh } from './mesh';
import { createPose } from './pose';
import { SURFACES, TINTS } from './surfaces';

export const REHEARSAL_STAGE: Stage = {
  width: 1, height: 1, originX: 0, originY: 0, haloHeight: 0, copyScale: 1, contentAlpha: 1,
};

/**
 * Frames with nothing to see that together have an item of every kind. The driver finishes a program only as it is
 * first drawn with, which takes longer than a frame, so each of them brings only a few new ones.
 */
export function createRehearsals() {
  const pose = createPose();
  const mesh = buildMesh(new Float32Array(18), new Uint32Array([0, 1, 2]));
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const bodies = [SURFACES.lacquer, SURFACES.clear, SURFACES.needles].map((surface) => ({
    mesh, pose, tint: TINTS.blue, surface,
  }));

  return [
    createFrame(() => undefined),
    ...bodies.map((body) => createFrame((frame) => frame.addBodies(body))),
    createFrame((frame) => frame.addFigures({
      text: { glyphs: [{ shape: { canvas, em: 1 }, rect: [0, 0, 0, 0], opacity: 0 }], width: 0, height: 0 }, pose,
    })),
    createFrame((frame) => {
      frame.addLights({ kind: 'dot', position: [0, 0, 0], size: 0 });
      frame.addLine({ points: [[0, 0, 0], [1, 0, 0]], width: 0, glow: 0, opacity: 0 });
    }),
  ];
}

function createFrame(fill: (frame: GlassFrame) => void) {
  const frame = new GlassFrame();
  fill(frame);

  return frame;
}
