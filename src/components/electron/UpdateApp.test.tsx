import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';
import { setGlobal } from '../../global';

import type { AppReloadReason } from '../../global/types';
import { ElectronEvent } from '../../electron/types';

import { APP_NAME, PRODUCTION_URL } from '../../config';
import { INITIAL_STATE } from '../../global/initialState';
import Deferred from '../../util/Deferred';

import UpdateApp from './UpdateApp';

const FRAME_MS = 16;

let root: HTMLDivElement;
const listeners = new Map<ElectronEvent, VoidFunction>();
const installUpdate = jest.fn(() => Promise.resolve());
const reload = jest.fn();

beforeEach(() => {
  jest.useFakeTimers();
  root = document.createElement('div');
  document.body.append(root);

  window.electron = {
    getIsAutoUpdateEnabled: () => Promise.resolve(true),
    installUpdate,
    on(event, callback) {
      listeners.set(event, callback);
      return () => listeners.delete(event);
    },
  };

  // In jsdom, each reload reports a navigation error and leaves the current page in place
  const { error: reportError } = console;
  jest.spyOn(console, 'error').mockImplementation((error, ...args) => {
    if (String(error).includes('Not implemented: navigation')) {
      reload();
    } else {
      reportError(error, ...args);
    }
  });
});

afterEach(async () => {
  TeactDOM.render(undefined, root);
  await jest.advanceTimersByTimeAsync(FRAME_MS * 2);
  root.remove();
  window.electron = undefined;
  setGlobal(INITIAL_STATE);
  jest.restoreAllMocks();
  jest.clearAllMocks();
  jest.useRealTimers();
});

async function renderUpdate(appReloadReason?: AppReloadReason) {
  setGlobal({ ...INITIAL_STATE, isAppUpdateAvailable: !appReloadReason, appReloadReason });
  TeactDOM.render(<UpdateApp />, root);
  await jest.advanceTimersByTimeAsync(FRAME_MS * 4);

  return root.querySelector<HTMLElement>('[aria-busy]')!;
}

function simulateFade(button: HTMLElement) {
  const progress = button.querySelector('[aria-hidden="true"]')!;
  const fade = new Deferred();
  Object.assign(progress, { getAnimations: () => [{ finished: fade.promise }] });

  return { progress, fade };
}

it('renders progress before reloading without a transition', async () => {
  const button = await renderUpdate();
  button.click();
  await jest.advanceTimersByTimeAsync(FRAME_MS);

  expect(button.getAttribute('aria-busy')).toBe('true');
  expect(button.querySelector('.icon-spinner')).toBeTruthy();
  expect(reload).not.toHaveBeenCalled();

  await jest.advanceTimersByTimeAsync(FRAME_MS * 2);
  expect(reload).toHaveBeenCalledTimes(1);
});

it.each(['finish', 'cancel'] as const)('reloads once after fade %s and stays busy until navigation', async (event) => {
  const button = await renderUpdate();
  const action = button.querySelector('[aria-hidden="false"]')!;
  const { progress, fade } = simulateFade(button);
  expect(button.querySelector('.icon-spinner')).toBeNull();

  button.click();
  button.click();
  await jest.advanceTimersByTimeAsync(FRAME_MS * 2);

  expect(button.getAttribute('aria-busy')).toBe('true');
  expect(action.getAttribute('aria-hidden')).toBe('true');
  expect(action.textContent).toBe(`Update ${APP_NAME}`);
  expect(progress.getAttribute('aria-hidden')).toBe('false');
  expect(progress.textContent).toBe('Updating');
  expect(progress.querySelector('.icon-spinner')).toBeTruthy();
  expect(reload).not.toHaveBeenCalled();

  if (event === 'finish') {
    fade.resolve();
  } else {
    fade.reject(new DOMException('Transition cancelled', 'AbortError'));
  }

  await jest.advanceTimersByTimeAsync(FRAME_MS);
  expect(reload).toHaveBeenCalledTimes(1);

  listeners.get(ElectronEvent.UPDATE_ERROR)!();
  await jest.advanceTimersByTimeAsync(FRAME_MS * 2);
  button.click();
  await jest.advanceTimersByTimeAsync(500);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(button.getAttribute('aria-busy')).toBe('true');
  expect(installUpdate).not.toHaveBeenCalled();
});

