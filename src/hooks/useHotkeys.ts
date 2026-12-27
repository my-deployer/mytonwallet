import { useEffect } from '../lib/teact/teact';

import { createCallbackManager } from '../util/callbacks';
import { getIsTextField } from '../util/domEvents';
import { getHotkeyMatcher } from '../util/parseHotkey';

const handlers = createCallbackManager();
document.documentElement.addEventListener('keydown', handlers.runCallbacks);

export function useHotkeys(hotkeys?: Record<string, (e: KeyboardEvent) => void>) {
  useEffect(() => {
    if (!hotkeys) {
      return undefined;
    }

    const entries = Object.entries(hotkeys);

    function handleKeyDown(e: KeyboardEvent) {
      if (!shouldFireEvent(e)) {
        return;
      }

      entries.forEach(([hotkey, handler]) => {
        if (getHotkeyMatcher(hotkey)(e)) {
          handler(e);
        }
      });
    }

    return handlers.addCallback(handleKeyDown);
  }, [hotkeys]);
}

function shouldFireEvent(e: KeyboardEvent) {
  if (e.target instanceof HTMLElement) {
    return !getIsTextField(e.target);
  }

  return true;
}
