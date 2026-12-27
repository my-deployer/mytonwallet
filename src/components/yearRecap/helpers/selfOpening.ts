import type { GlobalState } from '../../../global/types';

import { isBackgroundModeActive } from '../../../hooks/useBackgroundMode';

import { getIsAnyMenuOpen } from '../../ui/Menu';
import { getIsAnyModalOpen } from '../../ui/Modal';

/**
 * Whether the stories of a counted recap may open with no tap now: Home is the screen in front, the app is unlocked
 * and on the screen, and neither a window, a menu nor the open search stands over Home
 */
export function getCanOpenStoriesBySelf(global: GlobalState, isHomeActive?: boolean) {
  return Boolean(isHomeActive) && !global.isAppLockActive && !global.search?.isOpen && !isBackgroundModeActive()
    && !getIsAnyModalOpen() && !getIsAnyMenuOpen();
}
