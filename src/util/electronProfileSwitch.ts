import { getActions } from '../global';

import { persistCache } from '../global/cache';
import { getWalletSaveErrorMessage } from '../global/helpers/errors';
import { handOverUiCache } from './electronUiCache';
import { logDebugError } from './logs';

export async function switchAutoUpdates(isAutoUpdateEnabled: boolean, isAutomatic = false) {
  try {
    if (!isAutomatic) persistCache();
    await handOverUiCache();
  } catch (err) {
    logDebugError('Electron: could not hand the UI cache over', err);
    if (!isAutomatic) getActions().showError({ error: getWalletSaveErrorMessage(err) });

    return undefined;
  }

  let isSwitching: boolean | undefined;
  try {
    const setIsAutoUpdateEnabled = window.electron?.setIsAutoUpdateEnabled;
    if (setIsAutoUpdateEnabled) isSwitching = await setIsAutoUpdateEnabled(isAutoUpdateEnabled, isAutomatic) !== false;
  } catch (err) {
    logDebugError('Electron: the Auto-Updates switch failed', err);
  }

  if (!isSwitching && !isAutomatic) getActions().showError({ error: '$auto_updates_switch_failed' });

  return isSwitching;
}
