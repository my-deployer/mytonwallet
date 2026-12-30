import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';

import type { ApiToken } from '../../api/types';

import { TONCOIN } from '../../config';
import { pause } from '../../util/schedulers';

import TokenIcon from './TokenIcon';

// The styles module gives each class its own name, so the test can see which classes an element has
jest.mock('./TokenIcon.module.scss', () => new Proxy({}, {
  get: (_, key) => (key === '__esModule' ? false : key),
}));

const FIRST_IMAGE = 'https://example.com/first.png';
const SECOND_IMAGE = 'https://example.com/second.png';
// Teact renders on the next frame and runs effects after it
const RENDER_DELAY = 50;

// jsdom does not decode images, so each test tells whether the decoding succeeds
const decode = jest.fn<Promise<void>, []>();
HTMLImageElement.prototype.decode = decode;

describe('TokenIcon', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    decode.mockResolvedValue(undefined);
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(() => {
    TeactDOM.render(undefined, root);
    root.remove();
  });

  async function render(image: string) {
    const token: ApiToken = { ...TONCOIN, image };
    TeactDOM.render(<TokenIcon token={token} />, root);
    await pause(RENDER_DELAY);
  }

  function getImage() {
    return root.querySelector('img');
  }

  async function report(img: HTMLImageElement, event: 'load' | 'error') {
    img.dispatchEvent(new Event(event));
    await pause(RENDER_DELAY);
  }

  it('keeps normal URLs and redirects only generated token images in local Web E2E', async () => {
    const url = 'https://static.mytonwallet.org/token-images/generated/ton%3AEQtest.webp';
    await render(url);
    expect(getImage()?.getAttribute('src')).toBe(url);

    const env = jest.replaceProperty(process, 'env', {
      ...process.env, APP_ENV: 'development', WITH_TEST_IDS: '1', WEB_E2E_TOKEN_IMAGES: '1',
    });
    try {
      const other = url.replace('mytonwallet.org', 'example.com');
      await render(other);
      expect(getImage()?.getAttribute('src')).toBe(other);
      await render(url);
      expect(getImage()?.getAttribute('src')).toBe('/__e2e/token-images/generated/ton%3AEQtest.webp');
      await render(`${url}?v=8f6088ce`);
      expect(getImage()?.getAttribute('src')).toBe('/__e2e/token-images/generated/ton%3AEQtest.webp?v=8f6088ce');
      env.replaceValue({ ...process.env, APP_ENV: 'production' });
      await render(other);
      await render(url);
      expect(getImage()?.getAttribute('src')).toBe(url);
    } finally {
      env.restore();
    }
  });

  it('keeps a new image transparent until it loads, and shows an image seen before at once', async () => {
    await render(FIRST_IMAGE);
    expect(getImage()!.classList.contains('loading')).toBe(true);

    await report(getImage()!, 'load');
    expect(getImage()!.classList.contains('loading')).toBe(false);

    TeactDOM.render(undefined, root);
    await render(FIRST_IMAGE);
    expect(getImage()!.classList.contains('loading')).toBe(false);
  });

  it('shows an image that fails to decode, but fades it in again next time', async () => {
    decode.mockRejectedValue(new Error('EncodingError'));
    await render('https://example.com/undecodable.png');

    await report(getImage()!, 'load');
    expect(getImage()!.classList.contains('loading')).toBe(false);

    TeactDOM.render(undefined, root);
    await render('https://example.com/undecodable.png');
    expect(getImage()!.classList.contains('loading')).toBe(true);
  });

  it('shows the image of a token again once the token gets another image', async () => {
    await render('https://example.com/broken.png');
    await report(getImage()!, 'error');
    expect(getImage()).toBeNull();

    await render(SECOND_IMAGE);
    expect(getImage()?.getAttribute('src')).toBe(SECOND_IMAGE);
  });

  it('tries a failed image again once the device is back online', async () => {
    await render('https://example.com/offline.png');
    await report(getImage()!, 'error');
    expect(getImage()).toBeNull();

    window.dispatchEvent(new Event('online'));
    await pause(RENDER_DELAY);
    expect(getImage()?.getAttribute('src')).toBe('https://example.com/offline.png');
  });

  it('tries a failed image again when the token returns to it after the device went back online', async () => {
    await render('https://example.com/offline.png');
    await report(getImage()!, 'error');
    await render(SECOND_IMAGE);

    window.dispatchEvent(new Event('online'));
    await pause(RENDER_DELAY);
    await render('https://example.com/offline.png');
    expect(getImage()?.getAttribute('src')).toBe('https://example.com/offline.png');
  });

  it('keeps a new image when the replaced one fails or loads late', async () => {
    await render('https://example.com/old-failed.png');
    const failedImage = getImage()!;
    await render('https://example.com/new-1.png');
    await report(failedImage, 'error');
    expect(getImage()?.getAttribute('src')).toBe('https://example.com/new-1.png');

    const loadedImage = getImage()!;
    await render('https://example.com/new-2.png');
    await report(loadedImage, 'load');
    expect(getImage()!.classList.contains('loading')).toBe(true);
  });

  it('keeps a new image visible when the replaced one finishes decoding late', async () => {
    let finishOldDecoding!: () => void;
    decode.mockImplementationOnce(() => new Promise((resolve) => {
      finishOldDecoding = resolve;
    }));
    await render(FIRST_IMAGE);
    await report(getImage()!, 'load');

    decode.mockRejectedValueOnce(new Error('EncodingError'));
    await render(SECOND_IMAGE);
    await report(getImage()!, 'load');

    finishOldDecoding();
    await pause(RENDER_DELAY);
    expect(getImage()!.classList.contains('loading')).toBe(false);
  });
});
