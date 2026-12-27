import { MYWALLET_CARDS_BASE_URL, MYWALLET_CARDS_FALLBACK_BASE_URL } from '../config';

/** The same picture on the older host, for a network that does not reach the main one */
export function getCardImageFallbackUrl(url: string): string | undefined {
  if (MYWALLET_CARDS_BASE_URL === MYWALLET_CARDS_FALLBACK_BASE_URL || !url.startsWith(MYWALLET_CARDS_BASE_URL)) {
    return undefined;
  }

  return url.replace(MYWALLET_CARDS_BASE_URL, MYWALLET_CARDS_FALLBACK_BASE_URL);
}
