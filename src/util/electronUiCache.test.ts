import { GLOBAL_STATE_CACHE_KEY } from '../config';
import { reconcileUiCache } from './electronUiCache';

const PASSCODE_KEYS = ['encryptedMasterKey:auth-passcode', 'PasscodeAuth:salt', 'encryptedSecret#0-mainnet'];

const STORED_ACCOUNTS = {
  '0-mainnet': { type: 'ton', byChain: { ton: { address: 'first-address', index: 0, version: 'W5' } } },
  '1-mainnet': { type: 'view', byChain: { ton: { address: 'second-address', index: 0 } } },
};

const NEW_WALLET = { type: 'bip39', byChain: { ton: { address: 'new-address', index: 0 } } };

const CACHE = {
  stateVersion: 68,
  currentAccountId: '1-mainnet',
  accounts: {
    byId: {
      '0-mainnet': {
        title: 'Savings', type: 'mnemonic', byChain: { ton: { address: 'first-address', domain: 'me.ton' } },
      },
      '1-mainnet': { title: 'Watched', type: 'view', byChain: { ton: { address: 'second-address' } } },
    },
  },
  byAccountId: { '0-mainnet': { currentTokenSlug: 'toncoin' }, '1-mainnet': { currentTokenSlug: 'usdt' } },
  authTypes: ['passcode'],
  settings: {
    theme: 'dark',
    byAccountId: { '0-mainnet': { cardBackgroundNft: 'nft' }, '1-mainnet': {} },
    orderedAccountIds: ['1-mainnet', '0-mainnet'],
  },
};

function readCache() {
  return JSON.parse(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)!);
}

beforeEach(() => {
  localStorage.clear();
});

