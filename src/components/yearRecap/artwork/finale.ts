import type { GlassArtwork } from '../glass/artwork';
import type { GlassTypesetter } from '../glass/typesetter';
import type { SummaryRow } from './finaleSummary';
import type { Burst } from './fireworks';

import { addBackdrop, addSnowfall, GlassMoment } from '../glass/artwork';
import { GlassFrame } from '../glass/frame';
import { mix, smoothstep } from '../glass/math';
import { addLargeText, getLargeTextHeight } from '../glass/numbers';
import { inWorkshop } from '../glass/workshop';
import {
  COIN_RADIUS, COIN_TOP, createFinaleCoin, makeFinaleCoinParts,
} from './finaleCoin';
import { createFinaleSummary, makeFinaleSummaryParts } from './finaleSummary';
import { addFireworks, SPARKS } from './fireworks';

interface FinaleOptions {
  title: string;
  /** Up to how much of its size the title has over the summary */
  titleScale: number;
  /** Covers both faces of the coin */
  logo: HTMLCanvasElement;
  /** How large the coin over the title is next to it */
  coinScale: number;
  /** How far under the board the summary can end */
  summaryDrop: number;
  /** Over the summary */
  heading: string;
  rows: SummaryRow[];
}

/** After so many seconds the fireworks start over */
const FIREWORKS_PERIOD = 12;

const TEXT_WIDTH = 340;
/** The middle of the coin and its size as the page opens */
const COIN_HEIGHT = 42;
const COIN_SCALE = 0.93;

/** When the coin and the title under it go up to make room for the summary, and when the summary comes */
const RISE_START = 2;
const RISE_DURATION = 0.8;
const SUMMARY_START = 2.3;
/** Between the summary and the title over it as well as between the title and the coin */
const GAP = 36;
/** How far over the top of the board the coin can go */
const COIN_ROOM = 24;

/** The light of the fireworks, and how far over the coin's middle it is */
const GLOW_SIZE = 420;
const GLOW_LIFT = 90;

const {
  gold, rose, mint, ice,
} = SPARKS;
const BURSTS: Burst[] = [
  {
    x: 8, y: 290, radius: 36, color: ice, heart: mint, start: 1.2,
  }, {
    x: -88, y: 220, radius: 118, color: rose, heart: gold, start: 1.0,
  }, {
    x: 108, y: 234, radius: 108, color: gold, heart: mint, start: 1.25,
  }, {
    x: -150, y: 154, radius: 34, color: gold, heart: rose, start: 2.3,
  }, {
    x: 0, y: 202, radius: 128, color: mint, heart: ice, start: 2.8,
  }, {
    x: 158, y: 174, radius: 40, color: rose, heart: gold, start: 3.5,
  }, {
    x: 110, y: 224, radius: 110, color: ice, heart: rose, start: 4.4,
  }, {
    x: -104, y: 238, radius: 112, color: gold, heart: rose, start: 5.2,
  }, {
    x: 40, y: 294, radius: 34, color: mint, heart: ice, start: 5.8,
  }, {
    x: 92, y: 230, radius: 114, color: rose, heart: mint, start: 6.9,
  }, {
    x: -150, y: 150, radius: 38, color: ice, heart: gold, start: 7.4,
  }, {
    x: -70, y: 224, radius: 118, color: mint, heart: gold, start: 8.1,
  }, {
    x: 156, y: 170, radius: 36, color: gold, heart: rose, start: 9.1,
  }, {
    x: 20, y: 208, radius: 124, color: gold, heart: rose, start: 9.6,
  }, {
    x: -96, y: 224, radius: 116, color: rose, heart: gold, start: 11,
  }, {
    x: 10, y: 292, radius: 36, color: ice, heart: mint, start: 11.1,
  }, {
    x: 106, y: 232, radius: 110, color: gold, heart: mint, start: 11.3,
  },
];

const makeParts = inWorkshop('finale', async (rowCount: number) => ({
  coin: await makeFinaleCoinParts(),
  summary: makeFinaleSummaryParts(rowCount),
}));

/**
 * Fireworks behind a large coin with a title under it. Both go up after a moment, and the year's summary comes below.
 */
export async function createFinaleArtwork(typesetter: GlassTypesetter, {
  title, titleScale, logo, coinScale, summaryDrop, heading, rows,
}: FinaleOptions): Promise<GlassArtwork> {
  const lines = typesetter.setLargeText(title, TEXT_WIDTH);
  const parts = await makeParts(rows.length);
  const coin = createFinaleCoin(parts.coin, logo);
  const summary = await createFinaleSummary(parts.summary, typesetter, heading, rows);
  /** From the line that the title stands on to the middle of the coin over it, without the gap between them */
  const coinLift = getLargeTextHeight(lines) + coinScale * COIN_RADIUS;
  const fullHeight = coinLift + coinScale * COIN_TOP;

  return {
    createFrame(moment, board) {
      // The summary, its title over it and the coin over the title stand in the middle of their room, the last two as
      // large as it lets them be
      const lowest = board.end - summaryDrop;
      const room = COIN_ROOM - board.end - lowest - summary.height - 2 * GAP;
      const smallest = Math.min(titleScale, room / fullHeight);
      const end = lowest + (room - smallest * fullHeight) / 2;
      const line = end + summary.height + GAP;
      const rise = smoothstep(0, 1, (moment.time - RISE_START) / RISE_DURATION);
      const coinHeight = mix(COIN_HEIGHT, line + GAP + smallest * coinLift, rise);

      const frame = new GlassFrame();
      // The title and the summary rise to where the stars are, which would stand beside them as still dots
      addBackdrop(frame, moment, board.screen, 1 - rise);
      frame.addLights({
        kind: 'glow',
        position: [0, coinHeight + GLOW_LIFT, -100],
        size: GLOW_SIZE,
        color: ice,
        opacity: 0.3 * moment.getProgress(0.2, 1.6),
      });
      addFireworks(frame, BURSTS, moment, FIREWORKS_PERIOD);
      addSnowfall(frame, moment, board.screen);
      coin.addTo(frame, moment, {
        height: coinHeight, scale: mix(COIN_SCALE, smallest * coinScale, rise), top: board.screen.maxY,
      });
      addLargeText(frame, lines, mix(board.numberLine, line, rise), moment, mix(1, smallest, rise));
      summary.addTo(frame, new GlassMoment(moment.time - SUMMARY_START), end);

      return frame;
    },
  };
}
