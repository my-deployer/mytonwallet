export type Point = [number, number];

export function spring(
  value: number[] | Float32Array,
  velocity: number[] | Float32Array,
  target: ArrayLike<number>,
  rate: number,
  dt: number,
) {
  // Exact step of a critically damped spring, so the frame rate does not change the path
  const decay = Math.exp(-rate * dt);

  for (let i = 0; i < value.length; i++) {
    const offset = value[i] - target[i];
    const term = velocity[i] + rate * offset;
    value[i] = target[i] + (offset + term * dt) * decay;
    velocity[i] = (velocity[i] - rate * term * dt) * decay;
  }
}
