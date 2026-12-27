import { Address } from '@ton/core';

import type { ApiBip39Account, ApiChain } from '../types';

import { isBackendAuthTokenValid } from '../chains/ton/backendAuth';
import { fetchStoredAccount } from '../common/accounts';
import {
  addSubWallet, createSubWallet, getWalletVariants, importMnemonic, importNewWalletVersion, importPrivateKey, initAuth,
} from './auth';

// PBKDF2 is the external crypto boundary of the BIP-39 seed. The words reach it through `bip39`, which runs
// `@noble/hashes`, and through `ethers`, which runs Node's `crypto` here
jest.mock('@noble/hashes/pbkdf2', () => {
  const actual = jest.requireActual('@noble/hashes/pbkdf2');
  return { ...actual, pbkdf2: jest.fn(actual.pbkdf2), pbkdf2Async: jest.fn(actual.pbkdf2Async) };
});
// `bip39` hands out a copy of the PBKDF2 output, and that copy is the seed the operation wipes
jest.mock('bip39', () => {
  const actual = jest.requireActual('bip39');
  return { ...actual, mnemonicToSeedSync: jest.fn(actual.mnemonicToSeedSync) };
});
jest.mock('../storages', () => {
  const items = new Map();
  const storage = {
    getItem: jest.fn((key) => Promise.resolve(items.get(key))),
    setItem: jest.fn((key, value) => {
      items.set(key, value);
      return Promise.resolve();
    }),
    mutateItem: jest.fn((key, mutate) => {
      const value = mutate(items.get(key));
      items.set(key, value);
      return Promise.resolve(value);
    }),
    removeItem: jest.fn((key) => {
      items.delete(key);
      return Promise.resolve();
    }),
  };
  return { storage, getCurrentStorage: () => storage };
});
jest.mock('./polling', () => ({ addPollingAccount: jest.fn() }));
jest.mock('./accounts', () => ({ activateAccount: jest.fn() }));
jest.mock('../common/walletEvents', () => ({ reportWalletAdded: jest.fn() }));
jest.mock('../common/tokens', () => ({ sendUpdateTokens: jest.fn() }));
// The Enclave hands the words over through the native bridge
jest.mock('../../util/windowProvider/connector', () => ({
  callWindow: jest.fn((method: string) => Promise.resolve(method === 'exportSecret'
    ? 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
    : undefined)),
}));
jest.mock('../transport', () => ({
  ...jest.requireActual('../transport'),
  getWalletAssetsViaDataSource: jest.fn(() => Promise.resolve({})),
}));
// Discovery repeats after a pause, which the tests skip
jest.mock('../../util/schedulers', () => ({
  ...jest.requireActual('../../util/schedulers'), pause: jest.fn(() => Promise.resolve()),
}));
jest.mock('../../util/logs', () => ({
  ...jest.requireActual('../../util/logs'), logDebug: jest.fn(), logDebugError: jest.fn(),
}));

// Discovery looks up the balances and history of the candidate wallets; with the network down, every chain imports
// its default derivation
function mockOfflineWalletModule(path: string, offlineMethods: string[], emptyMethods: string[] = []) {
  const actual = jest.requireActual(path);
  const { ApiServerError } = jest.requireActual('../errors');

  return {
    ...actual,
    ...Object.fromEntries(offlineMethods.map((method) => [method, jest.fn(() => {
      throw new ApiServerError('offline');
    })])),
    ...Object.fromEntries(emptyMethods.map((method) => [method, jest.fn(() => Promise.resolve({}))])),
  };
}

jest.mock('../chains/ton/wallet', () => mockOfflineWalletModule(
  '../chains/ton/wallet', ['pickBestWallet', 'pickBestWalletVersion'],
));
jest.mock('../chains/evm/wallet', () => mockOfflineWalletModule(
  '../chains/evm/wallet', ['getWalletBalance', 'getWalletLastTransaction'], ['fetchCrosschainAccountBalances'],
));
jest.mock('../chains/solana/wallet', () => mockOfflineWalletModule(
  '../chains/solana/wallet', ['getWalletBalance', 'getWalletLastTransaction'],
));
jest.mock('../chains/utxo/wallet', () => mockOfflineWalletModule(
  '../chains/utxo/wallet', ['getWalletBalance', 'getWalletLastTransaction'],
));

/* eslint-disable @typescript-eslint/no-require-imports */
const nodeCrypto = require('crypto') as typeof import('crypto');
const noblePbkdf2 = require('@noble/hashes/pbkdf2') as { pbkdf2: jest.Mock; pbkdf2Async: jest.Mock };
const bip39 = require('bip39') as { mnemonicToSeedSync: jest.Mock<Buffer, [string, string?]> };
/* eslint-enable @typescript-eslint/no-require-imports */

