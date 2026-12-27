import '../util/bigintPatch';
import './actions/apiUpdates/initial';

import React from '../lib/teact/teact';
import TeactDOM from '../lib/teact/teact-dom';

import { ACTIVE_TAB_STORAGE_KEY, GLOBAL_STATE_CACHE_KEY, TOKEN_MIGRATION_JOURNAL_KEY } from '../config';
import { pause } from '../util/schedulers';
import { initCache, loadCache, persistCache } from './cache';
import { getGlobal, getPromiseActions, setGlobal } from './index';
import { INITIAL_STATE } from './initialState';

import TopActions from '../components/main/sections/Actions/TopActions';
import MfaRecoveryWarning from '../components/main/sections/Warnings/MfaRecoveryWarning';
import WalletExtensionWarning from '../components/main/sections/Warnings/WalletExtensionWarning';

const ACCOUNT_ID = '0-mainnet';

it.each(['inProgress', 'readyToFinish'] as const)(
  'restores %s before the SDK responds and persists a later cancellation', async (phase) => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    try {
      setGlobal({
        ...INITIAL_STATE,
        currentAccountId: ACCOUNT_ID,
        settings: { ...INITIAL_STATE.settings, animationLevel: 0 },
        accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: { ton: { address: 'EQwallet' } } } } },
        byAccountId: { [ACCOUNT_ID]: {} },
      });
      const recovery = { phase, blockedUntil: 4_000_000_000, isGasSufficient: true };
      await getPromiseActions().apiUpdate({
        type: 'updateAccount', accountId: ACCOUNT_ID, chain: 'ton', mfaRecovery: recovery,
      });
      persistCache();

      setGlobal(loadCache(INITIAL_STATE));
      TeactDOM.render(<><TopActions isActive /><MfaRecoveryWarning /></>, root);
      await pause(50);
      expect(root.textContent).toContain('Someone started removing your 2FA');
      expect(Array.from(root.querySelectorAll('button'), (button) => button.textContent)).not.toContain('Send');

      await getPromiseActions().apiUpdate({
        type: 'updateAccount', accountId: ACCOUNT_ID, chain: 'ton',
        mfaRecovery: { ...recovery, phase: 'cooldown' },
      });
      await pause(50);
      expect(root.textContent).not.toContain('Someone started removing your 2FA');
      expect(Array.from(root.querySelectorAll('button'), (button) => button.textContent)).toContain('Send');
      persistCache();

      const restarted = loadCache(INITIAL_STATE);
      expect(restarted.byAccountId[ACCOUNT_ID].mfaRecovery?.phase).toBe('cooldown');
      setGlobal(restarted);
      await pause(50);
      expect(root.textContent).not.toContain('Someone started removing your 2FA');
      expect(Array.from(root.querySelectorAll('button'), (button) => button.textContent)).toContain('Send');
    } finally {
      TeactDOM.render(undefined, root);
      root.remove();
      localStorage.clear();
    }
  },
);

it('restores an extension warning, replaces its severity and clears the persisted warning', async () => {
  const root = document.createElement('div');
  document.body.appendChild(root);
  try {
    setGlobal({
      ...INITIAL_STATE,
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: { ton: { address: 'EQwallet' } } } } },
      byAccountId: { [ACCOUNT_ID]: {} },
    });
    await getPromiseActions().apiUpdate({
      type: 'updateAccount', accountId: ACCOUNT_ID, chain: 'ton',
      extensionState: { hasUnknownExtension: true, isSignatureAllowed: true },
    });
    persistCache();
    setGlobal(loadCache(INITIAL_STATE));
    TeactDOM.render(<WalletExtensionWarning />, root);
    await pause(50);
    expect(root.textContent).toContain('Unknown Extension Connected');
    await getPromiseActions().apiUpdate({
      type: 'updateAccount', accountId: ACCOUNT_ID, chain: 'ton',
      extensionState: { hasUnknownExtension: true, isSignatureAllowed: false },
    });
    await pause(50);
    expect(root.textContent).toContain('Potential Scam Wallet');
    await getPromiseActions().apiUpdate({
      type: 'updateAccount', accountId: ACCOUNT_ID, chain: 'ton',
      extensionState: { hasUnknownExtension: false, isSignatureAllowed: true },
    });
    persistCache();
    setGlobal(loadCache(INITIAL_STATE));
    await pause(50);
    expect(root.textContent).toBe('');
  } finally {
    TeactDOM.render(undefined, root);
    root.remove();
  }
});

it('saves the last changes when the page hides, but not in a replaced tab or after signing out', async () => {
  initCache();
  setGlobal({
    ...INITIAL_STATE,
    currentAccountId: ACCOUNT_ID,
    accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: { ton: { address: 'EQwallet' } } } } },
    byAccountId: { [ACCOUNT_ID]: {} },
  });
  try {
    await getPromiseActions().afterSignIn();
    setGlobal({ ...getGlobal(), settings: { ...getGlobal().settings, areTinyTransfersHidden: false } });
    expect(loadCache(INITIAL_STATE).settings.areTinyTransfersHidden).toBe(true);

    window.dispatchEvent(new Event('pagehide'));
    expect(loadCache(INITIAL_STATE).settings.areTinyTransfersHidden).toBe(false);

    // Another tab has taken over, and what it saved is newer
    localStorage.setItem(ACTIVE_TAB_STORAGE_KEY, 'later-tab');
    setGlobal({ ...getGlobal(), settings: { ...getGlobal().settings, areTinyTransfersHidden: true } });
    window.dispatchEvent(new Event('pagehide'));
    expect(loadCache(INITIAL_STATE).settings.areTinyTransfersHidden).toBe(false);

    await getPromiseActions().afterSignOut({ shouldReset: true });
    window.dispatchEvent(new Event('pagehide'));
    expect(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)).toBeNull();
    expect(localStorage.getItem(TOKEN_MIGRATION_JOURNAL_KEY)).toBeNull();
  } finally {
    localStorage.clear();
  }
});
