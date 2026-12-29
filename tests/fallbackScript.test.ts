beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  Reflect.deleteProperty(window, 'electron');
  document.documentElement.classList.remove('is-rendered');
  document.body.replaceChildren();
});

function loadFallback(userAgent: string) {
  jest.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  jest.isolateModules(() => {
    jest.requireActual('../public/fallbackScript.js');
  });
}

it.each([
  { hasPreload: true, userAgent: 'Mozilla/5.0' },
  { hasPreload: false, userAgent: 'Mozilla/5.0 Electron/35.0.0' },
])('suggests restarting Electron after five seconds (preload: $hasPreload)', ({ hasPreload, userAgent }) => {
  if (hasPreload) {
    Object.defineProperty(window, 'electron', { configurable: true, value: {} });
  }

  loadFallback(userAgent);
  jest.advanceTimersByTime(4999);
  expect(document.body.textContent).toBe('');

  jest.advanceTimersByTime(1);
  expect(document.body.textContent).toMatch(/restart/i);
  expect(document.body.textContent).not.toMatch(/browser|update/i);
});

it.each([
  ['Mozilla/5.0', 'It looks like your browser is outdated. \nTry to update it.'],
  ['Android', 'It looks like your browser is outdated. \nPlease update Google Chrome and Android WebView apps.'],
])('keeps the browser update message for %s', (userAgent, expected) => {
  loadFallback(userAgent);
  jest.advanceTimersByTime(5000);
  expect(document.body.textContent).toBe(expected);
});

it('shows no message when Electron renders before the timeout', () => {
  loadFallback('Mozilla/5.0 Electron/35.0.0');
  document.documentElement.classList.add('is-rendered');
  jest.advanceTimersByTime(5000);
  expect(document.body.textContent).toBe('');
});
