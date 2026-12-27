import '../../../util/bigintPatch';

import { Address, beginCell } from '@ton/core';

import type { ApiNft } from '../../types';
import type { getSigner } from './util/signer';
import { ApiTransactionDraftError } from '../../types';

jest.mock('../../common/backend', () => ({ callBackendGet: jest.fn() }));
jest.mock('../../common/accounts', () => ({ fetchStoredChainAccount: jest.fn() }));
jest.mock('../../environment', () => ({
  getEnvironment: () => ({ apiHeaders: undefined, byNetwork: { mainnet: {}, testnet: {} } }),
}));
jest.mock('./util/signer', () => ({ ...jest.requireActual('./util/signer'), getSigner: jest.fn() }));
jest.mock('./wallet', () => ({
  ...jest.requireActual('./wallet'),
  getWalletInfo: jest.fn(),
  getContractInfo: jest.fn(),
}));
jest.mock('./emulation', () => ({ emulateTransaction: jest.fn() }));
jest.mock('./util/dns', () => ({
  ...jest.requireActual('./util/dns'),
  dnsResolve: () => Promise.resolve(jest.requireActual('@ton/core').Address.parse(mockExchange)),
}));
jest.mock('./toncenter/other', () => ({
  ...jest.requireActual('./toncenter/other'),
  fetchAddressBook: (_network: string, [address]: string[]) => Promise.resolve({
    [address]: { user_friendly: mockExchange },
  }),
}));

const ACCOUNT_ID = '0-mainnet';
const SENDER = new Address(0, Buffer.alloc(32, 1)).toString();
const mockExchange = new Address(0, Buffer.alloc(32, 7)).toString({ bounceable: false, urlSafe: true });
const KNOWN_ADDRESS_LIST = {
  knownAddresses: {
    [new Address(0, Buffer.alloc(32, 7)).toString({ bounceable: true, urlSafe: true })]: {
      name: 'Exchange', isMemoRequired: true, isScam: true,
    },
  },
  scamMarkers: [],
  trustedSites: [],
  trustedCollections: [],
  tonNftSuperCollections: [],
};
const NFT: ApiNft = {
  chain: 'ton',
  address: new Address(0, Buffer.alloc(32, 9)).toString(),
  index: 0,
  isOnSale: false,
  metadata: {},
  interface: 'default',
};

describe('a transfer draft whose known-address list loads after the recipient check', () => {
  beforeEach(() => {
    jest.resetModules();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  /** Runs a draft whose emulation ends when the list arrives, 4 seconds in, past the recipient check's own wait */
  async function runDraft(
    draft: (modules: typeof import('./transfer') & typeof import('./nfts')) => Promise<unknown>,
  ) {
    const { callBackendGet } = await import('../../common/backend');
    const { fetchStoredChainAccount } = await import('../../common/accounts');
    const { getSigner: getSignerMock } = await import('./util/signer');
    const { getWalletInfo, getContractInfo } = await import('./wallet');
    const { emulateTransaction } = await import('./emulation');
    const { getNftSuperCollectionsByCollectionAddress, tryUpdateKnownAddresses } = await import(
      '../../common/addresses');

    jest.mocked(callBackendGet).mockImplementation(() => new Promise((resolve) => {
      setTimeout(() => resolve(KNOWN_ADDRESS_LIST), 4000);
    }));
    jest.mocked(fetchStoredChainAccount).mockResolvedValue({
      type: 'ton',
      byChain: { ton: { address: SENDER, version: 'v4R2', publicKey: '00'.repeat(32), index: 0 } },
    });
    jest.mocked(getSignerMock).mockReturnValue({
      isMock: true,
      signTransactions: jest.fn().mockResolvedValue([beginCell().endCell()]),
    } as unknown as ReturnType<typeof getSigner>);
    jest.mocked(getWalletInfo).mockResolvedValue({
      address: SENDER, balance: 500_000_000n, seqno: 5, isInitialized: true,
    });
    jest.mocked(getContractInfo).mockResolvedValue({
      isInitialized: true,
    } as Awaited<ReturnType<typeof getContractInfo>>);
    // The real one waits for the list too
    jest.mocked(emulateTransaction).mockImplementation(async () => {
      await getNftSuperCollectionsByCollectionAddress();
      return { networkFee: 1_000_000n } as Awaited<ReturnType<typeof emulateTransaction>>;
    });

    const modules = { ...await import('./transfer'), ...await import('./nfts') };
    void tryUpdateKnownAddresses();
    const result = draft(modules);
    await jest.advanceTimersByTimeAsync(4000);
    return result;
  }

  it('should report the memo, the scam mark and the name', async () => {
    const result = await runDraft(({ checkTransactionDraft }) => checkTransactionDraft({
      accountId: ACCOUNT_ID, toAddress: mockExchange, amount: 1_000_000n,
    }));

    expect(result).toMatchObject({ isMemoRequired: true, isScam: true, addressName: 'Exchange' });
    expect(result).not.toHaveProperty('isKnownAddressListMissing', true);
    expect(result).not.toHaveProperty('error');
  });

  it('should keep the domain as the name', async () => {
    const result = await runDraft(({ checkTransactionDraft }) => checkTransactionDraft({
      accountId: ACCOUNT_ID, toAddress: 'exchange.ton', amount: 1_000_000n,
    }));

    expect(result).toMatchObject({ isMemoRequired: true, addressName: 'exchange.ton' });
  });

  it('should report them beside an insufficient balance', async () => {
    const result = await runDraft(({ checkTransactionDraft }) => checkTransactionDraft({
      accountId: ACCOUNT_ID, toAddress: mockExchange, amount: 900_000_000n,
    }));

    expect(result).toMatchObject({
      isMemoRequired: true, isScam: true, error: ApiTransactionDraftError.InsufficientBalance,
    });
  });

  it('should report them for an NFT', async () => {
    const result = await runDraft(({ checkNftTransferDraft }) => checkNftTransferDraft({
      accountId: ACCOUNT_ID, toAddress: mockExchange, nfts: [NFT],
    }));

    expect(result).toMatchObject({ isMemoRequired: true, isScam: true, addressName: 'Exchange' });
    expect(result).not.toHaveProperty('isKnownAddressListMissing', true);
  });
});
