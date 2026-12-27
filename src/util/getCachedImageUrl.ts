import { IMAGE_CACHE_NAME, MYWALLET_CARDS_BASE_URL } from '../config';
import { mergeAbortSignalsWithTimeout } from './abortSignal';
import { getCardImageFallbackUrl } from './getCardImageFallbackUrl';
import { logDebugError } from './logs';

// Covers the body too: some networks let the first kilobytes through and then go silent
const MAIN_HOST_TIMEOUT_MS = 10_000;
const refreshedUrls = new Set<string>();

export async function getCachedImageUrl(url: string) {
  if (url.startsWith(MYWALLET_CARDS_BASE_URL)) {
    return URL.createObjectURL(await getCardImage(url, getCardImageFallbackUrl(url)));
  }

  const cache = await caches.open(IMAGE_CACHE_NAME);
  const cachedResponse = await cache.match(url);
  if (cachedResponse) return URL.createObjectURL(await cachedResponse.blob());

  const { response, blob } = await fetchImage(url, 'reload');
  await cache.put(url, response);

  return URL.createObjectURL(blob);
}

/**
 * A card is stored once, under its older address whichever host answers, so earlier versions' pictures are found too.
 * Only the main host replaces a stored picture, as the older one may answer late or with an earlier design.
 */
async function getCardImage(url: string, fallbackUrl?: string) {
  const key = fallbackUrl ?? url;
  const storedBlob = await readCardImage(key);
  if (storedBlob) {
    void refreshCardImage(url, key);

    return storedBlob;
  }

  try {
    return await downloadCardImage(url, key, 'reload');
  } catch (error) {
    if (!fallbackUrl) throw error;

    logDebugError('getCardImage', error);

    const blob = await fetchCardImage(fallbackUrl, 'reload');
    // Another request or tab may have stored the main host's answer meanwhile
    const newerBlob = await readCardImage(key);
    if (!newerBlob) await storeCardImage(key, blob);

    return newerBlob ?? blob;
  }
}

/** A card keeps its URL when its picture is replaced, so a stored picture is compared with the host once a session */
async function refreshCardImage(url: string, key: string) {
  if (refreshedUrls.has(url)) return;
  refreshedUrls.add(url);

  try {
    await downloadCardImage(url, key, 'no-cache');
  } catch (error) {
    logDebugError('refreshCardImage', error);
  }
}

async function downloadCardImage(url: string, key: string, cacheMode: RequestCache) {
  const hasFallback = key !== url;
  const blob = await (hasFallback ? fetchCardImageInTime(url, cacheMode) : fetchCardImage(url, cacheMode));
  refreshedUrls.add(url);
  await storeCardImage(key, blob);

  return blob;
}

// A card is shown even when the storage is full or not available, so neither function below throws
async function readCardImage(key: string) {
  try {
    const cache = await caches.open(IMAGE_CACHE_NAME);
    const blob = await (await cache.match(key))?.blob();

    // The cache can hold any successful answer, a provider's page included
    return blob && await getIsImage(blob) ? blob : undefined;
  } catch (error) {
    logDebugError('readCardImage', error);

    return undefined;
  }
}

async function storeCardImage(key: string, blob: Blob) {
  try {
    const cache = await caches.open(IMAGE_CACHE_NAME);
    await cache.put(key, new Response(blob, { headers: { 'Content-Type': blob.type } }));
  } catch (error) {
    logDebugError('storeCardImage', error);
  }
}

async function fetchCardImageInTime(url: string, cacheMode: RequestCache) {
  const { signal, cleanup } = mergeAbortSignalsWithTimeout(MAIN_HOST_TIMEOUT_MS);

  try {
    return await fetchCardImage(url, cacheMode, signal);
  } finally {
    cleanup();
  }
}

async function fetchCardImage(url: string, cacheMode: RequestCache, signal?: AbortSignal) {
  const { blob } = await fetchImage(url, cacheMode, signal);
  if (!await getIsImage(blob)) {
    throw new Error(`Image loading error: broken ${blob.type || 'file'} of ${blob.size} bytes. URL: ${url}`);
  }

  return blob;
}

// An `<img>` of the same URL can leave a response in the HTTP cache whose CORS header names another origin,
// so a first download asks with `reload`
async function fetchImage(url: string, cacheMode: RequestCache, signal?: AbortSignal) {
  const response = await fetch(url, { cache: cacheMode, signal });
  if (!response.ok) {
    throw new Error(`Image loading error: ${response.statusText}. URL: ${url}`);
  }

  return { response, blob: await response.clone().blob() };
}

async function getIsImage(blob: Blob) {
  if (!blob.size || !blob.type.startsWith('image/')) return false;

  try {
    await openImage(blob);
    return true;
  } catch {
    return false;
  }
}

async function openImage(blob: Blob) {
  // A worker has no `Image`, and `createImageBitmap` opens no SVG on a page
  if (typeof Image === 'undefined') {
    (await createImageBitmap(blob)).close();
    return;
  }

  const blobUrl = URL.createObjectURL(blob);

  try {
    await new Promise<void>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('The picture is broken'));
      image.src = blobUrl;
    });
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}
