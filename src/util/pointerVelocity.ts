const VELOCITY_WINDOW_MS = 100;

interface PointerSample {
  x: number;
  time: number;
}

export type PointerVelocityTracker = ReturnType<typeof createPointerVelocityTracker>;

/**
 * Follows the horizontal velocity of a pointer over its last moves, in pixels per millisecond. A pointer that rests
 * before the release has zero release velocity.
 */
export function createPointerVelocityTracker(x: number) {
  const samples: PointerSample[] = [{ x, time: Date.now() }];

  function getVelocity() {
    const first = samples[0];
    const last = samples[samples.length - 1];

    return last.time > first.time ? (last.x - first.x) / (last.time - first.time) : 0;
  }

  return {
    addSample(sampleX: number) {
      const now = Date.now();
      samples.push({ x: sampleX, time: now });

      while (samples.length > 1 && samples[0].time < now - VELOCITY_WINDOW_MS) {
        samples.shift();
      }
    },
    getVelocity,
    getReleaseVelocity() {
      return Date.now() - samples[samples.length - 1].time < VELOCITY_WINDOW_MS ? getVelocity() : 0;
    },
  };
}
