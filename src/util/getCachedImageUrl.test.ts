import { getCachedImageUrl } from './getCachedImageUrl';

const IMAGE_URL = 'https://static.mywallet.io/cards/v2/cards/178.svg';
const CARD_URL = 'https://card-images.mywallet.io/cards/v2/cards/178.svg';
const HTTP_CACHE_BYPASS_MODES: (RequestCache | undefined)[] = ['reload', 'no-store'];

describe('getCachedImageUrl', () => {
  const originalCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  const originalFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
  const originalResponse = Object.getOwnPropertyDescriptor(globalThis, 'Response');
  const originalImage = Object.getOwnPropertyDescriptor(globalThis, 'Image');
  const networkRequests: string[] = [];

  beforeEach(() => {
    const image = new Blob(['<svg/>'], { type: 'image/svg+xml' });
    const imageResponse = { ok: true, clone: () => imageResponse, blob: () => Promise.resolve(image) };
    const storedResponses = new Map<string, Response>();
    networkRequests.length = 0;

    define(globalThis, 'caches', {
      open: () => Promise.resolve({
        match: (url: string) => {
          const response = storedResponses.get(url);
          return Promise.resolve(response);
        },
        put: (url: string, response: Response) => Promise.resolve(storedResponses.set(url, response)),
      }),
    });
    define(globalThis, 'Response', class {
      blob: () => Promise<Blob>;
      constructor(blob: Blob) {
        this.blob = () => Promise.resolve(blob);
      }
    });
    // The HTTP cache holds a response whose CORS header names another origin
    define(globalThis, 'fetch', (url: string, init?: RequestInit) => {
      if (!HTTP_CACHE_BYPASS_MODES.includes(init?.cache)) return Promise.reject(new TypeError('Failed to fetch'));

      networkRequests.push(url);
      return Promise.resolve(imageResponse);
    });
    define(URL, 'createObjectURL', (blob: Blob) => (blob === image ? 'blob:card' : 'blob:unknown'));
    define(URL, 'revokeObjectURL', () => undefined);
    // Only the good picture opens
    define(globalThis, 'Image', class {
      onload?: () => void;
      onerror?: () => void;
      set src(url: string) {
        queueMicrotask(() => (url === 'blob:card' ? this.onload?.() : this.onerror?.()));
      }
    });
  });

  afterEach(() => {
    restore(globalThis, 'caches', originalCaches);
    restore(globalThis, 'fetch', originalFetch);
    restore(URL, 'createObjectURL', originalCreateObjectURL);
    restore(URL, 'revokeObjectURL', originalRevokeObjectURL);
    restore(globalThis, 'Response', originalResponse);
    restore(globalThis, 'Image', originalImage);
  });

  it('loads an image whose HTTP cache entry allows another origin', async () => {
    await expect(getCachedImageUrl(IMAGE_URL)).resolves.toBe('blob:card');
  });

  it('downloads an image once', async () => {
    await getCachedImageUrl(IMAGE_URL);

    await expect(getCachedImageUrl(IMAGE_URL)).resolves.toBe('blob:card');
    expect(networkRequests).toEqual([IMAGE_URL]);
  });

  it('takes a card from the older host when the main one fails, and then from the cache', async () => {
    const { fetch } = globalThis;
    define(globalThis, 'fetch', (url: string, init?: RequestInit) => (
      url === CARD_URL ? Promise.reject(new TypeError('Failed to fetch')) : fetch(url, init)
    ));

    await expect(getCachedImageUrl(CARD_URL)).resolves.toBe('blob:card');
    await expect(getCachedImageUrl(CARD_URL)).resolves.toBe('blob:card');
    expect(networkRequests).toEqual([IMAGE_URL]);
  });

  it('shows a card stored under the older address without the network', async () => {
    await getCachedImageUrl(IMAGE_URL);
    define(globalThis, 'fetch', () => Promise.reject(new TypeError('Failed to fetch')));

    await expect(getCachedImageUrl(CARD_URL)).resolves.toBe('blob:card');
  });

  it('keeps a stored card when its refresh brings a broken image', async () => {
    const url = CARD_URL.replace('178', '179');
    await getCachedImageUrl(url.replace('card-images', 'static'));
    const broken = new Blob(['<svg'], { type: 'image/svg+xml' });
    const brokenResponse = { ok: true, clone: () => brokenResponse, blob: () => Promise.resolve(broken) };
    const refreshed: string[] = [];
    define(globalThis, 'fetch', (requested: string) => {
      refreshed.push(requested);
      return Promise.resolve(brokenResponse);
    });

    await getCachedImageUrl(url);
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    expect(refreshed).toEqual([url]);
    await expect(getCachedImageUrl(url)).resolves.toBe('blob:card');
  });

  it('keeps the stored design while only the older host answers', async () => {
    const url = CARD_URL.replace('178', '180');
    const old = new Blob(['<svg old/>'], { type: 'image/svg+xml' });
    const cache = await caches.open('');
    await cache.put(url.replace('card-images', 'static'), { blob: () => Promise.resolve(old) } as Response);
    define(globalThis, 'Image', class {
      onload?: () => void;
      set src(_: string) {
        queueMicrotask(() => this.onload?.());
      }
    });
    const { fetch } = globalThis;
    define(globalThis, 'fetch', (requested: string) => (
      requested === url ? Promise.reject(new TypeError('Failed to fetch')) : fetch(requested, { cache: 'reload' })
    ));

    await expect(getCachedImageUrl(url)).resolves.toBe('blob:unknown');
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    await expect(getCachedImageUrl(url)).resolves.toBe('blob:unknown');
    expect(networkRequests).toEqual([]);
  });

  it('passes over a page an earlier version stored as a picture', async () => {
    const page = new Blob(['<html>'], { type: 'text/html' });
    const cache = await caches.open('');
    await cache.put(IMAGE_URL, { blob: () => Promise.resolve(page) } as Response);
    const { fetch } = globalThis;
    define(globalThis, 'fetch', (url: string, init?: RequestInit) => (
      url === CARD_URL ? Promise.reject(new TypeError('Failed to fetch')) : fetch(url, init)
    ));

    await expect(getCachedImageUrl(CARD_URL)).resolves.toBe('blob:card');
  });

  it('keeps the main host answer when the older host answers later', async () => {
    const fresh = await (await globalThis.fetch(CARD_URL, { cache: 'reload' })).blob();
    const old = new Blob(['<svg old/>'], { type: 'image/svg+xml' });
    const makeResponse = (blob: Blob) => {
      const response = { ok: true, clone: () => response, blob: () => Promise.resolve(blob) };
      return response;
    };
    let answerOld!: () => void;
    let mainRequests = 0;
    define(globalThis, 'Image', class {
      onload?: () => void;
      set src(_: string) {
        queueMicrotask(() => this.onload?.());
      }
    });
    define(globalThis, 'fetch', (url: string) => {
      if (url === CARD_URL) {
        mainRequests += 1;
        return mainRequests === 1
          ? Promise.reject(new TypeError('Failed to fetch'))
          : Promise.resolve(makeResponse(fresh));
      }
      return new Promise((resolve) => {
        answerOld = () => resolve(makeResponse(old));
      });
    });

    const late = getCachedImageUrl(CARD_URL);
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    await expect(getCachedImageUrl(CARD_URL)).resolves.toBe('blob:card');
    answerOld();
    await expect(late).resolves.toBe('blob:card');

    await expect(getCachedImageUrl(CARD_URL)).resolves.toBe('blob:card');
  });

  it('keeps the main host answer that came while an earlier request to it was failing', async () => {
    const url = CARD_URL.replace('178', '181');
    const fresh = await (await globalThis.fetch(url, { cache: 'reload' })).blob();
    const old = new Blob(['<svg old/>'], { type: 'image/svg+xml' });
    const makeResponse = (blob: Blob) => {
      const response = { ok: true, clone: () => response, blob: () => Promise.resolve(blob) };
      return response;
    };
    let failFirst!: () => void;
    let mainRequests = 0;
    define(globalThis, 'Image', class {
      onload?: () => void;
      set src(_: string) {
        queueMicrotask(() => this.onload?.());
      }
    });
    define(globalThis, 'fetch', (requested: string) => {
      if (requested !== url) return Promise.resolve(makeResponse(old));
      mainRequests += 1;
      if (mainRequests > 1) return Promise.resolve(makeResponse(fresh));
      return new Promise((_, reject) => {
        failFirst = () => reject(new TypeError('Failed to fetch'));
      });
    });

    const early = getCachedImageUrl(url);
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    await expect(getCachedImageUrl(url)).resolves.toBe('blob:card');
    failFirst();
    await early;

    await expect(getCachedImageUrl(url)).resolves.toBe('blob:card');
  });

  it('keeps the main host answer another tab stored while the older host was answering', async () => {
    const url = CARD_URL.replace('178', '184');
    const fresh = await (await globalThis.fetch(url, { cache: 'reload' })).blob();
    const old = new Blob(['<svg old/>'], { type: 'image/svg+xml' });
    const makeResponse = (blob: Blob) => {
      const response = { ok: true, clone: () => response, blob: () => Promise.resolve(blob) };
      return response;
    };
    const waitForTick = () => new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    const openTab = () => {
      let getImageUrl!: typeof getCachedImageUrl;
      jest.isolateModules(() => {
        getImageUrl = jest.requireActual('./getCachedImageUrl').getCachedImageUrl;
      });
      return getImageUrl;
    };
    let answerOld!: () => void;
    let mainRequests = 0;
    define(globalThis, 'Image', class {
      onload?: () => void;
      set src(_: string) {
        queueMicrotask(() => this.onload?.());
      }
    });
    define(globalThis, 'fetch', (requested: string) => {
      if (requested !== url) {
        return new Promise((resolve) => {
          answerOld = () => resolve(makeResponse(old));
        });
      }
      mainRequests += 1;
      return mainRequests === 1
        ? Promise.reject(new TypeError('Failed to fetch'))
        : Promise.resolve(makeResponse(fresh));
    });

    const late = openTab()(url);
    await waitForTick();
    await openTab()(url);
    answerOld();

    await expect(late).resolves.toBe('blob:card');
    await expect(openTab()(url)).resolves.toBe('blob:card');
    await waitForTick();
  });

  it('asks the main host in a browser without `AbortSignal.timeout`', async () => {
    const url = CARD_URL.replace('178', '182');
    const originalTimeout = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');
    define(AbortSignal, 'timeout', undefined);

    await getCachedImageUrl(url);
    expect(networkRequests).toEqual([url]);

    restore(AbortSignal, 'timeout', originalTimeout);
  });

  it('refreshes a stored card in Gram Wallet, which has one host', async () => {
    const url = 'https://static.mytonwallet.org/cards/v2/cards/183.svg';
    const old = new Blob(['<svg old/>'], { type: 'image/svg+xml' });
    const cache = await caches.open('');
    await cache.put(url, { blob: () => Promise.resolve(old) } as Response);
    define(globalThis, 'Image', class {
      onload?: () => void;
      set src(_: string) {
        queueMicrotask(() => this.onload?.());
      }
    });
    let getGramImageUrl!: typeof getCachedImageUrl;
    jest.isolateModules(() => {
      jest.doMock('../config', () => ({
        ...jest.requireActual('../config'),
        MYWALLET_CARDS_BASE_URL: 'https://static.mytonwallet.org/cards/v2/cards/',
        MYWALLET_CARDS_FALLBACK_BASE_URL: 'https://static.mytonwallet.org/cards/v2/cards/',
      }));
      getGramImageUrl = jest.requireActual('./getCachedImageUrl').getCachedImageUrl;
    });
    jest.dontMock('../config');
    const { fetch } = globalThis;
    define(globalThis, 'fetch', (requested: string) => fetch(requested, { cache: 'reload' }));

    await expect(getGramImageUrl(url)).resolves.toBe('blob:unknown');
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    await expect(getGramImageUrl(url)).resolves.toBe('blob:card');
    expect(networkRequests).toEqual([url]);
  });

  it.each([
    ['a page', new Blob(['<html>'], { type: 'text/html' })],
    ['an empty image', new Blob([], { type: 'image/svg+xml' })],
    ['a broken image', new Blob(['<svg'], { type: 'image/svg+xml' })],
  ])('takes a card from the older host when the main one answers with %s', async (_, page) => {
    const { fetch } = globalThis;
    const pageResponse = { ok: true, clone: () => pageResponse, blob: () => Promise.resolve(page) };
    define(globalThis, 'fetch', (url: string, init?: RequestInit) => (
      url === CARD_URL ? Promise.resolve(pageResponse) : fetch(url, init)
    ));

    await expect(getCachedImageUrl(CARD_URL)).resolves.toBe('blob:card');
  });

  it('shows a loaded card when the storage is full', async () => {
    const cache = await caches.open('');
    define(globalThis, 'caches', {
      open: () => Promise.resolve({ ...cache, put: () => Promise.reject(new Error('QuotaExceededError')) }),
    });

    await expect(getCachedImageUrl(CARD_URL)).resolves.toBe('blob:card');
  });

  it('keeps the stored card when the storage is too full for the refreshed one', async () => {
    const url = CARD_URL.replace('178', '185');
    await getCachedImageUrl(url.replace('card-images', 'static'));
    const cache = await caches.open('');
    define(globalThis, 'caches', {
      open: () => Promise.resolve({ ...cache, put: () => Promise.reject(new Error('QuotaExceededError')) }),
    });
    await getCachedImageUrl(url);
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    define(globalThis, 'fetch', () => Promise.reject(new TypeError('Failed to fetch')));

    await expect(getCachedImageUrl(url)).resolves.toBe('blob:card');
  });

  it('prefers the main host answer to the older host one stored while it was loading', async () => {
    const url = CARD_URL.replace('178', '187');
    const fresh = await (await globalThis.fetch(url, { cache: 'reload' })).blob();
    const old = new Blob(['<svg old/>'], { type: 'image/svg+xml' });
    const makeResponse = (blob: Blob) => {
      const response = { ok: true, clone: () => response, blob: () => Promise.resolve(blob) };
      return response;
    };
    let answerMain!: () => void;
    let mainRequests = 0;
    define(globalThis, 'Image', class {
      onload?: () => void;
      set src(_: string) {
        queueMicrotask(() => this.onload?.());
      }
    });
    define(globalThis, 'fetch', (requested: string) => {
      if (requested !== url) return Promise.resolve(makeResponse(old));
      mainRequests += 1;
      if (mainRequests > 1) return Promise.reject(new TypeError('Failed to fetch'));
      return new Promise((resolve) => {
        answerMain = () => resolve(makeResponse(fresh));
      });
    });

    const slow = getCachedImageUrl(url);
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    await expect(getCachedImageUrl(url)).resolves.toBe('blob:unknown');
    answerMain();

    await expect(slow).resolves.toBe('blob:card');
    await expect(getCachedImageUrl(url)).resolves.toBe('blob:card');
  });

  it.each(['open', 'match'])('loads a card from either host when the storage fails to %s', async (method) => {
    const fail = () => Promise.reject(new Error('The storage is not available'));
    const open = method === 'open' ? fail : () => Promise.resolve({ match: fail, put: fail });
    define(globalThis, 'caches', { open });
    const { fetch } = globalThis;

    await expect(getCachedImageUrl(CARD_URL)).resolves.toBe('blob:card');
    define(globalThis, 'fetch', (requested: string, init?: RequestInit) => (
      requested === CARD_URL ? Promise.reject(new TypeError('Failed to fetch')) : fetch(requested, init)
    ));
    await expect(getCachedImageUrl(CARD_URL)).resolves.toBe('blob:card');

    expect(networkRequests).toEqual([CARD_URL, IMAGE_URL]);
  });

  it('stores no broken picture from either host', async () => {
    const broken = new Blob(['<svg'], { type: 'image/svg+xml' });
    const brokenResponse = { ok: true, clone: () => brokenResponse, blob: () => Promise.resolve(broken) };
    const { fetch } = globalThis;
    define(globalThis, 'fetch', () => Promise.resolve(brokenResponse));
    await expect(getCachedImageUrl(CARD_URL)).rejects.toThrow('broken');

    define(globalThis, 'fetch', fetch);
    await expect(getCachedImageUrl(CARD_URL)).resolves.toBe('blob:card');
  });

  it('checks a card in a worker, which has no `Image`', async () => {
    const originalCreateImageBitmap = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap');
    const broken = new Blob(['RIFF'], { type: 'image/webp' });
    const brokenResponse = { ok: true, clone: () => brokenResponse, blob: () => Promise.resolve(broken) };
    const { fetch } = globalThis;
    const close = jest.fn();
    define(globalThis, 'Image', undefined);
    define(globalThis, 'createImageBitmap', (blob: Blob) => (
      blob === broken ? Promise.reject(new Error('The source image could not be decoded')) : Promise.resolve({ close })
    ));
    define(globalThis, 'fetch', (url: string, init?: RequestInit) => (
      url === CARD_URL ? Promise.resolve(brokenResponse) : fetch(url, init)
    ));

    await expect(getCachedImageUrl(CARD_URL)).resolves.toBe('blob:card');
    expect(networkRequests).toEqual([IMAGE_URL]);
    expect(close).toHaveBeenCalledTimes(1);

    restore(globalThis, 'createImageBitmap', originalCreateImageBitmap);
  });
});

function define(target: object, key: string, value: unknown) {
  Object.defineProperty(target, key, { configurable: true, writable: true, value });
}

function restore(target: object, key: string, descriptor?: PropertyDescriptor) {
  if (descriptor) Object.defineProperty(target, key, descriptor);
  else Reflect.deleteProperty(target, key);
}
