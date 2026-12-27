import { ACTIVE_TAB_STORAGE_KEY, IS_EXPLORER, IS_TELEGRAM_APP } from '../config';
import { IS_ELECTRON, IS_LEDGER_EXTENSION_TAB } from './windowEnvironment';

const IS_DISABLED = IS_LEDGER_EXTENSION_TAB || IS_ELECTRON || IS_TELEGRAM_APP || IS_EXPLORER;

const INTERVAL = 2000;

const tabKey = String(Date.now() + Math.random());

if (!IS_DISABLED) {
  localStorage.setItem(ACTIVE_TAB_STORAGE_KEY, tabKey);
}

let interval: number | undefined;

/** Tells whether a later tab has taken over, which the listener may learn only in a while */
export function getIsTabReplaced() {
  if (IS_DISABLED) return false;

  const activeTabKey = localStorage.getItem(ACTIVE_TAB_STORAGE_KEY);

  return Boolean(activeTabKey) && activeTabKey !== tabKey;
}

export function setActiveTabChangeListener(callback: NoneToVoidFunction) {
  if (IS_DISABLED) return;

  window.clearInterval(interval);
  interval = window.setInterval(() => {
    if (localStorage.getItem(ACTIVE_TAB_STORAGE_KEY) === tabKey) return;

    window.clearInterval(interval);
    callback();
  }, INTERVAL);
}
