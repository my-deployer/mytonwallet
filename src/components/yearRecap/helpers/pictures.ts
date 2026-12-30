import type { ApiToken } from '../../../api/types';

import { IS_GRAMWALLET, TONCOIN } from '../../../config';
import { logDebugError } from '../../../util/logs';
import { createReadableCanvas } from '../glass/canvas';
import { giveWay } from '../glass/slices';

import gramLogoUrl from '../../../assets/futures/stories/gram.svg';
import appLogoUrl from '../../../assets/logoMinimalistic.svg';

/** The pixels that the marks which are raised or printed on something take */
const MARK_HEIGHT = 256;
const TOKEN_LOGO_HEIGHT = 512;

/** The app's logo in white on a blue disc */
export function loadAppLogo(height: number) {
  return loadPicture(IS_GRAMWALLET ? gramLogoUrl : appLogoUrl, height);
}

/** The round logo of the token, unless its host is silent or keeps it from being drawn on a canvas */
export async function loadTokenLogo({ tokenId, image }: Pick<ApiToken, 'tokenId' | 'image'>) {
  if (tokenId === TONCOIN.tokenId) return loadPicture(gramLogoUrl, TOKEN_LOGO_HEIGHT);
  if (!image) return undefined;

  try {
    return await loadPicture(image, TOKEN_LOGO_HEIGHT);
  } catch (err) {
    logDebugError('loadTokenLogo', err);
    return undefined;
  }
}

/** The picture at `url`, `height` pixels tall */
export async function loadPicture(url: string, height = MARK_HEIGHT) {
  const image = new Image();
  // WebGL takes no picture of another origin without its consent
  image.crossOrigin = 'anonymous';
  image.src = url;
  await image.decode();
  await giveWay();

  const { canvas, context } = createReadableCanvas(
    Math.round(height * image.naturalWidth / image.naturalHeight), height,
  );
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, canvas.width, height);

  return canvas;
}
