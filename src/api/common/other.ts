import type { Storage } from '../storages/types';
import type { ApiInitArgs } from '../types';
import type { ApiFetchEstimateDieselResult } from '../types';

import {
  APP_ENV, BRILLIANT_API_BASE_URL, IS_AIR_APP, IS_EXPLORER, IS_EXTENSION, IS_TELEGRAM_APP,
} from '../../config';
import { randomBytes } from '../../util/random';
import { forbidConcurrency } from '../../util/schedulers';
import { isWebFunnelOrigin } from '../../util/webFunnel';
import { callWindow } from '../../util/windowProvider/connector';
import { getEnvironment } from '../environment';
import { getCurrentStorage, storage } from '../storages';
import idb from '../storages/idb';
import { mutateWebFunnelStorage } from '../storages/webFunnel';
import { initializeWebClientState } from '../storages/webFunnelState';
import { getIsTinyAsrEnabled } from './cache';

export const DIESEL_NOT_AVAILABLE: ApiFetchEstimateDieselResult = {
  status: 'not-available',
  nativeAmount: 0n,
  remainingFee: 0n,
  realFee: 0n,
};

let clientId: string | undefined;
let referrer: string | undefined;

export function getAccountConfigPreferences() {
  const { langCode, baseCurrency } = getEnvironment() ?? {};
  return { langCode, baseCurrency };
}

export async function initClientId(args?: ApiInitArgs) {
  if (args && isWebFunnelClient(args, getCurrentStorage())) {
    const candidate = Buffer.from(randomBytes(10)).toString('hex');
    const saved = await mutateWebFunnelStorage((items) => initializeWebClientState(items, candidate, {
      ...args.webFunnel!, hasExistingState: args.webFunnel!.hasExistingState || Boolean(args.accountIds?.length),
    }));
    clientId = saved.clientId;
    referrer = saved.referrer;
    return;
  }
  if (!clientId) {
    [clientId, referrer] = await Promise.all([
      storage.getItem('clientId'),
      storage.getItem('referrer'),
    ]);
  }

  if (clientId) {
    const parts = clientId.split(':', 1);
    if (referrer && referrer !== parts[1]) {
      clientId = `${parts[0]}:${referrer}`;
      void storage.setItem('clientId', clientId);
    }
  } else {
    const hex = Buffer.from(randomBytes(10)).toString('hex');
    clientId = `${hex}:${referrer ?? ''}`;
    void storage.setItem('clientId', clientId);
  }
}

const TINY_ASR_FLAG_KEY = `tinyAsrEnabled:${APP_ENV}:${encodeURIComponent(BRILLIANT_API_BASE_URL)}` as const;

let savedAirDictationMode: boolean | undefined;

export const saveAirDictationMode = forbidConcurrency(async (enabled: boolean) => {
  if (savedAirDictationMode === enabled) return;
  try {
    await storage.setItem(TINY_ASR_FLAG_KEY, enabled);
    savedAirDictationMode = enabled;
  } catch {
    savedAirDictationMode = undefined;
    // Drop stale cloud permission until a later poll can persist local mode.
    if (enabled) await storage.removeItem(TINY_ASR_FLAG_KEY);
  }
});

// Air must distinguish an explicit cloud configuration from a cold start without a network.
export async function getAirDictationMode() {
  const enabled = getIsTinyAsrEnabled();
  if (enabled !== undefined) return enabled;
  const saved = await storage.getItem(TINY_ASR_FLAG_KEY);
  return getIsTinyAsrEnabled() ?? (typeof saved === 'boolean' ? saved : undefined);
}

let preparationVersion = 0;

export async function prepareTinyAsr(langCode?: string) {
  const version = ++preparationVersion;
  const enabled = IS_AIR_APP ? await getAirDictationMode() : getIsTinyAsrEnabled();
  const lang = enabled ? langCode || await storage.getItem('langCode') : undefined;
  if (version !== preparationVersion) return;
  return callWindow('prepareLocalDictation', lang);
}

export function getClientId() {
  return clientId!;
}

export function isWebFunnelClient(args: ApiInitArgs, runtimeStorage: Storage) {
  return Boolean(args.webFunnel) && !args.isElectron && !args.isIosApp && !args.isAndroidApp
    && !IS_AIR_APP && !IS_EXPLORER && !IS_EXTENSION && !IS_TELEGRAM_APP
    && isWebFunnelOrigin(self.location.origin) && runtimeStorage === idb;
}