// The BIP-39 test phrase, whose addresses the BIPs and wallet libraries list as test vectors
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
  .split(' ');

// m/44'/60'/0'/0/0, as in the Fake Ledger tests
const EVM_ADDRESS = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';

// The first address of each chain's default derivation, as published for the phrase
const EXPECTED_ADDRESSES: Record<ApiChain, string> = {
  // m/44'/607'/0', W5: Tonkeeper's `mnemonic-bip39__V5R1__MAINNET` signing snapshot, in the bounceable form
  ton: Address.parse('EQBHyu-oZVDHRYQ1-rKlGqpHy5yAqanPBirEQNMNOmfHLotW').toString({ bounceable: false }),
  // m/44'/195'/0'/0/0, as in the Fake Ledger tests
  tron: 'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH',
  // m/44'/501'/0'/0': python-hdwallet's README and Keystone's firmware tests
  solana: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk',
  // m/86'/0'/0'/0/0: BIP-86
  bitcoin: 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr',
  // m/86'/2'/0'/0/0: bitcoinjs-lib with Litecoin Core's parameters, in the Maki firmware tests
  litecoin: 'ltc1puht8rk95c53q3u9w3pf9h3jfcutcrl9lxc7rqsdthjrse4k6sn7q9tuqm9',
  // m/44'/145'/0'/0/0: Libauth's wallet guide, which shows it with the `bitcoincash:` prefix
  bitcoincash: 'qqyx49mu0kkn9ftfj6hje6g2wfer34yfnq5tahq3q6',
  // m/44'/3'/0'/0/0 and m/44'/133'/0'/0/0: Ledger's addresses of the phrase in `@ledgerhq/cryptoassets`
  dogecoin: 'DBus3bamQjgJULBJtYXpEzDWQRwF5iwxgC',
  zcash: 't1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F',
  ethereum: EVM_ADDRESS,
  base: EVM_ADDRESS,
  bnb: EVM_ADDRESS,
  polygon: EVM_ADDRESS,
  arbitrum: EVM_ADDRESS,
  optimism: EVM_ADDRESS,
  monad: EVM_ADDRESS,
  avalanche: EVM_ADDRESS,
  hyperliquid: EVM_ADDRESS,
  robinhood: EVM_ADDRESS,
  arc: EVM_ADDRESS,
};

// The BIP-39 seed of the phrase, as bip_utils' BIP-32 guide gives it
const PHRASE_SEED = '5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc1'
  + '9a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4';

// m/86'/0'/0'/0/1, where a sub-wallet takes index 1: BIP-86's second receiving address
const SECOND_BITCOIN_ADDRESS = 'bc1p4qhjn9zdvkux4e44uhx8tc55attvtyu358kutcqkudyccelu0was9fqzwh';

const BIP39_SALT_PREFIX = 'mnemonic';

function isBip39Salt(salt: Uint8Array | string) {
  return Buffer.from(salt).toString('utf8').startsWith(BIP39_SALT_PREFIX);
}

let nodePbkdf2: jest.SpyInstance;

function countSeedDerivations() {
  return [
    ...noblePbkdf2.pbkdf2.mock.calls.map(([, , salt]) => salt),
    ...noblePbkdf2.pbkdf2Async.mock.calls.map(([, , salt]) => salt),
    ...nodePbkdf2.mock.calls.map(([, salt]) => salt),
  ].filter(isBip39Salt).length;
}

function resetSeedDerivations() {
  noblePbkdf2.pbkdf2.mockClear();
  noblePbkdf2.pbkdf2Async.mockClear();
  nodePbkdf2.mockClear();
  derivedSeeds = [];
}

let derivedSeeds: { seed: Buffer; atDerivation: string }[];

/** The seeds the operation derived: their bytes when each was derived and now that the operation has ended */
function getDerivedSeeds() {
  return derivedSeeds.map(({ seed, atDerivation }) => ({ atDerivation, atEnd: seed.toString('hex') }));
}

const WIPED_SEED = '00'.repeat(64);

async function importPhrase(networks: ('mainnet' | 'testnet')[], shouldSkipDiscovery: boolean) {
  const result = await importMnemonic(networks, PHRASE, shouldSkipDiscovery);
  if (!Array.isArray(result)) throw new Error(`The import failed: ${JSON.stringify(result)}`);

  return result;
}

beforeAll(() => {
  initAuth(jest.fn());
});

beforeEach(() => {
  nodePbkdf2 = jest.spyOn(nodeCrypto, 'pbkdf2Sync');
  const { mnemonicToSeedSync } = jest.requireActual('bip39');
  bip39.mnemonicToSeedSync.mockImplementation((mnemonic, password) => {
    const seed: Buffer = mnemonicToSeedSync(mnemonic, password);
    derivedSeeds.push({ seed, atDerivation: seed.toString('hex') });
    return seed;
  });
  resetSeedDerivations();
});