it('does not reload after the button unmounts during the fade', async () => {
  const button = await renderUpdate();
  const { fade } = simulateFade(button);

  button.click();
  await jest.advanceTimersByTimeAsync(FRAME_MS * 3);
  TeactDOM.render(undefined, root);
  fade.resolve();
  await jest.advanceTimersByTimeAsync(FRAME_MS * 2);

  expect(reload).not.toHaveBeenCalled();
});

it('reloads once if the window is hidden during the fade', async () => {
  const button = await renderUpdate();
  const { fade } = simulateFade(button);

  button.click();
  await jest.advanceTimersByTimeAsync(FRAME_MS * 3);
  expect(reload).not.toHaveBeenCalled();

  jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  await jest.advanceTimersByTimeAsync(FRAME_MS);
  expect(reload).toHaveBeenCalledTimes(1);

  fade.resolve();
  await jest.advanceTimersByTimeAsync(FRAME_MS);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('allows retrying Reload App after a failed reload on an old shell', async () => {
  window.electron = {};
  const button = await renderUpdate('chunkLoadFailed');
  expect(button.querySelector('[aria-hidden="false"]')?.textContent).toBe('Reload App');

  reload.mockImplementationOnce(() => {
    throw new Error('Reload failed');
  });
  button.click();
  await jest.advanceTimersByTimeAsync(FRAME_MS * 4);
  expect(button.getAttribute('aria-busy')).toBe('false');

  button.click();
  await jest.advanceTimersByTimeAsync(FRAME_MS * 3);
  expect(button.getAttribute('aria-busy')).toBe('true');
  expect(reload).toHaveBeenCalledTimes(2);
});

it('prefers a downloaded package and unlocks after installation errors', async () => {
  const button = await renderUpdate('buildOutdated');
  listeners.get(ElectronEvent.UPDATE_DOWNLOADED)!();
  await jest.advanceTimersByTimeAsync(FRAME_MS * 2);

  installUpdate.mockRejectedValueOnce(new Error('Install failed'));
  button.click();
  await jest.advanceTimersByTimeAsync(FRAME_MS * 2);
  expect(button.getAttribute('aria-busy')).toBe('false');

  button.click();
  await jest.advanceTimersByTimeAsync(FRAME_MS * 2);
  expect(installUpdate).toHaveBeenCalledTimes(2);
  expect(button.getAttribute('aria-busy')).toBe('true');
  const spinner = button.querySelector('.icon-spinner');
  expect(spinner).toBeTruthy();
  expect(reload).not.toHaveBeenCalled();

  listeners.get(ElectronEvent.UPDATE_ERROR)!();
  await jest.advanceTimersByTimeAsync(FRAME_MS * 2);
  expect(button.getAttribute('aria-busy')).toBe('false');
  expect(button.querySelector('.icon-spinner')).toBe(spinner);
  expect(button.querySelector('[aria-hidden="false"]')?.textContent).toBe(`Update ${APP_NAME}`);

  await jest.advanceTimersByTimeAsync(200);
  expect(button.querySelector('.icon-spinner')).toBeNull();
});

it.each([false, true])('keeps the download site available without an installer (auto-update %s)', async (enabled) => {
  window.electron = {
    ...window.electron,
    getIsAutoUpdateEnabled: () => Promise.resolve(enabled),
    installUpdate: enabled ? undefined : installUpdate,
  };
  const open = jest.spyOn(window, 'open').mockImplementation(() => null); // eslint-disable-line no-null/no-null
  const button = await renderUpdate();
  listeners.get(ElectronEvent.UPDATE_DOWNLOADED)!();
  await jest.advanceTimersByTimeAsync(FRAME_MS * 2);

  button.click();
  await jest.advanceTimersByTimeAsync(FRAME_MS * 2);
  expect(open).toHaveBeenCalledWith(`${PRODUCTION_URL}/get`, '_blank', 'noopener');
  expect(button.getAttribute('aria-busy')).toBe('false');
  expect(reload).not.toHaveBeenCalled();
});
