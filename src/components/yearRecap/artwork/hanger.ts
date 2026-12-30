import type { GlassBody } from '../glass/frame';
import type { Vec2 } from '../glass/math';
import type { GlassMesh } from '../glass/mesh';
import type { GlassPose } from '../glass/pose';

import { smoothstep } from '../glass/math';
import { createRing, createSculpture, smoothCurve } from '../glass/mesh';
import { createPose } from '../glass/pose';
import { SURFACES, TINTS } from '../glass/surfaces';

/** The outline of an ornament's cap with a flared rim, for a radius of 1 */
const CAP_PROFILE: Vec2[] = [
  [0, 0], [0.7, 0], [1, 0.6], [1, 0.72], [0.86, 0.8], [0.84, 1.2], [0.76, 1.36], [0.5, 1.42], [0, 1.44],
];
const CAP_FLUTES = 12;

interface HangerParts {
  cap: GlassMesh;
  eyelet: GlassMesh;
}

export async function makeHangerParts(): Promise<HangerParts> {
  return {
    cap: await createSculpture(smoothCurve(CAP_PROFILE, 4), ([radius, height], angle) => (
      [radius * (1 + 0.06 * smoothstep(0.6, 0.9, radius) * Math.cos(CAP_FLUTES * angle)), height]
    )),
    eyelet: createRing(0.36, 0.36),
  };
}

/** The brass cap and the eyelet that ornaments hang by */
export function createHanger({ cap, eyelet }: HangerParts) {
  function placePart(mesh: GlassMesh, pose: GlassPose, height: number, radius: number): GlassBody {
    return {
      mesh, pose: pose.place(createPose([0, height, 0], { scale: radius })), tint: TINTS.brass, surface: SURFACES.brass,
    };
  }

  return {
    /** The cap of an ornament at `pose`, standing at `height` over its middle */
    placeCap: (pose: GlassPose, height: number, radius: number) => placePart(cap, pose, height, radius),
    /** The eyelet of an ornament at `pose`, its middle at `height` over the ornament's */
    placeEyelet: (pose: GlassPose, height: number, radius: number) => placePart(eyelet, pose, height, radius),
  };
}
