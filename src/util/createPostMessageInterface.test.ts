import { createPostMessageInterface, createReverseIFrameInterface } from './createPostMessageInterface';

const CHANNEL = 'test-channel';
const TRUSTED_ORIGIN = 'https://trusted.example';

describe('createReverseIFrameInterface', () => {
  let cleanup: NoneToVoidFunction | undefined;
  let target: Window;
  let postMessage: jest.Mock;

  beforeEach(() => {
    postMessage = jest.fn();
    target = { postMessage } as unknown as Window;
  });

  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
  });

  it('should ignore calls from a navigated cross-origin iframe', async () => {
    const method = jest.fn();
    cleanup = createReverseIFrameInterface({ method }, TRUSTED_ORIGIN, target, CHANNEL);

    window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://attacker.example',
      data: {
        channel: CHANNEL,
        type: 'callMethod',
        messageId: '1',
        name: 'method',
        args: [],
      },
    }));
    await Promise.resolve();

    expect(method).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('should allow calls from the iframe origin', async () => {
    const method = jest.fn().mockResolvedValue('ok');
    cleanup = createReverseIFrameInterface({ method }, TRUSTED_ORIGIN, target, CHANNEL);

    window.dispatchEvent(new MessageEvent('message', {
      origin: TRUSTED_ORIGIN,
      data: {
        channel: CHANNEL,
        type: 'callMethod',
        messageId: '2',
        name: 'method',
        args: ['payload'],
      },
    }));
    await Promise.resolve();

    expect(method).toHaveBeenCalledWith('payload');
    expect(postMessage).toHaveBeenCalledWith({
      channel: CHANNEL,
      type: 'methodResponse',
      messageId: '2',
      response: 'ok',
    }, TRUSTED_ORIGIN);
  });
});

describe('createPostMessageInterface on a shared window', () => {
  let cleanup: NoneToVoidFunction | undefined;

  beforeEach(() => {
    jest.spyOn(window, 'postMessage').mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
    document.body.replaceChildren();
    jest.restoreAllMocks();
  });

  function openFilePage() {
    const frame = document.createElement('iframe');
    frame.src = 'file:///app/index.html';
    document.body.append(frame);
    const page = frame.contentWindow!;
    jest.spyOn(page, 'postMessage').mockImplementation(() => undefined);

    return page;
  }

  function postCall(page: Window, source: MessageEventSource | undefined, origin: string) {
    page.dispatchEvent(new MessageEvent('message', {
      source,
      origin,
      data: { channel: CHANNEL, type: 'callMethod', messageId: '3', name: 'method', args: [] },
    }));
  }

  async function waitForDelivery() {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }

  it('answers a message that the window posts to itself from its own origin', async () => {
    const method = jest.fn().mockResolvedValue('ok');
    cleanup = createPostMessageInterface({ method }, CHANNEL, window, true, true);

    postCall(window, window, window.location.origin);
    await waitForDelivery();

    expect(method).toHaveBeenCalled();
  });

  it.each(['null', 'file://'])('answers a message that a `file://` page posts to itself from the origin %s', async (
    origin,
  ) => {
    const page = openFilePage();
    const method = jest.fn().mockResolvedValue('ok');
    cleanup = createPostMessageInterface({ method }, CHANNEL, page, true, true);

    postCall(page, page, origin);
    await waitForDelivery();

    expect(method).toHaveBeenCalled();
  });

  it('ignores a message from another window even with the same origin', async () => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const method = jest.fn();
    cleanup = createPostMessageInterface({ method }, CHANNEL, window, true, true);

    postCall(window, frame.contentWindow!, window.location.origin);
    await waitForDelivery();

    expect(method).not.toHaveBeenCalled();
  });

  it('ignores a message that the window posts to itself from another origin', async () => {
    const method = jest.fn();
    cleanup = createPostMessageInterface({ method }, CHANNEL, window, true, true);

    postCall(window, window, 'https://attacker.example');
    await waitForDelivery();

    expect(method).not.toHaveBeenCalled();
  });

  it('ignores a message without a source even from the same origin', async () => {
    const method = jest.fn();
    cleanup = createPostMessageInterface({ method }, CHANNEL, window, true, true);

    postCall(window, undefined, window.location.origin);
    await waitForDelivery();

    expect(method).not.toHaveBeenCalled();
  });

  it('ignores a message without a source on a `file://` page', async () => {
    const page = openFilePage();
    const method = jest.fn();
    cleanup = createPostMessageInterface({ method }, CHANNEL, page, true, true);

    postCall(page, undefined, 'null');
    await waitForDelivery();

    expect(method).not.toHaveBeenCalled();
  });
});
