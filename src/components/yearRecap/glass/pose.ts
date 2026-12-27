import type { Quaternion, Vec3 } from './math';

import {
  add3, createRotation, multiplyRotations, rotate, scale3,
} from './math';

interface PoseOptions {
  /** In degrees, turns the right side away */
  yaw?: number;
  /** In degrees, tips the top toward the viewer */
  pitch?: number;
  /** In degrees, turns counter-clockwise on the screen */
  roll?: number;
  scale?: number;
}

const DEGREE = Math.PI / 180;

/** Where a thing stands, how it is turned and how large it is */
export class GlassPose {
  constructor(readonly position: Vec3, readonly rotation: Quaternion, readonly scale: number) {}

  /** A pose given in this one's own space, moved into the space this one is in */
  place(pose: GlassPose) {
    return new GlassPose(
      this.transform(pose.position), multiplyRotations(this.rotation, pose.rotation), this.scale * pose.scale,
    );
  }

  transform(point: Vec3): Vec3 {
    return add3(this.position, rotate(this.rotation, scale3(point, this.scale)));
  }

  /** Column by column */
  writeMatrix(target: Float32Array, offset: number) {
    const { rotation: [x, y, z, w], scale, position } = this;

    target[offset] = (1 - 2 * (y * y + z * z)) * scale;
    target[offset + 1] = 2 * (x * y + z * w) * scale;
    target[offset + 2] = 2 * (x * z - y * w) * scale;
    target[offset + 3] = 0;
    target[offset + 4] = 2 * (x * y - z * w) * scale;
    target[offset + 5] = (1 - 2 * (x * x + z * z)) * scale;
    target[offset + 6] = 2 * (y * z + x * w) * scale;
    target[offset + 7] = 0;
    target[offset + 8] = 2 * (x * z + y * w) * scale;
    target[offset + 9] = 2 * (y * z - x * w) * scale;
    target[offset + 10] = (1 - 2 * (x * x + y * y)) * scale;
    target[offset + 11] = 0;
    target[offset + 12] = position[0];
    target[offset + 13] = position[1];
    target[offset + 14] = position[2];
    target[offset + 15] = 1;
  }
}

export function createPose(position: Vec3 = [0, 0, 0], {
  yaw = 0, pitch = 0, roll = 0, scale = 1,
}: PoseOptions = {}) {
  const rotation = multiplyRotations(
    multiplyRotations(createRotation(roll * DEGREE, [0, 0, 1]), createRotation(pitch * DEGREE, [1, 0, 0])),
    createRotation(yaw * DEGREE, [0, 1, 0]),
  );

  return new GlassPose(position, rotation, scale);
}
