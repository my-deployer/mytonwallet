import type { ApiAccountAny, ApiBip39Account } from '../types';
import { ApiCommonError } from '../types';

import chains from '../chains';
import { fetchStoredAccount, fetchStoredAccounts, updateStoredAccount } from '../common/accounts';
import { getBackendHold, holdBackendRequests } from '../common/backendHold';
import { getMnemonic, getMnemonics, mnemonicToBip39Seed } from '../common/mnemonic';
import { createSubWallet, initAuth, runSecretMigrations } from './auth';

jest.mock('../../util/chain', () => ({
  ...jest.requireActual('../../util/chain'),
  getSupportedChains: () => ['ton', 'arc'],
}));
jest.mock('../chains', () => ({
  __esModule: true,
  default: { arc: { getWalletFromBip39Seed: jest.fn() } },
}));
jest.mock('../chains/ton', () => ({}));
jest.mock('../common/accounts', () => ({
  fetchStoredAccount: jest.fn(),
  fetchStoredAccounts: jest.fn(),
  updateStoredAccount: jest.fn(),
}));
jest.mock('../common/mnemonic', () => ({
  getMnemonic: jest.fn(),
  getMnemonics: jest.fn(),
  mnemonicToBip39Seed: jest.fn(() => new Uint8Array(64)),
}));
jest.mock('../common/tokens', () => ({}));
jest.mock('../db', () => ({}));
jest.mock('../environment', () => ({}));
const mockStoredValues = new Map<string, unknown>();
jest.mock('../storages', () => {
  const storage = {
    getItem: (key: string) => Promise.resolve(mockStoredValues.get(key)),
    setItem: (key: string, value: unknown) => Promise.resolve(void mockStoredValues.set(key, value)),
  };
  return { storage, getCurrentStorage: () => storage };
});
jest.mock('./accounts', () => ({}));
jest.mock('./dapps', () => ({}));
jest.mock('./other', () => ({}));
jest.mock('./polling', () => ({}));

const tonWallet: ApiBip39Account['byChain']['ton'] = {
  address: 'ton-address',
  publicKey: 'ton-public-key',
  authToken: 'existing-auth-token',
  version: 'W5',
  index: 0,
  derivation: { path: 'ton-path', index: 0 },
};
const arcWallet: ApiBip39Account['byChain']['arc'] = {
  address: 'arc-address',
  publicKey: 'arc-public-key',
  index: 0,
  derivation: { path: 'evm-path', index: 0 },
};
const telegramWallet: ApiBip39Account['byChain']['ton'] = {
  ...tonWallet,
  address: 'telegram-address',
  version: 'telegram',
};

let accounts: Record<string, ApiAccountAny>;
const onUpdate = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  mockStoredValues.clear();
  accounts = {
    '1-mainnet': { type: 'bip39', byChain: { ton: tonWallet } },
    '2-mainnet': { type: 'bip39', byChain: { ton: tonWallet } },
    '3-mainnet': { type: 'bip39', byChain: { ton: tonWallet, arc: arcWallet } },
    '4-mainnet': { type: 'view', byChain: { ton: { address: 'view-address', index: 0, version: 'W5' } } },
    '5-mainnet': { type: 'bip39', byChain: { ton: telegramWallet } },
  };
  jest.mocked(fetchStoredAccounts).mockImplementation(() => Promise.resolve(accounts));
  jest.mocked(fetchStoredAccount).mockImplementation((accountId) => Promise.resolve(accounts[accountId] as any));
  jest.mocked(updateStoredAccount).mockImplementation((accountId, partial) => {
    accounts[accountId] = { ...accounts[accountId], ...partial } as ApiAccountAny;
    return Promise.resolve();
  });
  // The secret of `1-mainnet` was never saved, so the Enclave leaves it out
  jest.mocked(getMnemonics).mockResolvedValue({ '2-mainnet': ['test', 'mnemonic'] });
  jest.mocked(chains.arc.getWalletFromBip39Seed).mockResolvedValue([arcWallet]);
  initAuth(onUpdate);
});

it('reads the secrets of every account the migration needs in one call', async () => {
  await expect(runSecretMigrations('enclave-token')).resolves.toBeUndefined();

  expect(getMnemonics).toHaveBeenCalledTimes(1);
  expect(getMnemonics).toHaveBeenCalledWith(['1-mainnet', '2-mainnet'], 'enclave-token');
});

