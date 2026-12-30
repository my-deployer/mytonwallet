import type { GlassMoment } from '../glass/artwork';
import type { GlassFrame } from '../glass/frame';
import type { Vec3 } from '../glass/math';
import type { GlassMesh } from '../glass/mesh';
import type { GlassPose } from '../glass/pose';
import type { GlassTint } from '../glass/surfaces';
import type { GlassText, GlassTypesetter } from '../glass/typesetter';

import { EYE_DISTANCE } from '../glass/frame';
import { trimPicture } from '../glass/logo';
import { add3, scale3 } from '../glass/math';
import { createPane, createSquircle } from '../glass/plates';
import { createPose } from '../glass/pose';
import { mapInSlices } from '../glass/slices';
import { createEvenTint, SURFACES } from '../glass/surfaces';

export interface SummaryRow {
  mark: HTMLCanvasElement;
  /** The color of the tile under the mark */
  badge: keyof typeof BADGE_TINTS;
  title: string;
  value: string;
  /** A flat mark of the value's unit, before the value */
  unit?: HTMLCanvasElement;
  /** How tall that mark is */
  unitHeight?: number;
}

interface SummaryLine {
  mark: GlassText;
  tint: GlassTint;
  title: GlassText;
  value: GlassText;
  unit?: GlassText;
  /** The middles of the texts on the panel and their scales */
  titlePose: GlassPose;
  valuePose: GlassPose;
  unitPose: GlassPose;
  /** The row's middle */
  y: number;
}

const PANEL_WIDTH = 352;
const PANEL_DEPTH = 56;
/**
 * The panel is laid out as a section of the app's lists, on glass that the sky shows through. Its corners are those of
 * Home's banners.
 */
const PANEL_CORNER = 26;
const PANEL_RIM = 20;
/** Over the first row and under the last one */
const PANEL_INSET = 7;
const PANEL_TINT = createEvenTint([0.15, 0.36, 0.98]);
const PANEL_OPACITY = 0.6;
const PANEL_RISE = 330;
const PANEL_RISE_DURATION = 0.7;

/**
 * The heading over the panel is that of a section of the app's lists: its size, how far from the panel's side it
 * starts, how high over the panel it stands, and how opaque it is
 */
const HEADING_SIZE = 17;
const HEADING_INSET = 17;
const HEADING_GAP = 12;
const HEADING_OPACITY = 0.75;

const ROW_HEIGHT = 52;
/** The most the rows take together, where they stand closer to each other */
const ROWS_HEIGHT = 264;
/** From the panel's middle to where the rows start and end */
const ROW_EDGE = PANEL_WIDTH / 2 - 16;
/** The rows' icons lie on tiles in the shape and the colors of the icons in the app's settings */
const BADGE_SIZE = 28;
/** In halves of the tile's side */
const BADGE_DEPTH = 0.08;
const BADGE_TINTS = {
  orange: createBadgeTint([1, 0.663, 0.302], [1, 0.525, 0.008]),
  red: createBadgeTint([1, 0.345, 0.384], [1, 0.008, 0.188]),
  green: createBadgeTint([0.184, 0.875, 0.463], [0.004, 0.796, 0.282]),
  purple: createBadgeTint([0.675, 0.486, 1], [0.576, 0.333, 0.996]),
  yellow: createBadgeTint([1, 0.86, 0.22], [1, 0.70, 0]),
  blue: createBadgeTint([0.004, 0.671, 1], [0.004, 0.549, 1]),
};
const MARK_SIZE = 16.5;
const MARK_GAP = 12;
/** Where the titles begin, after the tiles */
const TITLE_START = -ROW_EDGE + BADGE_SIZE + MARK_GAP;
const TEXT_SIZE = 16;
/** How far the mark of a value's unit is from the value */
const UNIT_GAP = 5;
const UNIT_HEIGHT = 11;
const UNIT_OPACITY = 0.8;
/** The least between the title and the value */
const TEXT_GAP = 14;
/** How far toward its end a row starts, still over the panel */
const ROW_SHIFT = 12;
const ROWS_START = 0.28;
const ROW_DELAY = 0.1;

interface FinaleSummaryParts {
  panel: GlassMesh;
  badge: GlassMesh;
}

export function makeFinaleSummaryParts(rowCount: number): FinaleSummaryParts {
  return {
    panel: createPane([PANEL_WIDTH, getPanelHeight(rowCount), PANEL_DEPTH], PANEL_CORNER, PANEL_RIM),
    badge: createSquircle(BADGE_DEPTH),
  };
}

