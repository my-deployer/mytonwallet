import './global/actions';
import './global/init';
import './util/handleError';
import './util/bigintPatch';

import type { VirtualElement } from './lib/teact/teact';
import React from './lib/teact/teact';
import TeactDOM from './lib/teact/teact-dom';
import { getActions, getGlobal, getPromiseActions } from './global';

import type { ElectronStorageNotices } from './util/electronWalletStartup';

import {
  DEBUG, IS_EXPLORER, IS_TELEGRAM_APP, SHOULD_RENDER_TEST_IDS, STRICTERDOM_ENABLED, THEME_DEFAULT,
  WALLET_STORAGE_MARK_KEY,
} from './config';
import { requestMutation } from './lib/fasterdom/fasterdom';
import { enableStrict } from './lib/fasterdom/stricterdom';
import { prepareTokenIdMigration } from './global/cache';
import { betterView } from './util/betterView';
import { addChunkLoadErrorListener } from './util/chunkLoading';
import { matchTokenActionPath } from './util/deeplink/tokenAction';
import { initE2eHooks } from './util/e2eHooks';
import { initElectron } from './util/electron';
import { initExtensionWindow } from './util/extensionWindow';
import { initFocusScrollController } from './util/focusScroll';
import { forceLoadFonts } from './util/fonts';
import { probeIndexedDb } from './util/indexedDbLoss';
import { logDebug, logSelfXssWarnings } from './util/logs';
import { pause } from './util/schedulers';
import { checkStorageEngine, flushStorageEngineMark } from './util/storageEngineGuard';
import switchTheme from './util/switchTheme';
import { initTelegramApp } from './util/telegram';
import {
  IS_ELECTRON, IS_ELECTRON_ENGINE, IS_LEDGER_EXTENSION_TAB, setupDocumentEnvironment,
} from './util/windowEnvironment';

import { preloadCardArtwork } from './hooks/useCardArtwork';

import App from './components/App';
import ElectronHeader from './components/electron/ElectronHeader';
import StorageGuardScreen from './components/StorageGuardScreen';

import './styles/index.scss';

if (process.env.IS_EXTENSION) {
  initExtensionWindow();
}

if (DEBUG) {
  // eslint-disable-next-line no-console
  console.log('>>> INIT');
}

if (STRICTERDOM_ENABLED) {
  enableStrict();
}

if (IS_ELECTRON) {
  void initElectron();
}

if (IS_TELEGRAM_APP) {
  void initTelegramApp();
}

if (SHOULD_RENDER_TEST_IDS) {
  initE2eHooks();
}

initFocusScrollController();

addChunkLoadErrorListener(() => {
  getActions().checkAppBuild();
});

void (async () => {
  if (IS_EXPLORER) {
    const { pathname } = window.location;
    if (pathname.startsWith('/news/')) {
      const { default: ExplorerNews } = await import('./components/ExplorerNews');
      renderInsteadOfApp(<ExplorerNews />);
      return;
    }

    if (matchTokenActionPath(pathname)) {
      const { default: ExplorerInstall } = await import('./components/ExplorerInstall');
      renderInsteadOfApp(<ExplorerInstall />);
      return;
    }
  }

  const storageEngineCheck = IS_ELECTRON_ENGINE ? await checkStorageEngine() : 'passed';

  if (storageEngineCheck !== 'passed') {
    renderInsteadOfApp(<StorageGuardScreen reason={storageEngineCheck} />);
    return;
  }

  await flushStorageEngineMark();

  let electronNotices: ElectronStorageNotices | undefined;
  if (IS_ELECTRON) {
    const { startElectronWalletStorage, WalletStorageGuard } = await import('./util/electronWalletDesktop');
    const electronStart = await startElectronWalletStorage(() => renderInsteadOfApp(<ElectronHeader withTitle />));

    if ('screen' in electronStart) {
      const { screen } = electronStart;
      if (screen.reason === 'walletStorageDamaged') {
        renderInsteadOfApp(<WalletStorageGuard damagedCopyPaths={screen.damagedCopyPaths} />);
      } else {
        renderInsteadOfApp(<StorageGuardScreen reason={screen.reason} />);
      }
      return;
    }

    if ('isSwitchingProfile' in electronStart) return;

    electronNotices = electronStart.notices;
  } else if (IS_ELECTRON_ENGINE && localStorage.getItem(WALLET_STORAGE_MARK_KEY)) {
    renderInsteadOfApp(<StorageGuardScreen reason="walletStorageUnavailable" />);
    return;
  } else {
    await probeIndexedDb();
  }

  try {
    await prepareTokenIdMigration();
    await getPromiseActions().init();
  } catch {
    renderInsteadOfApp(<StorageGuardScreen reason="walletStorageUnavailable" />);
    return;
  }

  const { currentAccountId, settings } = getGlobal();
  const card = currentAccountId && settings.byAccountId[currentAccountId]?.cardBackgroundNft;
  const artwork = card && preloadCardArtwork(card);

  // Connecting to the API from remote tabs creates excessive polling in the API.
  // The remote tab doesn't need the API anyway.
  if (!IS_LEDGER_EXTENSION_TAB) {
    getActions().initApi();
  } else {
    logDebug('API was not initialized because it was connected from a detached tab');
  }

  if (DEBUG) {
    // eslint-disable-next-line no-console
    console.log('>>> START INITIAL RENDER');
  }

  // Give a cached card a few frames to decode before the first paint. A cache miss must not hold up startup.
  if (artwork) await Promise.race([artwork, pause(50)]);

  requestMutation(() => {
    TeactDOM.render(
      <App />,
      document.getElementById('root')!,
    );

    forceLoadFonts();
    betterView();
  });

  if (DEBUG) {
    // eslint-disable-next-line no-console
    console.log('>>> FINISH INITIAL RENDER');
  }

  if (electronNotices?.hasSwitchFailed) {
    getActions().showError({ error: '$auto_updates_switch_failed' });
  }

  if (electronNotices?.repairError) {
    getActions().showError({ error: electronNotices.repairError });
  }

  document.addEventListener('dblclick', () => {
    // eslint-disable-next-line no-console
    console.warn('GLOBAL STATE', getGlobal());
  });

  if (window.top === window) {
    logSelfXssWarnings();
  }
})();

function renderInsteadOfApp(screen: VirtualElement) {
  requestMutation(() => {
    switchTheme(THEME_DEFAULT);
    setupDocumentEnvironment();

    // Without `is-rendered` the fallback script takes the page for one that failed to start
    document.documentElement.classList.add('is-rendered');

    TeactDOM.render(screen, document.getElementById('root')!);
  });
}