it('upgrades an account whose secret it read and leaves the one without a secret as it was', async () => {
  const orphan = accounts['1-mainnet'];

  await runSecretMigrations('enclave-token');

  expect(mnemonicToBip39Seed).toHaveBeenCalledWith(['test', 'mnemonic']);
  expect(chains.arc.getWalletFromBip39Seed).toHaveBeenCalledWith('mainnet', expect.any(Uint8Array), undefined, true);
  expect(accounts['2-mainnet'].byChain.arc).toEqual(arcWallet);
  expect(accounts['1-mainnet']).toBe(orphan);
  expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({
    type: 'updateAccount', accountId: '2-mainnet', chain: 'arc', address: 'arc-address',
  }));
});

it('does not multichain-upgrade view or Telegram Wallet accounts', async () => {
  delete accounts['1-mainnet'];
  delete accounts['2-mainnet'];

  await expect(runSecretMigrations('enclave-token')).resolves.toBeUndefined();

  expect(getMnemonics).not.toHaveBeenCalled();
  expect(chains.arc.getWalletFromBip39Seed).not.toHaveBeenCalled();
  expect(updateStoredAccount).not.toHaveBeenCalled();
});

it('creates a sub-wallet from the parent the running migration has upgraded', async () => {
  let finishDerivation!: (wallets: [typeof arcWallet]) => void;
  jest.mocked(chains.arc.getWalletFromBip39Seed).mockReturnValueOnce(new Promise((resolve) => {
    finishDerivation = resolve;
  }) as any);
  let parentChains: string[] | undefined;
  jest.mocked(getMnemonic).mockImplementation(() => {
    parentChains = Object.keys(accounts['2-mainnet'].byChain);
    return Promise.resolve(undefined);
  });

  const run = runSecretMigrations('enclave-token');
  const creation = createSubWallet('2-mainnet', 'enclave-token');
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(parentChains).toBeUndefined();

  finishDerivation([arcWallet]);
  await Promise.all([run, creation]);

  expect(parentChains).toEqual(['ton', 'arc']);
});

describe('the storage migration the upgrade belongs to', () => {
  it('finishes once no account needs its secret', async () => {
    mockStoredValues.set('stateVersion', 23);
    jest.mocked(getMnemonics).mockResolvedValue({
      '1-mainnet': ['test', 'mnemonic'],
      '2-mainnet': ['test', 'mnemonic'],
    });

    await runSecretMigrations('enclave-token');

    expect(mockStoredValues.get('stateVersion')).toBe(24);
  });

  it('finishes even though an account has no secret to upgrade it with', async () => {
    mockStoredValues.set('stateVersion', 23);

    await runSecretMigrations('enclave-token');

    expect(mockStoredValues.get('stateVersion')).toBe(24);
  });

  it('finishes with a private-key wallet, which has no other chain to derive', async () => {
    mockStoredValues.set('stateVersion', 23);
    accounts = { '2-mainnet': accounts['2-mainnet'] };
    jest.mocked(getMnemonics).mockResolvedValue({ '2-mainnet': ['a'.repeat(64)] });

    await runSecretMigrations('enclave-token');

    expect(chains.arc.getWalletFromBip39Seed).not.toHaveBeenCalled();
    expect(mockStoredValues.get('stateVersion')).toBe(24);
  });

  it('stays pending when a chain fails to derive, for the next unlock to retry', async () => {
    mockStoredValues.set('stateVersion', 23);
    jest.mocked(getMnemonics).mockResolvedValue({ '2-mainnet': ['test', 'mnemonic'] });
    jest.mocked(chains.arc.getWalletFromBip39Seed).mockRejectedValue(new Error('chunk failed'));

    await runSecretMigrations('enclave-token');

    expect(mockStoredValues.get('stateVersion')).toBe(23);
    expect(getBackendHold()).toBeUndefined();
  });

  it('finishes with no account to upgrade', async () => {
    mockStoredValues.set('stateVersion', 23);
    accounts = { '4-mainnet': accounts['4-mainnet'] };

    await runSecretMigrations('enclave-token');

    expect(mockStoredValues.get('stateVersion')).toBe(24);
  });

  it('stays pending and lets the held backend requests go when the token is refused', async () => {
    mockStoredValues.set('stateVersion', 23);
    jest.mocked(getMnemonics).mockResolvedValue(undefined);
    holdBackendRequests();
    const hold = getBackendHold();

    await expect(runSecretMigrations('enclave-token'))
      .resolves.toEqual({ error: ApiCommonError.InvalidPassword });

    await expect(hold).resolves.toBeUndefined();
    expect(getBackendHold()).toBeUndefined();
    expect(mockStoredValues.get('stateVersion')).toBe(23);
  });
});
