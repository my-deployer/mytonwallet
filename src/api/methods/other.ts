import type { LangCode, Theme } from '../../global/types';
import type { StorageKey } from '../storages/types';
import type { ApiAnyDisplayError, ApiBaseCurrency, ApiChain } from '../types';

import {
  APP_ENV, APP_VERSION, IS_AIR_APP, IS_ANDROID_DIRECT, IS_EXTENSION, IS_GRAMWALLET,
} from '../../config';
import { setIsAppFocused } from '../../util/focusAwareDelay';
import { getLogs as getStoredLogs, logDebugError } from '../../util/logs';
import { getOnRampAddressByChain } from '../../util/rampCurrencies';
import { pause } from '../../util/schedulers';
import chains from '../chains';
import { buildBackendAuthToken } from '../chains/ton/backendAuth';
import { fetchStoredAccounts, fetchStoredWallet, updateStoredWallet } from '../common/accounts';
import { callBackendGet } from '../common/backend';
import { getIsTinyAsrEnabled } from '../common/cache';
import { getHyperliquidInfoUsage } from '../common/hyperliquidInfo';
import { prepareTinyAsr } from '../common/other';
import { hexToBytes } from '../common/utils';
import { SEC } from '../constants';
import { getEnvironment } from '../environment';
import { handleServerError } from '../errors';
import { confirmLegacyCoreMigration as confirmLegacyCoreMigrationInStorage } from '../migrations/legacyCore';
import { storage } from '../storages';

import RECEIVE_GRADIENT_SVGS from '../../assets/receiveGradientSvgs';

/**
 * A `NO_EXTRA_FEATURES` build leaves out the inlined SVG set, which is presentation data that headless
 * embedders with their own receive screen do not use.
 */
function requireReceiveGradientSvgs() {
  // Inline `process.env` makes the branch statically false in that build, where `plugins/disabledImports.ts`
  // replaces the SVG set with a stub
  if (process.env.NO_EXTRA_FEATURES !== '1') {
    return RECEIVE_GRADIENT_SVGS;
  }

  throw new Error('Receive backgrounds are not supported in this build');
}

export async function getBackendAuthToken(accountId: string, enclaveToken: string) {
  const accountWallet = await fetchStoredWallet(accountId, 'ton');
  let { authToken } = accountWallet;
  const { publicKey } = accountWallet;

  if (!authToken) {
    const privateKey = await chains.ton.fetchPrivateKeyString(accountId, enclaveToken);
    if (!privateKey) {
      throw new Error(`Failed to export the private key for account ${accountId} to build the backend auth token`);
    }

    authToken = buildBackendAuthToken(hexToBytes(privateKey));

    await updateStoredWallet(accountId, 'ton', {
      authToken,
    });
  }

  // The backend reads the key from the chain and falls back to this one for an account it does not
  // see as active, a state the stored flag latches on and never returns from.
  if (publicKey) {
    authToken += `:${publicKey}`;
  }

  return authToken;
}

export async function fetchAccountConfigForDebugPurposesOnly() {
  try {
    const [accounts, stateVersion, mnemonicsEncrypted] = await Promise.all([
      fetchStoredAccounts(),
      storage.getItem('stateVersion'),
      storage.getItem('mnemonicsEncrypted' as StorageKey),
    ]);

    return JSON.stringify({ accounts, stateVersion, mnemonicsEncrypted });
  } catch (err) {
    logDebugError('fetchAccountConfigForDebugPurposesOnly', err);

    return undefined;
  }
}

export function ping() {
  return true;
}

export function confirmLegacyCoreMigration() {
  if (!IS_EXTENSION || !IS_GRAMWALLET) {
    throw new Error('Legacy Core Wallet migration is unavailable in this build');
  }
  return confirmLegacyCoreMigrationInStorage();
}

export { getStoredBackendAuthToken } from '../common/backendAuth';
export { setIsAppFocused };

export function getLogs(): ReturnType<typeof getStoredLogs> {
  const logs = getStoredLogs();
  if (process.env.NO_EXTRA_FEATURES !== '1') {
    return [...logs, {
      time: Date.now(), level: 'debug', message: 'Hyperliquid /info totals',
      args: [JSON.stringify(getHyperliquidInfoUsage())],
    }];
  }
  return logs;
}

export function setBaseCurrency(currency: ApiBaseCurrency) {
  getEnvironment().baseCurrency = currency;
}

export function getLangCode() {
  return storage.getItem('langCode') as Promise<LangCode | undefined>;
}

export async function setLangCode(langCode: LangCode) {
  getEnvironment().langCode = langCode;
  await storage.setItem('langCode', langCode);
  if (IS_AIR_APP || getIsTinyAsrEnabled()) void prepareTinyAsr(langCode).catch(() => undefined);
}