afterEach(() => {
  nodePbkdf2.mockRestore();
});

describe('importMnemonic with a BIP-39 phrase', () => {
  it.each([
    ['creates', true],
    ['imports', false],
  ])('%s the published address on every chain from one seed', async (_, shouldSkipDiscovery) => {
    const result = await importPhrase(['mainnet', 'testnet'], shouldSkipDiscovery);
    const [mainnetAccount] = result;

    expect(result).toHaveLength(2);
    expect(Object.fromEntries(Object.entries(mainnetAccount.byChain).map(([chain, { address }]) => [chain, address])))
      .toEqual(EXPECTED_ADDRESSES);
    // The token is kept only when it is signed by the key of the stored TON wallet
    expect((await fetchStoredAccount<ApiBip39Account>(mainnetAccount.accountId)).byChain.ton?.authToken)
      .toEqual(expect.any(String));
    expect(countSeedDerivations()).toBe(1);
    expect(getDerivedSeeds()).toEqual([{ atDerivation: PHRASE_SEED, atEnd: WIPED_SEED }]);
  });
});

describe('sub-wallets of a BIP-39 account', () => {
  let accountId: string;

  beforeEach(async () => {
    [{ accountId }] = await importPhrase(['mainnet'], true);
    resetSeedDerivations();
  });

  it('lists a page of candidates from one seed', async () => {
    await expect(getWalletVariants(accountId, 0, PHRASE)).resolves.toEqual([]);

    expect(countSeedDerivations()).toBe(1);
    expect(getDerivedSeeds()).toEqual([{ atDerivation: PHRASE_SEED, atEnd: WIPED_SEED }]);
  });

  it('adds a sub-wallet from one seed', async () => {
    const result = await createSubWallet(accountId, 'enclave-token');

    expect(result).toMatchObject({ isNew: true, byChain: { bitcoin: { address: SECOND_BITCOIN_ADDRESS } } });
    if (!('accountId' in result)) throw new Error('No sub-wallet was added');
    // The token is kept only when it is signed by the key of the sub-wallet's TON wallet
    expect((await fetchStoredAccount<ApiBip39Account>(result.accountId)).byChain.ton?.authToken)
      .toEqual(expect.any(String));
    expect(countSeedDerivations()).toBe(1);
    expect(getDerivedSeeds()).toEqual([{ atDerivation: PHRASE_SEED, atEnd: WIPED_SEED }]);
  });
});

describe('the backend auth token of a wallet added after the storage migration', () => {
  async function expectOwnAuthToken(accountId: string) {
    const { ton } = (await fetchStoredAccount<ApiBip39Account>(accountId)).byChain;
    expect(isBackendAuthTokenValid(ton!.authToken!, ton!.publicKey!)).toBe(true);
    return ton!;
  }

  it('is signed for a sub-wallet found by the search, with its own key', async () => {
    const { getWalletAssetsViaDataSource } = jest.requireMock('../transport');
    getWalletAssetsViaDataSource.mockResolvedValue({ toncoin: 1n });
    const [{ accountId }] = await importPhrase(['mainnet'], true);
    const parent = await expectOwnAuthToken(accountId);

    const variants = await getWalletVariants(accountId, 1, PHRASE);
    if ('error' in variants) throw new Error(variants.error);
    const { ton, bitcoin } = variants[0].byChain;
    // The apps rebuild the wallet from the fields they know, so a token in it would not come back
    expect(ton!.wallet).not.toHaveProperty('authToken');

    const result = await addSubWallet(accountId, { ton: ton!.wallet, bitcoin: bitcoin!.wallet });
    if ('error' in result) throw new Error(result.error);

    const added = await expectOwnAuthToken(result.accountId);
    expect(added.publicKey).toBe(ton!.wallet.publicKey);
    expect(added.authToken).not.toBe(parent.authToken);
  });

  it('is signed for a wallet imported by a private key', async () => {
    const [{ accountId }] = await importPrivateKey('ton', ['mainnet'], '11'.repeat(32));

    await expectOwnAuthToken(accountId);
  });

  it('is taken from the current wallet for another version of it', async () => {
    const [{ accountId }] = await importPrivateKey('ton', ['mainnet'], '22'.repeat(32));
    const { version } = await expectOwnAuthToken(accountId);

    const result = await importNewWalletVersion(accountId, version === 'v4R2' ? 'v3R2' : 'v4R2');
    if ('error' in result) throw new Error(result.error);

    expect(result.accountId).not.toBe(accountId);
    await expectOwnAuthToken(result.accountId);
  });
});