/** What the wallet did in up to six rows on a panel, with a heading over it */
export async function createFinaleSummary(
  { panel, badge }: FinaleSummaryParts, typesetter: GlassTypesetter, heading: string, rows: SummaryRow[],
) {
  /**
   * The panel is laid out along x in the direction the language is read: rows begin on the left, or on the right with
   * -1
   */
  const direction = typesetter.isRtl ? -1 : 1;
  const title = typesetter.setRow(heading, HEADING_SIZE, true);
  const rowHeight = getRowHeight(rows.length);
  const panelHeight = getPanelHeight(rows.length);
  /** How high over the panel's middle its top is */
  const top = panelHeight / 2;
  const lines = await layOutRows(typesetter, rows, rowHeight, top - PANEL_INSET, direction);

  /** Slides the rows over the panel one after another */
  function addRows(frame: GlassFrame, moment: GlassMoment, panelPose: GlassPose) {
    const face = PANEL_DEPTH / 2 + 0.5;
    const edge = direction * ROW_EDGE;
    // They are nearer to the viewer than the panel's outline, so they would look lower on it the lower the panel is
    const rowsPose = panelPose.place(createPose([0, -panelPose.position[1] * face / EYE_DISTANCE, face]));
    lines.forEach((line, index) => {
      const start = ROWS_START + ROW_DELAY * index;
      const entry = moment.spring(start);
      const opacity = moment.getProgress(start, 0.4);
      if (index > 0) {
        frame.addLine({
          points: [direction * TITLE_START, edge].map((x) => rowsPose.transform([x, line.y + rowHeight / 2, 0])),
          width: 0.6,
          glow: 0,
          opacity: 0.25 * opacity,
        });
      }
      const slidPose = rowsPose.place(createPose([direction * ROW_SHIFT * (1 - entry), 0, 0]));
      const badgePlace: Vec3 = [direction * BADGE_SIZE / 2 - edge, line.y, 2];
      frame.addBodies({
        mesh: badge,
        pose: slidPose.place(createPose(badgePlace, { scale: BADGE_SIZE / 2 * entry })),
        tint: line.tint,
        surface: SURFACES.tile,
        opacity,
        noShadow: true,
      });
      frame.addFigures({
        text: line.mark, pose: slidPose.place(createPose(add3(badgePlace, [0, 0, 1]), { scale: entry })), opacity,
      });
      frame.addFigures({ text: line.title, pose: slidPose.place(line.titlePose), opacity });
      frame.addFigures({ text: line.value, pose: slidPose.place(line.valuePose), opacity });
      if (line.unit) {
        frame.addFigures({ text: line.unit, pose: slidPose.place(line.unitPose), opacity: UNIT_OPACITY * opacity });
      }
    });
  }

  return {
    /** Of the panel with the heading over it */
    height: 2 * top + HEADING_GAP + title.height,

    /** The panel comes up from below at the start of `moment` and stands on `line` */
    addTo(frame: GlassFrame, moment: GlassMoment, line: number) {
      if (moment.time <= 0) return;
      const entry = moment.getProgress(0, PANEL_RISE_DURATION);
      const pose = createPose([0, line + top - (1 - entry) * PANEL_RISE, 0]);
      frame.addBodies({
        mesh: panel, pose, tint: PANEL_TINT, surface: SURFACES.pane, opacity: PANEL_OPACITY, noShadow: true,
      });
      frame.addFigures({
        text: title,
        pose: pose.place(createPose([
          direction * ((title.width - PANEL_WIDTH) / 2 + HEADING_INSET), top + HEADING_GAP + title.height / 2, 0,
        ])),
        opacity: HEADING_OPACITY,
      });
      addRows(frame, moment, pose);
    },
  };
}

/**
 * Lays the rows out from `top` down, their titles at the start and the values at the end. All of them have one size, in
 * which the longest fits.
 */
function getRowHeight(rowCount: number) {
  return Math.min(ROW_HEIGHT, ROWS_HEIGHT / Math.max(1, rowCount));
}

function getPanelHeight(rowCount: number) {
  return rowCount * getRowHeight(rowCount) + 2 * PANEL_INSET;
}

async function layOutRows(
  typesetter: GlassTypesetter, rows: SummaryRow[], height: number, top: number, direction: number,
) {
  const parts = await mapInSlices(rows, ({
    mark, title, value, unit, unitHeight = UNIT_HEIGHT,
  }) => {
    const image = trimPicture(mark);
    const valueText = typesetter.setRow(value, TEXT_SIZE, true);
    const unitText = unit && typesetter.setMark(unit, unitHeight);

    return {
      mark: typesetter.setMark(image, MARK_SIZE * Math.min(1, image.height / image.width)),
      title: typesetter.setRow(title, TEXT_SIZE),
      value: valueText,
      unit: unitText,
      // Of the value with its unit
      width: valueText.width + (unitText ? unitText.width + UNIT_GAP : 0),
    };
  });
  const scale = Math.min(1, ...parts.map(({ title, width }) => (
    (ROW_EDGE - TITLE_START) / (title.width + TEXT_GAP + width)
  )));

  return parts.map(({ width, ...part }, index): SummaryLine => {
    const y = top - (index + 0.5) * height;
    const place = (x: number) => createPose([x, y, 0], { scale });
    // The unit stands on the left of the value in every language
    const middle = direction * (ROW_EDGE - width / 2 * scale);

    return {
      ...part,
      tint: BADGE_TINTS[rows[index].badge],
      titlePose: place(direction * (TITLE_START + part.title.width / 2 * scale)),
      valuePose: place(middle + (width - part.value.width) / 2 * scale),
      unitPose: place(middle - (width - (part.unit?.width ?? 0)) / 2 * scale),
      y,
    };
  });
}

function createBadgeTint(light: Vec3, dark: Vec3): GlassTint {
  return { light, dark, edge: scale3(dark, 0.8) };
}
