import type { BoardFit } from '../glass/artwork';
import type { GlassFonts } from '../glass/typesetter';
import type { RecapPage } from './pages';
import type { RecapStudio } from './studio';

import { APP_NAME, IS_GRAMWALLET } from '../../../config';
import { pause } from '../../../util/schedulers';
import { STILL_TIME } from '../constants';
import { GlassBoard } from '../glass/artwork';
import { loadAppLogo } from './pictures';

/** The proportions of a story in social networks. The other sizes here are for this one. */
const SIZE = { width: 360, height: 640 };
const PIXEL_RATIO = 3;
/** The room for the artwork over a caption and for one over the signature alone */
const CAPTIONED_ROOM = { top: 32, bottom: 508 };
const SIGNED_ROOM = { top: 44, bottom: 568 };
/** Over a caption */
const ARTWORK_FIT: BoardFit = { share: 0.84, lift: 18 };
/** The number stands farther from the caption than on the pages, and its small title closer to it */
const NUMBER_GAP = 25;
const LABEL_GAP = 39.5;

const PADDING_SIDE = 24;
const CAPTION_SIZE = 24;
const CAPTION_LINE_HEIGHT = 29;
const CAPTION_WEIGHT = 600;
const CAPTION_COLOR = 'rgba(255, 255, 255, 0.88)';
/** From the last line of the caption to the bottom of the picture */
const CAPTION_BASELINE = 564;

const SIGNATURE_COLOR = '#FFFFFF';
const LOGO_SIDE = 20;
const LOGO_TOP = 594;
const NAME_SIZE = 13.75;
const NAME_GAP = 5.6;
const NAME_FONT = IS_GRAMWALLET ? `600 ${NAME_SIZE}px sans-serif` : `400 ${NAME_SIZE}px "Cal Sans", sans-serif`;
/** From the middle of the letters to their baseline */
const NAME_DROP = 0.35;

export const PICTURE_TYPE = 'image/jpeg';
const PICTURE_QUALITY = 0.95;
/** A picture goes without what its artwork, once made, has not loaded by then, such as the logo of a token */
const LOAD_TIMEOUT = 5000;

/**
 * A page of the recap as a picture to share: its artwork, its caption and the app's name, without the player around
 * them. Drawing holds up everything else, so there is none once `getIsCancelled` says that nobody waits for it.
 */
export async function drawRecapPicture(
  { pictureCaption, createPictureArtwork }: RecapPage, studio: RecapStudio, fonts: GlassFonts, isRtl: boolean,
  getIsCancelled: () => boolean,
) {
  const artwork = await studio.getArtwork(createPictureArtwork);
  const [logo] = await Promise.all([
    loadAppLogo(LOGO_SIDE * PIXEL_RATIO),
    document.fonts.load(NAME_FONT, APP_NAME),
    Promise.race([studio.getLoadedArtwork(createPictureArtwork), pause(LOAD_TIMEOUT)]),
  ]);
  if (getIsCancelled()) return undefined;

  const canvas = document.createElement('canvas');
  canvas.width = SIZE.width * PIXEL_RATIO;
  canvas.height = SIZE.height * PIXEL_RATIO;
  const context = canvas.getContext('2d')!;
  const board = createPictureBoard(Boolean(pictureCaption));
  context.putImageData(studio.createPicture(artwork, STILL_TIME, board, canvas.width, canvas.height), 0, 0);
  context.scale(PIXEL_RATIO, PIXEL_RATIO);
  if (pictureCaption) drawCaption(context, pictureCaption, fonts, isRtl);
  drawSignature(context, logo);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('No picture'));
    }, PICTURE_TYPE, PICTURE_QUALITY);
  });
}

function createPictureBoard(hasCaption: boolean) {
  const { top, bottom } = hasCaption ? CAPTIONED_ROOM : SIGNED_ROOM;

  return new GlassBoard({
    area: {
      x: 0, y: top, width: SIZE.width, height: bottom - top,
    },
    size: SIZE,
    fit: hasCaption ? ARTWORK_FIT : undefined,
    numberGap: NUMBER_GAP,
    labelGap: LABEL_GAP,
  });
}

/** Smaller where a line is wider than the picture */
function drawCaption(context: CanvasRenderingContext2D, caption: string, fonts: GlassFonts, isRtl: boolean) {
  const lines = caption.split('\n');
  context.fillStyle = CAPTION_COLOR;
  context.textAlign = 'center';
  context.textBaseline = 'alphabetic';
  context.direction = isRtl ? 'rtl' : 'ltr';
  context.font = getCaptionFont(1);
  const widest = Math.max(...lines.map((line) => context.measureText(line).width));
  const scale = Math.min(1, (SIZE.width - 2 * PADDING_SIDE) / widest);
  context.font = getCaptionFont(scale);
  lines.forEach((line, index) => {
    const linesBelow = lines.length - 1 - index;
    context.fillText(line, SIZE.width / 2, CAPTION_BASELINE - linesBelow * CAPTION_LINE_HEIGHT * scale);
  });

  function getCaptionFont(fontScale: number) {
    return `${CAPTION_WEIGHT} ${CAPTION_SIZE * fontScale}px ${fonts.title.family}`;
  }
}

/** The app's logo and its name side by side */
function drawSignature(context: CanvasRenderingContext2D, logo: HTMLCanvasElement) {
  context.fillStyle = SIGNATURE_COLOR;
  context.textAlign = 'left';
  context.direction = 'ltr';
  context.font = NAME_FONT;
  const left = (SIZE.width - LOGO_SIDE - NAME_GAP - context.measureText(APP_NAME).width) / 2;
  context.drawImage(logo, left, LOGO_TOP, LOGO_SIDE, LOGO_SIDE);
  context.fillText(APP_NAME, left + LOGO_SIDE + NAME_GAP, LOGO_TOP + LOGO_SIDE / 2 + NAME_SIZE * NAME_DROP);
}
