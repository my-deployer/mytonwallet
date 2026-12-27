import type { StoredWallet, WalletCopy } from './storedWallet';

import {
  checkContainsCopy, checkContainsDurableRecords, checkHasCompleteWallet, selectRepairRecords,
} from './storedWallet';

const TON = { address: 'ton-address', publicKey: 'ton-key', index: 0 };
const TRON = { address: 'tron-address', publicKey: 'tron-key', index: 0 };
const ACCOUNT = { type: 'bip39', byChain: { ton: TON } };
const ACCOUNTS = { '0-mainnet': ACCOUNT };
const PASSCODE = {
  'encryptedMasterKey:auth-passcode': 'wrapped',
  'PasscodeAuth:salt': 'salt',
  'PasscodeAuth:verifierSalt': 'verifier-salt',
  'PasscodeAuth:verifier': 'verifier',
};
const ENCLAVE = { ...PASSCODE, 'encryptedSecret#0-mainnet': 'ciphertext' };
const FAILURES = '2:1700000000000';
// SHA-256 of the ciphertext `removed`
const REMOVED_FINGERPRINT = 'e1f79758cc42e6fe6037941205d1fbc37f5780f13aa077d0ba8287fd93cecd52';

function buildWallet(sdk: Record<string, unknown>, enclave: Record<string, unknown> = {}): StoredWallet {
  return { sdk, enclave };
}

function buildCopy(
  sdk: Record<string, unknown>,
  enclave: Record<string, unknown> = {},
  { local = {}, lostKeys = {} }: { local?: Record<string, unknown>; lostKeys?: Partial<WalletCopy['lostKeys']> } = {},
): WalletCopy {
  return { sdk, enclave, local, lostKeys: { sdk: [], enclave: [], ...lostKeys } };
}

describe('a complete wallet', () => {
  it.each<[string, StoredWallet, boolean]>([
    ['an account whose secret the passcode unlocks', buildWallet({ accounts: ACCOUNTS }, ENCLAVE), true],
    ['an account whose secret the biometrics unlock', buildWallet({ accounts: ACCOUNTS }, {
      'encryptedMasterKey:auth-biometric': 'wrapped',
      'ElectronAuth:encryptedKeyMaterial': 'material',
      'encryptedSecret#0-mainnet': 'ciphertext',
    }), true],
    ['an unlock method of a later bundle', buildWallet({ accounts: ACCOUNTS }, {
      'encryptedMasterKey:auth-future': 'wrapped', 'encryptedSecret#0-mainnet': 'ciphertext',
    }), true],
    ['an account with its own encrypted mnemonic', buildWallet({
      accounts: { '0-mainnet': { ...ACCOUNT, mnemonicEncrypted: 'legacy' } },
    }), true],
    ['an account in the list of mnemonics from before the Enclave', buildWallet({
      accounts: ACCOUNTS, mnemonicsEncrypted: { '0-mainnet': 'legacy' },
    }), true],
    ['view and Ledger accounts without secrets', buildWallet({
      accounts: {
        '0-mainnet': { type: 'view', byChain: { ton: TON } },
        '1-mainnet': { type: 'ledger', byChain: { ton: TON } },
      },
    }), true],
    ['a mnemonic and a Ledger account', buildWallet({
      accounts: { ...ACCOUNTS, '1-mainnet': { type: 'ledger', byChain: { tron: TRON } } },
    }, ENCLAVE), true],
    ['a wallet of the legacy Core storage', buildWallet({ address: 'a', words: 'w', publicKey: 'k' }), true],
    ['accounts without an Enclave', buildWallet({ accounts: ACCOUNTS }), false],
    ['a secret without an unlock method', buildWallet({ accounts: ACCOUNTS }, {
      'encryptedSecret#0-mainnet': 'c',
    }), false],
    ['an empty secret', buildWallet({ accounts: ACCOUNTS }, { ...ENCLAVE, 'encryptedSecret#0-mainnet': '' }), false],
    ['a mnemonic account without a secret next to one with it', buildWallet({
      accounts: { ...ACCOUNTS, '1-mainnet': { type: 'ton', byChain: { ton: TON } } },
    }, ENCLAVE), false],
    ['an account without an address', buildWallet({ accounts: { '0-mainnet': { type: 'view', byChain: {} } } }), false],
    ['biometrics without the stored Electron key material', buildWallet({ accounts: ACCOUNTS }, {
      'encryptedMasterKey:auth-biometric': 'wrapped', 'encryptedSecret#0-mainnet': 'ciphertext',
    }), false],
    ['part of a wallet of the legacy Core storage', buildWallet({ address: 'a', publicKey: 'k' }), false],
    ['no wallet', buildWallet({ clientId: 'client' }), false],
    ['only a salt of a passcode', buildWallet({}, { 'PasscodeAuth:salt': 'salt' }), false],
  ])('%s', (_, wallet, isComplete) => {
    expect(checkHasCompleteWallet(wallet)).toBe(isComplete);
  });

  it.each(['PasscodeAuth:salt', 'PasscodeAuth:verifierSalt', 'PasscodeAuth:verifier'] as const)(
    'needs the %s of the passcode',
    (missing) => {
      const { [missing]: _missing, ...enclave } = ENCLAVE;

      expect(checkHasCompleteWallet(buildWallet({ accounts: ACCOUNTS }, enclave))).toBe(false);
    },
  );

  it.each([
    ['the wallets as fields of the account, before `byChain`', { type: 'ton', ton: { ...TON, type: 'ton' } }],
    ['a TON wallet as the account, before multichain', { address: 'ton-address', publicKey: 'ton-key' }],
  ])('finds the address in %s', (_, account) => {
    expect(checkHasCompleteWallet(buildWallet({ accounts: { '0-mainnet': account } }, ENCLAVE))).toBe(true);
  });
});

