import type { GlobalState } from '../../types';

import { DEFAULT_PRICE_CURRENCY, IS_AIR_APP, IS_EXPLORER, IS_EXTENSION, IS_GRAMWALLET } from '../../../config';
import { getIsInBackground } from '../../../util/backgroundMode';
import { captureBrowserWebFunnel, setupWebFunnelRetry } from '../../../util/captureWebFunnel';
import { getApiStorageConfig } from '../../../util/electronWalletStorage';
import { reportIndexedDbLoss } from '../../../util/indexedDbLoss';
import { captureBrowserAttribution, getDesktopAttribution } from '../../../util/installAttribution';
import { mapValues } from '../../../util/iteratees';
import { logDebug, logDebugError } from '../../../util/logs';
import { IS_ELECTRON, IS_WEB } from '../../../util/windowEnvironment';
import { callApi, initApi } from '../../../api';
import { settleAccountSecretRemovals } from '../../helpers/accountSecrets';
import { removeTemporaryAccount } from '../../helpers/auth';
import { loadStartupExploreCatalog } from '../../helpers/exploreCatalog';
import { reconcileStoredAccounts } from '../../helpers/storedAccounts';
import { addActionHandler, getGlobal, setGlobal } from '../../index';
import {
  selectAccount,
  selectCanCaptureDesktopAttribution,
  selectCurrentAccountId,
  selectIsTransportEnabled,
  selectNewestActivityTimestamps,
} from '../../selectors';
import { noteStartupActivation } from './auth';

function getLaunchAttribution(params: URLSearchParams, global: GlobalState) {
  if (IS_EXTENSION) return undefined;
  if (IS_ELECTRON) {
    return !IS_EXPLORER && selectCanCaptureDesktopAttribution(global) ? getDesktopAttribution(params) : undefined;
  }
  if (IS_WEB && !IS_AIR_APP && ['http:', 'https:'].includes(location.protocol)) {
    return captureBrowserAttribution();
  }
  return { channel: params.get('utm_source') ?? undefined };
}

addActionHandler('initApi', async (global, actions) => {
  logDebug('initApi action called');
  const accountIds = global.accounts?.byId
    ? Object.keys(global.accounts.byId).filter((accountId) => accountId !== global.currentTemporaryViewAccountId)
    : [];
  void reportIndexedDbLoss(accountIds.map((accountId) => global.accounts!.byId[accountId].type), global.authTypes);
  const params = new URLSearchParams(window.location.search);
  initApi(actions.apiUpdate, {
    isElectron: IS_ELECTRON,
    isIosApp: false,
    isAndroidApp: false,
    agentOverride: 'v2',
    langCode: global.settings.langCode,
    baseCurrency: global.settings.baseCurrency,
    isTransportEnabled: selectIsTransportEnabled(global),
    // `App` reports a lost focus once it renders
    isAppFocused: true,
    referrer: params.get('r') ?? undefined,
    ...getLaunchAttribution(params, global),
    accountIds,
    webFunnel: await captureBrowserWebFunnel(accountIds.length > 0),
    storage: getApiStorageConfig(),
  }, () => {
    const currentGlobal = getGlobal();
    const accountId = selectCurrentAccountId(currentGlobal);
    const account = accountId ? selectAccount(currentGlobal, accountId) : undefined;
    return {
      preferences: {
        langCode: currentGlobal.settings.langCode,
        baseCurrency: currentGlobal.settings.baseCurrency,
        isAppFocused: !getIsInBackground(),
      },
      current: accountId && account ? {
        accountId,
        type: account.type,
        addressByChain: mapValues(account.byChain, (wallet) => wallet.address),
        newestActivityTimestamps: selectNewestActivityTimestamps(currentGlobal, accountId),
      } : undefined,
      isLegacyCoreMigrationCompleted: currentGlobal.isLegacyCoreMigrationCompleted,
    };
  });

  const reconciliation = reconcileStoredAccounts(settleAccountSecretRemovals()).catch((err) => {
    logDebugError('reconcileStoredAccounts', err);
    return false;
  });
  if (!IS_EXPLORER) void loadStartupExploreCatalog();

  setupWebFunnelRetry(() => {
    void callApi('retryWebFirstLaunch');
  });

  const [isCurrentAccountReplaced] = await Promise.all([reconciliation, callApi('waitDataPreload')]);
  // Properly handle temporary account cleanup
  if (global.currentTemporaryViewAccountId) {
    await removeTemporaryAccount(global.currentTemporaryViewAccountId);
  }
  global = getGlobal();

  if (!global.isDerivationsSynced) {
    // Migration to add derivations to the client
    const isDerivationsMigrationNeeded = Object.values(global.accounts?.byId ?? {})
      .filter((e) => Object.values(e.byChain).length > 1)
      .some((account) => Object.entries(account.byChain)
        .some(([_, acc]) => !acc?.derivation));

    if (isDerivationsMigrationNeeded) {
      await callApi('loadAccountsDerivations');
      global = getGlobal();
    }

    global = { ...global, isDerivationsSynced: true };
    setGlobal(global);
  }

  // Accounts restored from the cache may lack the TON wallet version, so it is copied from the worker storage.
  // View accounts of non-wallet contracts have no version and repeat this on every start, which costs one storage read.
  const accountIdsWithoutVersion = Object.entries(global.accounts?.byId ?? {})
    .filter(([, { byChain }]) => byChain.ton && !byChain.ton.version)
    .map(([accountId]) => accountId);
  if (accountIdsWithoutVersion.length) {
    void callApi('loadAccountsWalletVersions', accountIdsWithoutVersion);
  }

  const { currentAccountId } = global;

  // The SDK of the Gram Wallet extension activates the account by itself, but only the one it is initialized with
  if (!currentAccountId || (IS_EXTENSION && IS_GRAMWALLET && !isCurrentAccountReplaced)) return;

  const newestActivityTimestamps = selectNewestActivityTimestamps(global, currentAccountId);

  noteStartupActivation(currentAccountId);
  void callApi('activateAccount', currentAccountId, newestActivityTimestamps);
});

addActionHandler('resetApiSettings', (global, actions, params) => {
  const isDefaultEnabled = !params?.areAllDisabled;

  if (IS_EXTENSION) {
    actions.toggleTonProxy({ isEnabled: false });
  }
  if (IS_EXTENSION || IS_ELECTRON) {
    actions.toggleDeeplinkHook({ isEnabled: isDefaultEnabled });
  }
  actions.changeBaseCurrency({ currency: DEFAULT_PRICE_CURRENCY });
});
