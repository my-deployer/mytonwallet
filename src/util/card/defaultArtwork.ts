import { preloadImage } from '../preloadImage';
import withCacheAsync from '../withCacheAsync';
import { type CardArtworkLayers, loadSvgCanvas } from './svgLayers';

import gramwalletBase from '../../assets/cards/motion/gramwallet-base.svg';
import gramwalletBaseSvg from '../../assets/cards/motion/gramwallet-base.svg?raw';
import mywalletBase from '../../assets/cards/motion/mywallet-base.webp';
import mywalletSpot0 from '../../assets/cards/motion/mywallet-spot0.svg?raw';
import mywalletSpot1 from '../../assets/cards/motion/mywallet-spot1.svg?raw';
import mywalletSpot2 from '../../assets/cards/motion/mywallet-spot2.svg?raw';

export function getDefaultCardImageUrl(isGramWallet: boolean) {
  return isGramWallet ? gramwalletBase : mywalletBase;
}

export const loadDefaultCardArtwork = withCacheAsync(async (isGramWallet: boolean): Promise<CardArtworkLayers> => {
  // Release builds inline small SVG imports as `data:` URLs, and the CSP `connect-src` blocks fetching them.
  // So the SVGs are drawn from their source text, imported with `?raw`.
  const images = isGramWallet ? [loadSvgCanvas(gramwalletBaseSvg)]
    : [preloadImage(mywalletBase), ...[mywalletSpot0, mywalletSpot1, mywalletSpot2].map(loadSvgCanvas)];
  const [base, ...spots] = await Promise.all(images);

  return { base, spots, contrastColor: -1, contrastOpacity: 0 };
}, 'always');