describe('the operation records of a copy', () => {
  const operation = { id: 'operation', secretHash: 'hash' };

  it.each<[string, Record<string, unknown>, Record<string, unknown>, boolean]>([
    ['a copy without these records', {}, { accounts: ACCOUNTS }, true],
    ['every record of the copy next to newer ones', {
      longOperations: { operation, later: { id: 'later' } },
    }, { longOperations: { operation } }, true],
    ['no operations in the file', {}, { longOperations: { operation } }, false],
    ['another secret for the same operation', {
      longOperations: { operation: { ...operation, secretHash: 'another hash' } },
    }, { longOperations: { operation } }, false],
    ['no operation of the copy', { longOperations: { later: { id: 'later' } } }, {
      longOperations: { operation },
    }, false],
    ['records of the copy that are not an object', { longOperations: { operation } }, {
      longOperations: [operation],
    }, false],
  ])('tells whether the file holds them: %s', (_, fileSdk, copySdk, isInFile) => {
    expect(checkContainsDurableRecords(buildWallet(fileSdk), buildCopy(copySdk))).toBe(isInFile);
  });
});

describe('the records that repair a wallet', () => {
  const stuck = buildWallet({ accounts: ACCOUNTS, stateVersion: 23 });

  it('takes the unlock method, the secrets of matching accounts and the Enclave records of the copy', () => {
    const copy = buildCopy(
      { accounts: { ...ACCOUNTS, '1-mainnet': { type: 'bip39', byChain: { ton: { address: 'other' } } } } },
      { ...ENCLAVE, 'encryptedSecret#1-mainnet': 'not in the file', 'encryptedSecret#2-mainnet': 'orphan' },
      { local: { 'enclave:passcodeFailures': FAILURES } },
    );

    expect(selectRepairRecords(stuck, copy)).toEqual({
      enclave: ENCLAVE,
      local: { 'enclave:passcodeFailures': FAILURES, 'enclave:pendingSecretRemovals': undefined },
    });
  });

  it.each([
    ['a chain the SDK of the file has added', { type: 'bip39', byChain: { ton: TON, tron: TRON } }, ACCOUNT],
    ['a chain only the copy has', ACCOUNT, { type: 'bip39', byChain: { ton: TON, tron: TRON } }],
    ['metadata the SDK has updated', ACCOUNT, { type: 'bip39', byChain: { ton: { ...TON, authToken: 'new' } } }],
    ['the format before `byChain` in the copy', ACCOUNT, { type: 'bip39', ton: { ...TON, type: 'ton' } }],
    ['a public key only one side has', ACCOUNT, { type: 'bip39', byChain: { ton: { address: 'ton-address' } } }],
    ['the TON-only kind of mnemonic', ACCOUNT, { type: 'ton', byChain: { ton: TON } }],
  ])('matches an account across %s', (_, fileAccount, copyAccount) => {
    const file = buildWallet({ accounts: { '0-mainnet': fileAccount } });
    const copy = buildCopy({ accounts: { '0-mainnet': copyAccount } }, ENCLAVE);

    expect(selectRepairRecords(file, copy)?.enclave).toEqual(ENCLAVE);
  });

  it.each([
    ['another address under the same ID', { type: 'bip39', byChain: { ton: { ...TON, address: 'other' } } }],
    ['another public key', { type: 'bip39', byChain: { ton: { ...TON, publicKey: 'other' } } }],
    ['no chain in common', { type: 'bip39', byChain: { tron: TRON } }],
    ['another kind of account', { type: 'view', byChain: { ton: TON } }],
    ['no account under the ID', undefined],
  ])('takes nothing from a copy with %s', (_, copyAccount) => {
    const copy = buildCopy({ accounts: { '0-mainnet': copyAccount } }, ENCLAVE);

    expect(selectRepairRecords(stuck, copy)).toBeUndefined();
  });

  it.each<[string, WalletCopy]>([
    ['no unlock method', buildCopy({ accounts: ACCOUNTS }, { 'encryptedSecret#0-mainnet': 'ciphertext' })],
    ['an Enclave record JSON cannot carry', buildCopy({ accounts: ACCOUNTS }, ENCLAVE, {
      lostKeys: { enclave: ['PasscodeAuth:salt'] },
    })],
    ['an account list JSON cannot carry', buildCopy({}, ENCLAVE, { lostKeys: { sdk: ['accounts'] } })],
  ])('takes nothing from a copy with %s', (_, copy) => {
    expect(selectRepairRecords(stuck, copy)).toBeUndefined();
  });

  it('takes the records from a copy that lost only a key unrelated to the wallet', () => {
    const copy = buildCopy({ accounts: ACCOUNTS }, ENCLAVE, { lostKeys: { sdk: ['oldCache'] } });

    expect(selectRepairRecords(stuck, copy)?.enclave).toEqual(ENCLAVE);
  });
});

