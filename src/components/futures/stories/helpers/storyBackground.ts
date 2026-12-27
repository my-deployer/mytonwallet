// The stories are drawn for a 402 × 874 screen, and the background stretches to the real one
export const SCREEN_WIDTH = 402;
export const SCREEN_HEIGHT = 874;

export type StoryPalette = 'blue' | 'green' | 'red' | 'navy';
export type PatternIconName = 'up' | 'down' | 'infinity' | 'times' | 'alert' | 'percent';

interface PatternIcon {
  name: PatternIconName;
  /** Center in the stage, whose top is the top of the scene's group */
  x: number;
  y: number;
  size: number;
  opacity: number;
}

interface FlowingIcon {
  name: PatternIconName;
  /** Center in the stage at the column's top end, where the icon's way starts */
  x: number;
  y: number;
  /** How far along its way the icon is when the stories open, in seconds */
  phase: number;
  isRising: boolean;
}

/** The two columns of icons flowing past the group, each icon along the same way, one after another */
export interface PatternFlow {
  icons: FlowingIcon[];
  /** The way down the column, which the left column takes backwards */
  keyframes: Keyframe[];
  duration: number;
}

// The color under the polygon mesh, which a closing window into a narrow button also turns to
export const BACKGROUND_COLORS: Record<StoryPalette, string> = {
  blue: '#1A74D2',
  green: '#25AE4C',
  red: '#EE3A2F',
  navy: '#0E1621',
};

// The colors of the corners of the polygon mesh: top left, top right, bottom right and bottom left
export const MESH_COLORS: Record<StoryPalette, [string, string, string, string]> = {
  blue: ['#2AAAF6', '#1A7FE0', '#2245C2', '#1868CC'],
  green: ['#5EE07A', '#34C759', '#12893C', '#189843'],
  red: ['#FF7A5E', '#FF3B30', '#D2231B', '#E02D26'],
  navy: ['#264676', '#0E1621', '#172036', '#111B2B'],
};

// The polygons of the Receive header artwork in its 402 × 360 frame, by mesh color
const RECEIVE_POLYGONS: { color: number; points: [number, number][] }[] = [
  { color: 0, points: [[0, -4.01], [275.46, -4.01], [223.46, 176.63], [0, 225]] },
  { color: 1, points: [[155.48, -7.57], [402, -7.57], [402, 160.61], [203.03, 208.51], [127.45, 176.05]] },
  { color: 2, points: [[178.54, 206.09], [402, 157.72], [402, 360], [126.54, 360]] },
  { color: 3, points: [[0, 223.45], [198.97, 175.54], [292.82, 208.01], [246.52, 360.45], [0, 360.45]] },
];
const RECEIVE_WIDTH = 402;
const RECEIVE_HEIGHT = 360;
// The mesh reaches past the screen edges, so its blur does not fade at them
const MESH_OVERSCAN = 140;

// One column of icons in the middle of each side margin, largest and strongest level with the middle of the group
const PATTERN_COLUMN_X = 20;
const PATTERN_PEAK_SIZE = 18;
const PATTERN_MIN_SIZE = 12;
const PATTERN_PEAK_OPACITY = 0.55;
const PATTERN_STEP = 58;
const PATTERN_REACH = 40;
// Past the reach of the still layout, a flowing icon fades out over one step
const PATTERN_FADE_LENGTH = PATTERN_STEP;
// The left column flows up and the right one down, this many pixels a second
const PATTERN_FLOW_SPEED = 12;

/** The mesh's polygons over a box, stretched `overscan` past each of its edges: the screen's box unless given */
export function buildMeshPolygons(width = SCREEN_WIDTH, height = SCREEN_HEIGHT, overscan = MESH_OVERSCAN) {
  const scaleX = (width + 2 * overscan) / RECEIVE_WIDTH;
  const scaleY = (height + 2 * overscan) / RECEIVE_HEIGHT;

  return RECEIVE_POLYGONS.map(({ color, points }) => ({
    color,
    points: points
      .map(([x, y]) => `${(x * scaleX - overscan).toFixed(1)},${(y * scaleY - overscan).toFixed(1)}`)
      .join(' '),
  }));
}

/** The icons beside a group of `groupHeight`, still, left icon first */
export function buildPatternIcons(groupHeight: number, names: PatternIconName[]) {
  const middle = groupHeight / 2;
  const reach = middle + PATTERN_REACH;
  const icons: PatternIcon[] = [];
  for (let k = -Math.floor(reach / PATTERN_STEP) - 1; k * PATTERN_STEP <= reach; k++) {
    const offset = k * PATTERN_STEP;
    const distance = Math.abs(offset) / reach;
    if (distance > 1) continue;

    const name = names[(((k + 1) % names.length) + names.length) % names.length];
    const size = Math.round(getPatternSize(distance));
    const opacity = Math.round(getPatternOpacity(distance) * 100) / 100;
    for (const x of [PATTERN_COLUMN_X, SCREEN_WIDTH - PATTERN_COLUMN_X]) {
      icons.push({
        name, x, y: middle + offset, size, opacity,
      });
    }
  }

  return icons;
}

/**
 * The icons beside a group of `groupHeight` flowing past it: each grows and strengthens as it nears the middle of the
 * group, as the still layout shows them, and fades out past its reach before it starts its way again at the other end
 */
export function buildPatternFlow(groupHeight: number, names: PatternIconName[]): PatternFlow {
  const middle = groupHeight / 2;
  const reach = middle + PATTERN_REACH;
  const fadeEnd = reach + PATTERN_FADE_LENGTH;
  // The column holds a whole number of icon sequences, so the icon that starts again continues the sequence
  const sequenceLength = PATTERN_STEP * names.length;
  const length = Math.ceil((2 * fadeEnd) / sequenceLength) * sequenceLength;
  const duration = length / PATTERN_FLOW_SPEED;
  const count = length / PATTERN_STEP;

  const offsets = [-length / 2, -fadeEnd, -reach, 0, reach, fadeEnd, length / 2];
  const keyframes = offsets.map((offset): Keyframe => {
    const distance = Math.abs(offset) / reach;
    const fadeOut = Math.min(1, Math.max(0, (Math.abs(offset) - reach) / PATTERN_FADE_LENGTH));
    const opacity = getPatternOpacity(Math.min(distance, 1)) * (1 - fadeOut);

    return {
      offset: (offset + length / 2) / length,
      transform: `translateY(${offset + length / 2}px) scale(${getPatternSize(distance) / PATTERN_PEAK_SIZE})`,
      opacity: Math.round(opacity * 1000) / 1000,
    };
  });

  const icons: FlowingIcon[] = [];
  for (let i = 0; i < count; i++) {
    const name = names[i % names.length];
    const phase = (i * PATTERN_STEP) / PATTERN_FLOW_SPEED;
    icons.push(
      {
        name, x: PATTERN_COLUMN_X, y: middle - length / 2, phase, isRising: true,
      },
      {
        name, x: SCREEN_WIDTH - PATTERN_COLUMN_X, y: middle - length / 2, phase, isRising: false,
      },
    );
  }

  return { icons, keyframes, duration };
}

export const PATTERN_ICON_SIZE = PATTERN_PEAK_SIZE;

// The icons are largest and strongest level with the middle of the group, and smaller and fainter toward their reach
function getPatternSize(distance: number) {
  return PATTERN_PEAK_SIZE - (PATTERN_PEAK_SIZE - PATTERN_MIN_SIZE) * distance;
}

function getPatternOpacity(distance: number) {
  return PATTERN_PEAK_OPACITY * (1 - 0.7 * distance);
}
