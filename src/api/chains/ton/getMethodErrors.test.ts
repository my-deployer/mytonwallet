import { Address } from '@ton/core';

import { ApiCommonError, ApiTokenImportError } from '../../types';

import { CircuitOpenError } from '../../../util/circuitBreaker';
import { fetchJettonMetadata } from './util/metadata';
import { TonClient } from './util/TonClient';
import { getTonClient } from './util/tonCore';
import { TsUSDeWallet } from './contracts/Ethena/TsUSDeWallet';
import { setEnvironment } from '../../environment';
import { ApiServerError } from '../../errors';
import { fetchToken } from '../../methods/tokens';
import { storage } from '../../storages';
import { checkNftTransferDraft } from './nfts';

jest.mock('../../../util/fetch', () => ({
  ...jest.requireActual('../../../util/fetch'), fetchJson: () => Promise.resolve({}),
}));

const ADDRESS = new Address(0, Buffer.alloc(32, 1));
const ACCOUNT_ID = '0-mainnet';

beforeAll(() => {
  setEnvironment({});
});

afterEach(() => {
  jest.restoreAllMocks();
});

it.each([
  ['an RPC error mentioning exit_code', () => Promise.reject(new ApiServerError('Response is missing exit_code'))],
  ['a result without exit_code', () => Promise.resolve({ gas_used: 0, stack: [] })],
  ['an open circuit breaker', () => Promise.reject(new CircuitOpenError('toncenter'))],
] as const)('returns a server error for %s during NFT recipient lookup', async (_, rpcResponse) => {
  const address = ADDRESS.toString();
  jest.spyOn(storage, 'getItem').mockResolvedValue({
    [ACCOUNT_ID]: { byChain: { ton: { address } } },
  });
  jest.spyOn(TonClient.prototype, 'callRpc').mockImplementation(rpcResponse);

  const result = await checkNftTransferDraft({
    accountId: ACCOUNT_ID,
    toAddress: 'wallet.ton',
    nfts: [{ chain: 'ton', address, index: 0, isOnSale: false, metadata: {}, interface: 'default' }],
  });

  expect(result).toEqual({ error: ApiCommonError.ServerError });
});

it.each([
  [9, ApiTokenImportError.NotATokenAddress],
  [11, ApiTokenImportError.NotATokenAddress],
  [32, ApiTokenImportError.NotATokenAddress],
  [-13, ApiTokenImportError.AddressDoesNotExist],
] as const)('reports the jetton import error for exit code %i', async (exitCode, error) => {
  mockExitCode(exitCode);

  await expect(fetchToken(ACCOUNT_ID, 'ton', ADDRESS.toString())).resolves.toEqual({ error });
});

it('propagates exit code 110 instead of treating it as 11', async () => {
  mockExitCode(110);

  await expect(fetchJettonMetadata('mainnet', ADDRESS.toString())).rejects.toMatchObject({ exitCode: 110 });
});

it('returns a zero locked balance for exit code -13', async () => {
  mockExitCode(-13);
  const wallet = getTonClient('mainnet').open(TsUSDeWallet.createFromAddress(ADDRESS));

  await expect(wallet.getTimeLockData()).resolves.toEqual({ lockedUsdeBalance: 0n });
});

it('propagates exit code -130 instead of returning a zero locked balance', async () => {
  mockExitCode(-130);
  const wallet = getTonClient('mainnet').open(TsUSDeWallet.createFromAddress(ADDRESS));

  await expect(wallet.getTimeLockData()).rejects.toMatchObject({ exitCode: -130 });
});

function mockExitCode(exitCode: number) {
  jest.spyOn(TonClient.prototype, 'callRpc').mockResolvedValue({ exit_code: exitCode, gas_used: 0, stack: [] });
}
