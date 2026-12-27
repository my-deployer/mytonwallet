type TelegramEvent = 'activated' | 'deactivated';

let isDocumentHidden = false;
let telegramHandlers: Partial<Record<TelegramEvent, NoneToVoidFunction>>;

Object.defineProperty(document, 'hidden', { configurable: true, get: () => isDocumentHidden });

function setDocumentHidden(isHidden: boolean) {
  isDocumentHidden = isHidden;
  document.dispatchEvent(new Event('visibilitychange'));
}

async function loadBackgroundMode(isTelegramApp: boolean) {
  jest.resetModules();
  jest.doMock('../config', () => ({ IS_TELEGRAM_APP: isTelegramApp }));
  telegramHandlers = {};
  jest.doMock('./telegram', () => ({
    getTelegramAppAsync: () => Promise.resolve({
      isActive: true,
      onEvent: (event: TelegramEvent, handler: NoneToVoidFunction) => {
        telegramHandlers[event] = handler;
      },
    }),
  }));
  const module = await import('./backgroundMode');
  await Promise.resolve();
  return module;
}

beforeEach(() => {
  isDocumentHidden = false;
});

it('hides the page with its tab, not with its focus', async () => {
  const { getIsPageHidden, getIsInBackground } = await loadBackgroundMode(false);

  window.dispatchEvent(new Event('blur'));
  expect(getIsInBackground()).toBe(true);
  expect(getIsPageHidden()).toBe(false);

  setDocumentHidden(true);
  expect(getIsPageHidden()).toBe(true);
  setDocumentHidden(false);
  expect(getIsPageHidden()).toBe(false);
});

it('hides a Mini App that Telegram deactivates or whose browser tab is switched away', async () => {
  const { getIsPageHidden } = await loadBackgroundMode(true);
  expect(getIsPageHidden()).toBe(false);

  telegramHandlers.deactivated!();
  expect(getIsPageHidden()).toBe(true);
  telegramHandlers.activated!();
  expect(getIsPageHidden()).toBe(false);

  setDocumentHidden(true);
  expect(getIsPageHidden()).toBe(true);
  telegramHandlers.activated!();
  expect(getIsPageHidden()).toBe(true);
});
