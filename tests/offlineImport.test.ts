import { mnemonicToSeedSync } from 'bip39';

import type { ApiNetwork } from '../src/api/types';

import { DEFAULT_WALLET_VERSION } from '../src/config';

jest.mock('../src/api/chains/ton/wallet', () => {
  const actual = jest.requireActual('../src/api/chains/ton/wallet');
  const { ApiServerError: ApiServerErrorActual } = jest.requireActual('../src/api/errors');

  return {
    ...actual,
    pickBestWallet: jest.fn(() => {
      throw new ApiServerErrorActual('offline');
    }),
    pickBestWalletVersion: jest.fn(() => {
      throw new ApiServerErrorActual('offline');
    }),
  };
});

jest.mock('../src/api/chains/solana/wallet', () => {
  const actual = jest.requireActual('../src/api/chains/solana/wallet');
  const { ApiServerError: ApiServerErrorActual } = jest.requireActual('../src/api/errors');

  return {
    ...actual,
    getWalletBalance: jest.fn(() => {
      throw new ApiServerErrorActual('offline');
    }),
    getWalletLastTransaction: jest.fn(() => {
      throw new ApiServerErrorActual('offline');
    }),
  };
});

jest.mock('../src/api/chains/evm/wallet', () => {
  const actual = jest.requireActual('../src/api/chains/evm/wallet');
  const { ApiServerError: ApiServerErrorActual } = jest.requireActual('../src/api/errors');

  return {
    ...actual,
    getWalletBalance: jest.fn(() => {
      throw new ApiServerErrorActual('offline');
    }),
    getWalletLastTransaction: jest.fn(() => {
      throw new ApiServerErrorActual('offline');
    }),
  };
});

import { getWalletFromBip39Seed as getEvmWalletFromBip39Seed } from '../src/api/chains/evm/auth';
import { getWalletBalance as getEvmWalletBalance } from '../src/api/chains/evm/wallet';
import { getWalletFromBip39Seed as getSolanaWalletFromBip39Seed } from '../src/api/chains/solana/auth';
import { getWalletBalance as getSolanaWalletBalance } from '../src/api/chains/solana/wallet';
import { getWalletFromBip39Seed, getWalletFromMnemonic, getWalletFromPrivateKey } from '../src/api/chains/ton/auth';

describe('Offline wallet import fallbacks', () => {
  const seedBip39 = mnemonicToSeedSync(
    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
  );

  test('TON: getWalletFromMnemonic falls back to default version when network calls fail', async () => {
    const wallet = await getWalletFromMnemonic('mainnet' as ApiNetwork, Array(24).fill('abandon'));
    expect(wallet.version).toBe(DEFAULT_WALLET_VERSION);
    expect(wallet.address).toBeTruthy();
    expect(wallet.publicKey).toBeTruthy();
  });

  test('TON: getWalletFromPrivateKey falls back to default version when network calls fail', async () => {
    const wallet = await getWalletFromPrivateKey('mainnet' as ApiNetwork, '00'.repeat(32));
    expect(wallet.version).toBe(DEFAULT_WALLET_VERSION);
    expect(wallet.address).toBeTruthy();
    expect(wallet.publicKey).toBeTruthy();
  });

  test('TON: getWalletFromBip39Seed falls back when network calls fail', async () => {
    const wallets = await getWalletFromBip39Seed('mainnet' as ApiNetwork, seedBip39);
    expect(wallets.length).toBeGreaterThan(0);
    expect(wallets[0].version).toBe(DEFAULT_WALLET_VERSION);
    expect(wallets[0].derivation?.index).toBe(0);
  });

  // EVM and Solana discovery throws offline: the import repeats it, then takes the chain's offline default wallet
  // and warns about the chain (`discoverChainWallets` in src/api/methods/auth.ts)
  test.each([
    ['ApiServerError', undefined],
    ['TypeError', new TypeError('Failed to fetch')],
  ])('Solana: getWalletFromBip39Seed throws on a %s from RPC, and derives offline on request', async (_, error) => {
    if (error) {
      (getSolanaWalletBalance as jest.Mock).mockImplementationOnce(() => {
        throw error;
      });
    }

    await expect(getSolanaWalletFromBip39Seed('mainnet' as ApiNetwork, seedBip39)).rejects.toThrow();

    const wallets = await getSolanaWalletFromBip39Seed('mainnet' as ApiNetwork, seedBip39, undefined, true);
    expect(wallets.length).toBeGreaterThan(0);
    expect(wallets[0].address).toBeTruthy();
    expect(wallets[0].derivation?.index).toBe(0);
  });

  test.each([
    ['ApiServerError', undefined],
    ['TypeError', new TypeError('Failed to fetch')],
  ])('EVM: getWalletFromBip39Seed throws on a %s from RPC, and derives offline when told to', async (_, error) => {
    if (error) {
      (getEvmWalletBalance as jest.Mock).mockImplementationOnce(() => {
        throw error;
      });
    }

    await expect(getEvmWalletFromBip39Seed('ethereum', 'mainnet' as ApiNetwork, seedBip39)).rejects.toThrow();

    const wallets = await getEvmWalletFromBip39Seed(
      'ethereum', 'mainnet' as ApiNetwork, seedBip39, undefined, true,
    );
    expect(wallets.length).toBeGreaterThan(0);
    expect(wallets[0].address).toBeTruthy();
    expect(wallets[0].derivation?.index).toBe(0);
  });

  test('TON: non-ApiServerError is not swallowed by offline fallback', async () => {
    const { pickBestWallet } = await import('../src/api/chains/ton/wallet');
    (pickBestWallet as unknown as jest.Mock).mockImplementationOnce(() => {
      throw new Error('boom');
    });

    await expect(getWalletFromMnemonic('mainnet' as ApiNetwork, Array(24).fill('abandon')))
      .rejects
      .toThrow('boom');
  });
});