export async function getMoonpayOnrampUrl({
  chain,
  addressByChain,
  buyUsdc,
  theme,
  currency,
}: {
  chain: ApiChain;
  addressByChain?: Partial<Record<ApiChain, string>>;
  buyUsdc?: string;
  theme: Theme;
  currency: ApiBaseCurrency;
}) {
  try {
    const result = await callBackendGet<{ url: string; buyUsdc?: string }>('/onramp-url', {
      chain,
      buyUsdc,
      addressByChain: addressByChain && JSON.stringify(getOnRampAddressByChain(addressByChain)),
      theme,
      currency: currency.toLowerCase(),
    });
    // A server predating targeted purchases returns a generic ETH checkout.
    if (buyUsdc && result.buyUsdc !== buyUsdc) throw new Error('USDC purchase unavailable');
    return result;
  } catch (err) {
    logDebugError('getMoonpayOnrampUrl', err);

    return handleServerError(err);
  }
}

export async function getMoonpayOfframpUrl({
  chain,
  address,
  theme,
  currency,
  amount,
  baseUrl,
}: {
  chain: ApiChain;
  address: string;
  theme: Theme;
  currency: ApiBaseCurrency;
  amount: string;
  baseUrl: string;
}) {
  try {
    return await callBackendGet<{ url: string }>('/offramp-url', {
      chain,
      address,
      theme,
      currency: currency.toLowerCase(),
      amount,
      baseUrl,
    });
  } catch (err) {
    logDebugError('getMoonpayOfframpUrl', err);

    return handleServerError(err);
  }
}

export function waitForLedgerApp(
  chain: ApiChain,
  options: {
    timeout?: number;
    attemptPause?: number;
  } = {},
): Promise<boolean | { error: ApiAnyDisplayError }> {
  const { timeout = 1.25 * SEC, attemptPause = 0.125 * SEC } = options;

  let hasTimedOut = false;

  const waitForDeadline = async () => {
    await pause(timeout);
    hasTimedOut = true;
    return false;
  };

  const checkApp = async () => {
    while (!hasTimedOut) {
      try {
        const result = await chains[chain].getIsLedgerAppOpen();
        if (typeof result === 'object' && 'error' in result) return result;

        if (result) {
          return true;
        }
      } catch (err) {
        logDebugError('waitForLedgerApp', chain, err);
      }

      await pause(attemptPause);
    }

    return false;
  };

  return Promise.race([waitForDeadline(), checkApp()]);
}

export function getEnvironmentVariables() {
  return {
    appEnv: APP_ENV,
    appVersion: APP_VERSION,
    isAndroidDirect: IS_ANDROID_DIRECT,
  };
}

export async function renderBlurredReceiveBg(
  chain: ApiChain,
  opts?: {
    width?: number;
    height?: number;
    blurPx?: number;
    quality?: number;
    overlay?: string;
    scale?: number;
  },
): Promise<string> {
  const { width = 412, height = 422, blurPx = 24, quality = 0.85, overlay = '#ffffff', scale = 1 } = opts ?? {};

  const svg = requireReceiveGradientSvgs()[chain];

  const svgBlob = new Blob([svg], {
    type: 'image/svg+xml;charset=utf-8',
  });

  const url = URL.createObjectURL(svgBlob);

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';

    img.onload = () => {
      try {
        const outW = Math.max(1, Math.round(width * scale));
        const outH = Math.max(1, Math.round(height * scale));
        const padW = outW + 2 * blurPx;
        const padH = outH + 2 * blurPx;

        const padCanvas = document.createElement('canvas');
        padCanvas.width = padW;
        padCanvas.height = padH;

        const padCtx = padCanvas.getContext('2d');
        if (!padCtx) {
          reject(new Error('2D context not available'));
          return;
        }

        padCtx.filter = `blur(${blurPx}px)`;
        padCtx.drawImage(img, 0, 0, padW, padH);
        padCtx.filter = 'none';

        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;

        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('2D context not available'));
          return;
        }

        ctx.drawImage(padCanvas, blurPx, blurPx, outW, outH, 0, 0, outW, outH);

        // Overlay tint color (blur overlay effect)
        if (overlay) {
          ctx.globalCompositeOperation = 'source-over';
          ctx.fillStyle = overlay;
          ctx.fillRect(0, 0, outW, outH);
        }

        // Export
        canvas.toBlob(
          async (blob) => {
            if (!blob) {
              reject(new Error('Canvas toBlob failed'));
              return;
            }

            try {
              const dataUrl = await blobToDataURL(blob);
              resolve(dataUrl);
            } catch (e) {
              reject(e);
            } finally {
              URL.revokeObjectURL(url);
            }
          },
          'image/jpeg',
          quality,
        );
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(err);
      }
    };

    img.onerror = (e) => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to load SVG in Image element'));
    };

    img.src = url;
  });
}

/** Convert Blob -> data URL */
async function blobToDataURL(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);

  // Convert to base64 without stack overflows for large images
  let binary = '';
  const chunkSize = 0x8000; // 32KB
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  const base64 = btoa(binary);
  return `data:${blob.type};base64,${base64}`;
}