describe('reconcileUiCache', () => {
  it('leaves a cache that matches the file as it is, to the byte', () => {
    const json = JSON.stringify(CACHE, undefined, 1);
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, json);

    reconcileUiCache(STORED_ACCOUNTS, '1-mainnet', PASSCODE_KEYS);

    expect(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)).toBe(json);
  });

  it('recognizes saved and view wallets in a cache from before byChain', () => {
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify({
      ...CACHE,
      stateVersion: 45,
      accounts: {
        byId: {
          '0-mainnet': {
            type: 'mnemonic',
            title: 'Savings',
            addressByChain: { ton: 'first-address' },
            domainByChain: { ton: 'me.ton' },
          },
          '1-mainnet': { type: 'view', title: 'Watched', addressByChain: { ton: 'second-address' } },
        },
      },
    }));

    reconcileUiCache(STORED_ACCOUNTS, '0-mainnet', PASSCODE_KEYS);

    expect(readCache().accounts).toEqual(CACHE.accounts);
    expect(readCache().byAccountId).toEqual(CACHE.byAccountId);
  });

  it('keeps a Ledger wallet of a cache from before account types, with its title', () => {
    const stored = {
      ...STORED_ACCOUNTS,
      '0-mainnet': { type: 'ledger', byChain: { ton: { address: 'first-address', index: 3 } } },
    };
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify({
      ...CACHE,
      stateVersion: 36,
      accounts: {
        byId: {
          '0-mainnet': { isHardware: true, title: 'Ledger', addressByChain: { ton: 'first-address' } },
          '1-mainnet': { title: 'Watched', addressByChain: { ton: 'second-address' } },
        },
      },
    }));

    reconcileUiCache(stored, '0-mainnet', PASSCODE_KEYS);

    expect(readCache().accounts.byId['0-mainnet']).toEqual({
      type: 'hardware', title: 'Ledger', byChain: { ton: { address: 'first-address' } },
    });
    expect(readCache().byAccountId['0-mainnet']).toEqual(CACHE.byAccountId['0-mainnet']);
  });

  it('restores the committed selection after a quit before the UI cache was saved', () => {
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify(CACHE));

    reconcileUiCache(STORED_ACCOUNTS, '0-mainnet', PASSCODE_KEYS);

    expect(readCache()).toEqual({ ...CACHE, currentAccountId: '0-mainnet' });
  });

  it('follows a committed network switch without resetting other settings', () => {
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify(CACHE));

    reconcileUiCache({
      ...STORED_ACCOUNTS,
      '2-testnet': STORED_ACCOUNTS['0-mainnet'],
    }, '2-testnet', [...PASSCODE_KEYS, 'encryptedSecret#2-testnet']);

    expect(readCache().currentAccountId).toBe('2-testnet');
    expect(readCache().settings).toEqual({ ...CACHE.settings, isTestnet: true });
  });

  it('neither lists nor selects a wallet opened from search, which the cache leaves out', () => {
    const json = JSON.stringify(CACHE);
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, json);

    reconcileUiCache({
      ...STORED_ACCOUNTS,
      '7-mainnet': { type: 'view', byChain: { ton: { address: 'searched-address', index: 0 } } },
    }, '7-mainnet', PASSCODE_KEYS);

    expect(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)).toBe(json);
  });

  it('adds an account that the cache had no time to save, and changes nothing else', () => {
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify(CACHE));

    reconcileUiCache({
      ...STORED_ACCOUNTS,
      '2-mainnet': { type: 'ledger', byChain: { ton: { address: 'ledger-address', index: 3 } } },
    }, '1-mainnet', PASSCODE_KEYS);

    expect(readCache()).toEqual({
      ...CACHE,
      accounts: {
        byId: {
          ...CACHE.accounts.byId,
          '2-mainnet': {
            title: 'Ledger #1', type: 'hardware', byChain: { ton: { address: 'ledger-address', ledgerIndex: 3 } },
          },
        },
      },
      byAccountId: { ...CACHE.byAccountId, '2-mainnet': {} },
    });
  });

  it.each([false, true])(
    'neither lists nor selects a new wallet whose secret was never saved, when the cache is behind: %s',
    (isCacheBehind) => {
      const json = JSON.stringify(CACHE);
      localStorage.setItem(GLOBAL_STATE_CACHE_KEY, json);

      reconcileUiCache({
        ...STORED_ACCOUNTS,
        '2-mainnet': NEW_WALLET,
      }, '2-mainnet', PASSCODE_KEYS, isCacheBehind);

      expect(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)).toBe(json);
    },
  );

  it('asks to back up a wallet with secret words that the cache did not list', () => {
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify(CACHE));

    reconcileUiCache({
      ...STORED_ACCOUNTS,
      '2-mainnet': NEW_WALLET,
    }, '1-mainnet', [...PASSCODE_KEYS, 'encryptedSecret#2-mainnet']);

    expect(readCache().byAccountId).toEqual({ ...CACHE.byAccountId, '2-mainnet': { isBackupRequired: true } });
  });

  it.each([
    ['a cache that listed none', JSON.stringify({ stateVersion: 68, accounts: { byId: {} } })],
    ['no cache', undefined],
  ])('turns the app lock on when wallets from before the Enclave come into %s', (_, cache) => {
    if (cache) localStorage.setItem(GLOBAL_STATE_CACHE_KEY, cache);

    reconcileUiCache({
      '0-mainnet': { ...STORED_ACCOUNTS['0-mainnet'], mnemonicEncrypted: 'ciphertext' },
    }, '0-mainnet', []);

    expect(readCache()).toMatchObject({ isManualLockActive: true, settings: { isAppLockEnabled: true } });
  });

  it('turns the app lock on when protected wallets come into a cache of view wallets only', () => {
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify({
      stateVersion: 68, accounts: { byId: { '1-mainnet': CACHE.accounts.byId['1-mainnet'] } }, settings: {},
    }));

    reconcileUiCache(STORED_ACCOUNTS, '1-mainnet', PASSCODE_KEYS);

    expect(readCache()).toMatchObject({ isManualLockActive: true, settings: { isAppLockEnabled: true } });
  });

  it.each([
    ['an unlock method and view wallets only', {
      ...CACHE, accounts: { byId: { '1-mainnet': CACHE.accounts.byId['1-mainnet'] } },
    }, PASSCODE_KEYS],
    ['a wallet from before the Enclave', { ...CACHE, authTypes: undefined }, []],
  ])('leaves the app lock off that the user turned off in a cache with %s', (_, cache, enclaveKeys) => {
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify({
      ...cache, settings: { ...cache.settings, isAppLockEnabled: false },
    }));

    reconcileUiCache({
      '0-mainnet': { ...STORED_ACCOUNTS['0-mainnet'], mnemonicEncrypted: 'ciphertext' },
      '1-mainnet': STORED_ACCOUNTS['1-mainnet'],
      '2-mainnet': { ...NEW_WALLET, mnemonicEncrypted: 'ciphertext' },
    }, '1-mainnet', enclaveKeys);

    expect(readCache().accounts.byId['2-mainnet']).toBeDefined();
    expect(readCache().settings.isAppLockEnabled).toBe(false);
    expect(readCache().isManualLockActive).toBeUndefined();
  });

  it('turns the app lock on when wallets come into a cache that listed none', () => {
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify({
      stateVersion: 68, accounts: { byId: {} }, settings: { theme: 'dark' },
    }));

    reconcileUiCache(STORED_ACCOUNTS, '0-mainnet', PASSCODE_KEYS);

    expect(readCache()).toMatchObject({
      isManualLockActive: true, settings: { theme: 'dark', isAppLockEnabled: true },
    });
  });

  it.each(['0-mainnet', '1-mainnet'])(
    'keeps a listed wallet whose secret is gone and asks to recover it, with %s selected',
    (currentAccountId) => {
      localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify(CACHE));

      reconcileUiCache(STORED_ACCOUNTS, currentAccountId, ['encryptedMasterKey:auth-passcode', 'PasscodeAuth:salt']);

      expect(readCache()).toEqual({
        ...CACHE,
        currentAccountId,
        accounts: {
          byId: {
            ...CACHE.accounts.byId,
            '0-mainnet': { ...CACHE.accounts.byId['0-mainnet'], isRecoveryRequired: true },
          },
        },
      });
    },
  );

  it('adds a wallet whose secret is still a ciphertext from before the Enclave', () => {
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify(CACHE));

    reconcileUiCache({
      ...STORED_ACCOUNTS,
      '2-mainnet': { ...NEW_WALLET, mnemonicEncrypted: 'ciphertext' },
    }, '1-mainnet', PASSCODE_KEYS);

    expect(readCache().accounts.byId['2-mainnet']).toMatchObject({
      type: 'mnemonic', byChain: { ton: { address: 'new-address' } },
    });
  });

  it('removes an account that is gone from the file', () => {
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify(CACHE));

    reconcileUiCache({ '0-mainnet': STORED_ACCOUNTS['0-mainnet'] }, '0-mainnet', PASSCODE_KEYS);

    expect(readCache()).toEqual({
      ...CACHE,
      currentAccountId: '0-mainnet',
      accounts: { byId: { '0-mainnet': CACHE.accounts.byId['0-mainnet'] } },
      byAccountId: { '0-mainnet': CACHE.byAccountId['0-mainnet'] },
      settings: {
        ...CACHE.settings,
        byAccountId: { '0-mainnet': CACHE.settings.byAccountId['0-mainnet'] },
        orderedAccountIds: ['0-mainnet'],
      },
    });
  });

  it('removes a view wallet that the file holds under the same ID with other addresses', () => {
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify(CACHE));

    reconcileUiCache({
      ...STORED_ACCOUNTS,
      '1-mainnet': { type: 'view', byChain: { ton: { address: 'searched-address', index: 0 } } },
    }, '1-mainnet', PASSCODE_KEYS);

    expect(readCache()).toEqual({
      ...CACHE,
      currentAccountId: '0-mainnet',
      accounts: { byId: { '0-mainnet': CACHE.accounts.byId['0-mainnet'] } },
      byAccountId: { '0-mainnet': CACHE.byAccountId['0-mainnet'] },
      settings: {
        ...CACHE.settings,
        byAccountId: { '0-mainnet': CACHE.settings.byAccountId['0-mainnet'] },
        orderedAccountIds: ['0-mainnet'],
      },
    });
  });

  it('drops the profit or loss of a wallet that a new one replaces under its ID', () => {
    const pnlChange = { range: '1M', baseCurrency: 'USD', amount: 12.5, percent: 4 };
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify({
      ...CACHE,
      portfolio: { activeRange: '1M', pnlChangeByAccountId: { '0-mainnet': pnlChange, '1-mainnet': pnlChange } },
    }));

    reconcileUiCache({
      ...STORED_ACCOUNTS,
      '1-mainnet': { type: 'view', byChain: { ton: { address: 'other-address', index: 0 } } },
    }, '1-mainnet', PASSCODE_KEYS, true);

    expect(readCache().portfolio).toEqual({ activeRange: '1M', pnlChangeByAccountId: { '0-mainnet': pnlChange } });
  });

  it.each([
    ['ton', 'other-address', { isBackupRequired: true }],
    ['ledger', 'first-address', {}],
  ])('drops the previous wallet data when a %s wallet replaces it under the same ID', (type, address, state) => {
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify({
      ...CACHE, portfolio: { pnlChangeByAccountId: { '0-mainnet': { amount: 25 } } },
    }));

    reconcileUiCache({
      ...STORED_ACCOUNTS,
      '0-mainnet': { type, byChain: { ton: { address, index: 0 } } },
    }, '0-mainnet', PASSCODE_KEYS);

    const cache = readCache();
    expect(cache.accounts.byId['0-mainnet'].title).not.toBe('Savings');
    expect(cache.accounts.byId['0-mainnet'].byChain.ton.address).toBe(address);
    expect(cache.byAccountId).toEqual({ '0-mainnet': state, '1-mainnet': CACHE.byAccountId['1-mainnet'] });
    expect(cache.settings.byAccountId).toEqual({ '1-mainnet': {} });
    expect(cache.settings.orderedAccountIds).toEqual(['1-mainnet']);
    expect(cache.portfolio.pnlChangeByAccountId).toEqual({});
  });

  it('keeps the title and settings of an account that gains a chain', () => {
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify(CACHE));

    reconcileUiCache({
      ...STORED_ACCOUNTS,
      '0-mainnet': {
        type: 'ton',
        byChain: { ...STORED_ACCOUNTS['0-mainnet'].byChain, tron: { address: 'tron-address', index: 0 } },
      },
    }, '1-mainnet', PASSCODE_KEYS);

    expect(readCache().accounts.byId['0-mainnet']).toEqual({
      title: 'Savings',
      type: 'mnemonic',
      byChain: { ton: { address: 'first-address', domain: 'me.ton' }, tron: { address: 'tron-address' } },
    });
    expect(readCache().byAccountId).toEqual(CACHE.byAccountId);
  });

  it('brings the unlock methods in line with the Enclave records', () => {
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify(CACHE));

    reconcileUiCache(STORED_ACCOUNTS, '1-mainnet', [...PASSCODE_KEYS, 'encryptedMasterKey:auth-biometric']);

    expect(readCache()).toEqual({ ...CACHE, authTypes: ['passcode', 'biometric'] });
  });

  it('builds a locked cache from the file when the profile has none', () => {
    reconcileUiCache(STORED_ACCOUNTS, '1-mainnet', PASSCODE_KEYS);

    expect(readCache()).toEqual({
      stateVersion: expect.any(Number),
      currentAccountId: '1-mainnet',
      accounts: {
        byId: {
          '0-mainnet': {
            title: 'My Wallet', type: 'mnemonic', byChain: { ton: { address: 'first-address', version: 'W5' } },
          },
          '1-mainnet': { title: 'Wallet 1', type: 'view', byChain: { ton: { address: 'second-address' } } },
        },
      },
      byAccountId: { '0-mainnet': { isBackupRequired: true }, '1-mainnet': {} },
      authTypes: ['passcode'],
      isManualLockActive: true,
      settings: { isAppLockEnabled: true, isTestnet: false },
    });
  });

  it('leaves a wallet whose secret was never saved out of a cache built from the file', () => {
    reconcileUiCache({ ...STORED_ACCOUNTS, '2-mainnet': NEW_WALLET }, '2-mainnet', PASSCODE_KEYS);

    expect(Object.keys(readCache().accounts.byId)).toEqual(['0-mainnet', '1-mainnet']);
    expect(Object.keys(readCache().byAccountId)).toEqual(['0-mainnet', '1-mainnet']);
    expect(readCache().currentAccountId).toBe('0-mainnet');
  });

  it.each([
    [undefined, { address: 'new' }],
    [{ address: 'old' }, undefined],
    [{ address: 'old' }, { address: 'new' }],
  ])('updates cached 2FA from %j to %j without dropping the domain', (cachedMfa, mfa) => {
    const cached = CACHE.accounts.byId['0-mainnet'];
    localStorage.setItem(GLOBAL_STATE_CACHE_KEY, JSON.stringify({
      ...CACHE,
      accounts: {
        byId: {
          ...CACHE.accounts.byId,
          '0-mainnet': { ...cached, byChain: { ton: { ...cached.byChain.ton, mfa: cachedMfa } } },
        },
      },
    }));

    reconcileUiCache({
      ...STORED_ACCOUNTS,
      '0-mainnet': { type: 'ton', byChain: { ton: { address: 'first-address', index: 0, mfa } } },
    }, '1-mainnet', PASSCODE_KEYS);

    expect(readCache().accounts.byId['0-mainnet'].byChain.ton).toEqual({ ...cached.byChain.ton, mfa });
  });

  it('keeps the 2FA of a wallet in a cache built from the file', () => {
    const mfa = { address: 'mfa-address', user: { name: 'Alice', username: 'alice' } };

    reconcileUiCache({
      '0-mainnet': { type: 'ton', byChain: { ton: { address: 'first-address', index: 0, version: 'W5', mfa } } },
    }, '0-mainnet', PASSCODE_KEYS);

    expect(readCache().accounts.byId['0-mainnet'].byChain).toEqual({
      ton: { address: 'first-address', version: 'W5', mfa },
    });
  });

  it('builds no cache for a file without accounts', () => {
    reconcileUiCache({}, undefined, []);

    expect(localStorage.getItem(GLOBAL_STATE_CACHE_KEY)).toBeNull();
  });
});
