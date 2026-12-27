// Corner smoothing of iOS continuous corners, as Figma draws them
const SMOOTHING = 0.6;

/**
 * The outline of a `width` × `height` box with superellipse corners, for `clip-path: path()` or an SVG path, shifted
 * by `dx` and `dy`. A corner that takes half of the shorter side has no room to smooth, so a capsule keeps round ends.
 */
export default function buildSquirclePath(width: number, height: number, radius: number, dx = 0, dy = 0) {
  const budget = Math.min(width, height) / 2;
  const r = Math.min(radius, budget);
  const {
    a, b, c, d, p, arc,
  } = measureCorner(r, budget);
  const ab = a + b;
  const abc = a + b + c;
  const bc = b + c;

  return [
    `M ${format(width - p + dx)} ${format(dy)}`,
    `c ${format(a)} 0 ${format(ab)} 0 ${format(abc)} ${format(d)}`,
    `a ${format(r)} ${format(r)} 0 0 1 ${format(arc)} ${format(arc)}`,
    `c ${format(d)} ${format(c)} ${format(d)} ${format(bc)} ${format(d)} ${format(abc)}`,
    `L ${format(width + dx)} ${format(height - p + dy)}`,
    `c 0 ${format(a)} 0 ${format(ab)} ${format(-d)} ${format(abc)}`,
    `a ${format(r)} ${format(r)} 0 0 1 ${format(-arc)} ${format(arc)}`,
    `c ${format(-c)} ${format(d)} ${format(-bc)} ${format(d)} ${format(-abc)} ${format(d)}`,
    `L ${format(p + dx)} ${format(height + dy)}`,
    `c ${format(-a)} 0 ${format(-ab)} 0 ${format(-abc)} ${format(-d)}`,
    `a ${format(r)} ${format(r)} 0 0 1 ${format(-arc)} ${format(-arc)}`,
    `c ${format(-d)} ${format(-c)} ${format(-d)} ${format(-bc)} ${format(-d)} ${format(-abc)}`,
    `L ${format(dx)} ${format(p + dy)}`,
    `c 0 ${format(-a)} 0 ${format(-ab)} ${format(d)} ${format(-abc)}`,
    `a ${format(r)} ${format(r)} 0 0 1 ${format(arc)} ${format(-arc)}`,
    `c ${format(c)} ${format(-d)} ${format(bc)} ${format(-d)} ${format(abc)} ${format(-d)}`,
    'Z',
  ].join(' ');
}

function measureCorner(radius: number, budget: number) {
  const smoothing = radius ? Math.min(SMOOTHING, budget / radius - 1) : 0;
  const p = Math.min((1 + smoothing) * radius, budget);
  const arcMeasure = 90 * (1 - smoothing);
  const arc = Math.sin(toRadians(arcMeasure / 2)) * radius * Math.SQRT2;
  const alpha = (90 - arcMeasure) / 2;
  const p3ToP4 = radius * Math.tan(toRadians(alpha / 2));
  const beta = 45 * smoothing;
  const c = p3ToP4 * Math.cos(toRadians(beta));
  const d = c * Math.tan(toRadians(beta));
  const b = (p - arc - c - d) / 3;

  return {
    a: 2 * b, b, c, d, p, arc,
  };
}

function toRadians(degrees: number) {
  return (degrees * Math.PI) / 180;
}

function format(value: number) {
  return String(Math.round(value * 100) / 100);
}
