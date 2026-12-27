import type { GlassBoard, GlassMoment } from './artwork';
import type { GlassFrame } from './frame';
import type { GlassText, GlassTypesetter } from './typesetter';

import { clamp, mix } from './math';
import { createPose } from './pose';
import { LABEL_OPACITY, NUMBER_SIZE, SECONDARY_OPACITY } from './typesetter';

interface CounterOptions {
  title: string;
  value: number;
  /** Whether it has a smaller and paler fraction and currency */
  isAmount?: boolean;
  /** A mark before the number, as pale as a currency */
  unit?: HTMLCanvasElement;
  /** In heights of the number's capitals */
  unitHeight?: number;
  /** Makes the texts of `value` and of the numbers before it */
  format: (value: number) => string;
}

const COUNT_DURATION = 1.7;
/** The width that a page's number can take on the board */
const NUMBER_WIDTH = 350;
/** How far the mark of its unit is from a number, in heights of the number's capitals */
const UNIT_GAP = 0.28;
/** From one line of a large text to the next, in heights of its capitals */
const LINE_STEP = 1.6;

/**
 * A page's large number under a small title of its own. Both are there as the page opens, and the number counts up from
 * 0. Its digits are of equal widths, so they keep their places when the count stops.
 */
export class GlassCounter {
  private readonly title: GlassText;
  private readonly size: number;
  private readonly last: GlassText;
  private readonly unit?: GlassText;
  /** What the unit takes of the line with the gap after it */
  private readonly unitRoom: number;

  constructor(private readonly typesetter: GlassTypesetter, private readonly options: CounterOptions) {
    const { title, value, unit, unitHeight = 1 } = options;
    const unitRoom = unit ? unitHeight * unit.width / unit.height + UNIT_GAP : 0;
    const full = this.setText(value, NUMBER_SIZE);
    this.size = NUMBER_SIZE * Math.min(1, NUMBER_WIDTH / (full.width + unitRoom * full.height));
    this.title = typesetter.setLabel(title);
    this.last = this.setText(value, this.size);
    this.unit = unit && typesetter.setMark(unit, unitHeight * this.last.height);
    this.unitRoom = unitRoom * this.last.height;
  }

  /** Stands on the board's line for the number, in the middle together with the unit */
  addTo(frame: GlassFrame, moment: GlassMoment, board: GlassBoard) {
    const { last, unit, unitRoom } = this;
    const text = this.setText(this.options.value * getCountProgress(moment.time), this.size);
    const pose = createLargeTextPose(last.height, board.numberLine, moment, board.numberScale);
    // Grows away from the unit, and to both sides without one
    const width = last.width + unitRoom;
    const x = unit ? unitRoom - (width - text.width) / 2 : 0;
    frame.addFigures({ text, pose: pose.place(createPose([x, 0, 0])) });
    if (unit) {
      frame.addFigures({
        text: unit, pose: pose.place(createPose([(unit.width - width) / 2, 0, 0])), opacity: SECONDARY_OPACITY,
      });
    }
    frame.addFigures({
      text: this.title,
      pose: pose.place(createPose([0, last.height / 2 + board.labelGap, 0])),
      opacity: LABEL_OPACITY,
    });
  }

  private setText(value: number, size: number) {
    const text = this.options.format(value);

    return this.options.isAmount ? this.typesetter.setAmount(text, size) : this.typesetter.setNumber(text, size);
  }
}

/** How much of its value a number shows by `time` */
export function getCountProgress(time: number) {
  return 1 - (1 - clamp(time / COUNT_DURATION, 0, 1)) ** 3;
}

/** Adds a page's large text, the last of its lines standing on `line` */
export function addLargeText(frame: GlassFrame, lines: GlassText[], line: number, moment: GlassMoment, scale = 1) {
  const { height } = lines[lines.length - 1];
  const pose = createLargeTextPose(height, line, moment, scale);
  lines.forEach((text, index) => {
    frame.addFigures({
      text, pose: pose.place(createPose([0, (lines.length - 1 - index) * LINE_STEP * height, 0])),
    });
  });
}

/** From the line that a page's large text stands on to the tops of its first line's capitals */
export function getLargeTextHeight(lines: GlassText[]) {
  return lines[lines.length - 1].height * (1 + LINE_STEP * (lines.length - 1));
}

/**
 * The middle of a page's large text of `height`, which stands on `line`. It is there as the page opens and grows a
 * little.
 */
function createLargeTextPose(height: number, line: number, moment: GlassMoment, scale: number) {
  return createPose([0, line + scale * height / 2, 0], { scale: scale * mix(0.8, 1, moment.spring(0)) });
}
