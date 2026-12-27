import { Address } from '@ton/core';

import type { ApiNetwork } from '../../types';
import { ApiCommonError } from '../../types';

import { buildTokenId } from '../../../util/tokenId';
import { getTokenById, updateFetchedTokens } from '../../common/tokens';
import { fetchToken, importToken } from '../../methods/tokens';
import { buildTokenTransfer } from './tokens';

jest.mock('../../db', () => ({
  tokenRepository: { all: jest.fn(() => Promise.resolve([])), bulkPut: jest.fn(() => Promise.resolve()) },
}));
jest.mock('./toncenter/other', () => ({
  callToncenterV3: jest.fn(), fetchMetadata: jest.fn(() => Promise.resolve({})),
}));
jest.mock('./util/metadata', () => ({
  ...jest.requireActual('./util/metadata'),
  fetchJettonMetadata: jest.fn(() => Promise.resolve({ name: 'Test', symbol: 'TST', decimals: '9' })),
}));
jest.mock('./priceless', () => ({ updateTokenHashes: jest.fn(() => Promise.resolve()) }));
jest.mock('./util/tonCore', () => {
  const actual = jest.requireActual('./util/tonCore');

  return {
    ...actual,
    resolveTokenWalletAddress: () => Promise.resolve(`0:${'2'.repeat(64)}`),
    resolveTokenAddress: (network: ApiNetwork) => Promise.resolve(actual.toBase64Address(mockMinter, true, network)),
  };
});
jest.mock('./wallet', () => ({ ...jest.requireActual('./wallet'), isAddressInitialized: () => Promise.resolve(true) }));
jest.mock('./transferFees', () => ({ getKnownTransferAmount: () => Promise.resolve(1n) }));

const OWNER = `0:${'1'.repeat(64)}`;
const RECIPIENT = `0:${'4'.repeat(64)}`;

let mockMinter = '';

describe.each<ApiNetwork>(['mainnet', 'testnet'])('a token imported on the %s', (network) => {
  const testOnly = network === 'testnet';

  it.each([
    ['raw', '3', (minter: Address) => minter.toRawString()],
    ['non-bounceable', '5', (minter: Address) => minter.toString({ testOnly, bounceable: false })],
    ['bounceable', '6', (minter: Address) => minter.toString({ testOnly })],
  ])('can be sent after an import by its %s address, also once its balance has loaded', async (_, digit, format) => {
    const minter = Address.parse(`0:${digit.repeat(63)}${testOnly ? 'a' : 'b'}`);
    mockMinter = minter.toRawString();
    await importToken(`0-${network}`, 'ton', format(minter));
    await updateFetchedTokens([{
      chain: 'ton',
      name: 'Test',
      symbol: 'TST',
      decimals: 9,
      tokenAddress: minter.toString({ testOnly }),
      priceUsd: undefined,
      percentChange24h: undefined,
    }]);

    const { tokenAddress } = getTokenById(buildTokenId('ton', mockMinter))!;
    await expect(buildTokenTransfer({
      network, tokenAddress: tokenAddress!, fromAddress: OWNER, toAddress: RECIPIENT, amount: 1n,
    })).resolves.toMatchObject({ toAddress: `0:${'2'.repeat(64)}`, isTokenWalletDeployed: true });
  });
});

it('rejects a text that is no address', async () => {
  await expect(fetchToken('0-mainnet', 'ton', 'jetton')).resolves.toEqual({ error: ApiCommonError.InvalidAddress });
});