describe('a copy in the wallet of the file', () => {
  const file = buildWallet({ accounts: ACCOUNTS }, ENCLAVE);

  it.each<[string, StoredWallet, WalletCopy]>([
    ['the Enclave records of the file, as the repair and Open Saved Wallets leave them', file, buildCopy({
      accounts: ACCOUNTS,
    }, ENCLAVE)],
    ['the encrypted mnemonic of an account that the file keeps too', buildWallet({
      accounts: { '0-mainnet': { ...ACCOUNT, mnemonicEncrypted: 'legacy' } },
    }), buildCopy({ accounts: { '0-mainnet': { ...ACCOUNT, mnemonicEncrypted: 'legacy' } } })],
    ['an account whose chains the file has more of', buildWallet({
      accounts: { '0-mainnet': { type: 'bip39', byChain: { ton: TON, tron: TRON } } },
    }, ENCLAVE), buildCopy({ accounts: ACCOUNTS }, ENCLAVE)],
    ['accounts without an Enclave', file, buildCopy({ accounts: ACCOUNTS })],
    ['the same mnemonics from before the Enclave', buildWallet({
      accounts: ACCOUNTS, mnemonicsEncrypted: { '0-mainnet': 'old' },
    }, ENCLAVE), buildCopy({ accounts: ACCOUNTS, mnemonicsEncrypted: { '0-mainnet': 'old' } })],
    ['a secret whose removal the copy left pending', file, buildCopy({ accounts: ACCOUNTS }, {
      ...ENCLAVE, 'encryptedSecret#5-mainnet': 'removed',
    }, {
      local: {
        'enclave:pendingSecretRemovals': JSON.stringify([{ id: '5-mainnet', fingerprint: REMOVED_FINGERPRINT }]),
      },
    })],
    ['nothing of a wallet, next to an empty file', buildWallet({}), buildCopy({ clientId: 'client' }, {}, {
      local: { 'enclave:passcodeFailures': FAILURES },
    })],
  ])('holds a copy with %s', async (_, fileWallet, copy) => {
    expect(await checkContainsCopy(fileWallet, copy)).toBe(true);
  });

  it.each<[string, StoredWallet, WalletCopy]>([
    ['only unlock records that the file lacks', buildWallet({}), buildCopy({}, PASSCODE)],
    ['only unlock records with a different salt', file, buildCopy({}, { ...PASSCODE, 'PasscodeAuth:salt': 'other' })],
    ['accounts with a different wrapped key and no secrets', buildWallet({ accounts: ACCOUNTS }, {
      ...PASSCODE, 'PasscodeAuth:salt': 'other', 'encryptedSecret#0-mainnet': 'another wallet',
    }), buildCopy({ accounts: ACCOUNTS }, { 'encryptedMasterKey:auth-passcode': 'stale' })],
    ['the secret of another wallet in the file under the same ID', buildWallet({ accounts: ACCOUNTS }, {
      ...ENCLAVE, 'encryptedSecret#0-mainnet': 'secret of another wallet',
    }), buildCopy({ accounts: ACCOUNTS }, ENCLAVE)],
    ['the same wallet under another password', file, buildCopy({ accounts: ACCOUNTS }, {
      ...PASSCODE, 'PasscodeAuth:salt': 'other', 'encryptedSecret#0-mainnet': 'other',
    })],
    ['another wrapped master key next to the same secret', file, buildCopy({ accounts: ACCOUNTS }, {
      ...ENCLAVE, 'encryptedMasterKey:auth-passcode': 'wrapped by another passcode',
    })],
    ['an unlock record the file lacks', file, buildCopy({ accounts: ACCOUNTS }, {
      ...ENCLAVE, 'encryptedMasterKey:auth-biometric': 'wrapped', 'ElectronAuth:encryptedKeyMaterial': 'material',
    })],
    ['an encrypted mnemonic of an account that differs from the file', buildWallet({
      accounts: { '0-mainnet': { ...ACCOUNT, mnemonicEncrypted: 'new' } },
    }), buildCopy({ accounts: { '0-mainnet': { ...ACCOUNT, mnemonicEncrypted: 'old' } } })],
    ['an encrypted mnemonic of an account whose secret the file keeps in the Enclave', file, buildCopy({
      accounts: { '0-mainnet': { ...ACCOUNT, mnemonicEncrypted: 'old' } },
    })],
    ['a chain the account of the file lacks', file, buildCopy({
      accounts: { '0-mainnet': { type: 'bip39', byChain: { ton: TON, tron: TRON } } },
    }, ENCLAVE)],
    ['an account the file lacks', file, buildCopy({
      accounts: { ...ACCOUNTS, '1-mainnet': { type: 'view', byChain: { ton: { address: 'other' } } } },
    })],
    ['another wallet under the same ID', file, buildCopy({
      accounts: { '0-mainnet': { type: 'bip39', byChain: { ton: { address: 'other' } } } },
    }, ENCLAVE)],
    ['a view account where the file has a mnemonic', file, buildCopy({
      accounts: { '0-mainnet': { type: 'view', byChain: { ton: TON } } },
    })],
    ['a file without a complete wallet', buildWallet({ accounts: ACCOUNTS }), buildCopy({ accounts: ACCOUNTS })],
    ['a secret of no account', file, buildCopy({ accounts: ACCOUNTS }, {
      ...ENCLAVE, 'encryptedSecret#5-mainnet': 'only copy',
    })],
    ['a secret alone', file, buildCopy({}, { 'encryptedSecret#0-mainnet': 'ciphertext' })],
    ['a secret whose pending removal is for another ciphertext under its ID', file, buildCopy({ accounts: ACCOUNTS }, {
      ...ENCLAVE, 'encryptedSecret#5-mainnet': 'new wallet',
    }, {
      local: {
        'enclave:pendingSecretRemovals': JSON.stringify([{ id: '5-mainnet', fingerprint: REMOVED_FINGERPRINT }]),
      },
    })],
    ['a value JSON cannot carry', file, buildCopy({ accounts: ACCOUNTS }, ENCLAVE, {
      lostKeys: { sdk: ['oldCache'] },
    })],
    ['an account list of an unknown format', file, buildCopy({ accounts: ['unknown'] })],
    ...[{ removed: 'only-copy' }, { '0-mainnet': 'different' }, 'unknown-format'].map((mnemonicsEncrypted) => [
      `the mnemonics from before the Enclave ${JSON.stringify(mnemonicsEncrypted)}`,
      buildWallet({ accounts: ACCOUNTS, mnemonicsEncrypted: { '0-mainnet': 'old' } }, ENCLAVE),
      buildCopy({ accounts: ACCOUNTS, mnemonicsEncrypted }),
    ] as [string, StoredWallet, WalletCopy]),
  ])('does not hold a copy with %s', async (_, fileWallet, copy) => {
    expect(await checkContainsCopy(fileWallet, copy)).toBe(false);
  });
});
