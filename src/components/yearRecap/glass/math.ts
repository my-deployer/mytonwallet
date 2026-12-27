export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
/** The vector part and then the real one */
export type Quaternion = [number, number, number, number];

export function add2(a: Vec2, b: Vec2): Vec2 {
  return [a[0] + b[0], a[1] + b[1]];
}

export function subtract2(a: Vec2, b: Vec2): Vec2 {
  return [a[0] - b[0], a[1] - b[1]];
}

export function scale2(a: Vec2, factor: number): Vec2 {
  return [a[0] * factor, a[1] * factor];
}

export function dot2(a: Vec2, b: Vec2) {
  return a[0] * b[0] + a[1] * b[1];
}

export function getLength2(a: Vec2) {
  return Math.sqrt(a[0] * a[0] + a[1] * a[1]);
}

export function normalize2(a: Vec2): Vec2 {
  return scale2(a, 1 / getLength2(a));
}

export function mix2(a: Vec2, b: Vec2, share: number): Vec2 {
  return [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share];
}

export function getDistance2(a: Vec2, b: Vec2) {
  return getLength2(subtract2(a, b));
}

export function add3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function subtract3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function scale3(a: Vec3, factor: number): Vec3 {
  return [a[0] * factor, a[1] * factor, a[2] * factor];
}

/** `a` and `b` taken `factor` times */
export function addScaled3(a: Vec3, b: Vec3, factor: number): Vec3 {
  return [a[0] + b[0] * factor, a[1] + b[1] * factor, a[2] + b[2] * factor];
}

export function dot3(a: Vec3, b: Vec3) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function getLength3(a: Vec3) {
  return Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
}

export function normalize3(a: Vec3): Vec3 {
  return scale3(a, 1 / getLength3(a));
}

export function mix3(a: Vec3, b: Vec3, share: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share, a[2] + (b[2] - a[2]) * share];
}

export function getDistance3(a: Vec3, b: Vec3) {
  return getLength3(subtract3(a, b));
}

export function mix(a: number, b: number, share: number) {
  return a + (b - a) * share;
}

export function clamp(value: number, low: number, high: number) {
  return Math.min(high, Math.max(low, value));
}

export function smoothstep(from: number, to: number, value: number) {
  const share = clamp((value - from) / (to - from), 0, 1);

  return share * share * (3 - 2 * share);
}

/** The absolute value of `size` with the sign of `sign`, where 0 counts as positive */
export function copySign(size: number, sign: number) {
  return sign < 0 || Object.is(sign, -0) ? -Math.abs(size) : Math.abs(size);
}

/** What is left of `value` after the nearest multiple of `period` */
export function getRemainder(value: number, period: number) {
  return value - period * Math.round(value / period);
}

export function getFraction(value: number) {
  return value - Math.floor(value);
}

export function createRotation(angle: number, axis: Vec3): Quaternion {
  const sine = Math.sin(angle / 2);

  return [axis[0] * sine, axis[1] * sine, axis[2] * sine, Math.cos(angle / 2)];
}

/** The shortest turn from one way to another, both of length 1 and not opposite */
export function createRotationBetween(from: Vec3, to: Vec3): Quaternion {
  const [x, y, z] = cross3(from, to);
  const w = 1 + dot3(from, to);
  const length = Math.hypot(x, y, z, w);

  return [x / length, y / length, z / length, w / length];
}

export function invertRotation([x, y, z, w]: Quaternion): Quaternion {
  return [-x, -y, -z, w];
}

/** Turns by `b` and then by `a` */
export function multiplyRotations(a: Quaternion, b: Quaternion): Quaternion {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;

  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function rotate(rotation: Quaternion, point: Vec3): Vec3 {
  const axis: Vec3 = [rotation[0], rotation[1], rotation[2]];
  const turned = scale3(cross3(axis, point), 2);

  return add3(addScaled3(point, turned, rotation[3]), cross3(axis, turned));
}

/** From `a` to `b` on the shorter way */
export function mixRotations(a: Quaternion, b: Quaternion, share: number): Quaternion {
  const product = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const side = product < 0 ? -1 : 1;
  const angle = Math.acos(Math.min(1, Math.abs(product)));
  const sine = Math.sin(angle);
  const from = sine < 1e-5 ? 1 - share : Math.sin((1 - share) * angle) / sine;
  const to = side * (sine < 1e-5 ? share : Math.sin(share * angle) / sine);

  return [
    a[0] * from + b[0] * to, a[1] * from + b[1] * to, a[2] * from + b[2] * to, a[3] * from + b[3] * to,
  ];
}
