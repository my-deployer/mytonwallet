import './wallet';

import type { ApiToken } from '../../../api/types';
import { ApiCommonError } from '../../../api/types';

import { cloneDeep } from '../../../util/iteratees';
import { buildUserToken } from '../../../util/tokens';
import { callApi } from '../../../api';
import { getGlobal, getPromiseActions, setGlobal } from '../../index';
import { INITIAL_STATE } from '../../initialState';

jest.mock('../../../api', () => ({ callApi: jest.fn() }));

const ACCOUNT_ID = '0-mainnet';
const ACCOUNT = { title: 'Wallet', type: 'mnemonic', byChain: { ton: { address: 'UQWallet' } } } as const;
const IMPORT_TOKEN_PAUSE_MS = 250;
const TOKEN: ApiToken = {
  name: 'Jetton',
  symbol: 'JET',
  tokenId: 'ton:EQJetton',
  decimals: 9,
  chain: 'ton',
  tokenAddress: 'EQJetton',
};
const LOADED_TOKEN = { ...TOKEN, priceUsd: 0, percentChange24h: 0 };
const PAYLOAD = { chain: 'ton', address: TOKEN.tokenAddress! } as const;

const callApiMock = jest.mocked(callApi);

function mockFetchedToken(fetchedToken?: ApiToken | { error: ApiCommonError }) {
  callApiMock.mockImplementation(((name: string) => Promise.resolve(
    name === 'buildTokenId' ? TOKEN.tokenId : fetchedToken,
  )) as never);
}

beforeEach(() => {
  jest.useFakeTimers();
  callApiMock.mockReset();
  mockFetchedToken(TOKEN);

  setGlobal({
    ...cloneDeep(INITIAL_STATE),
    currentAccountId: ACCOUNT_ID,
    accounts: { byId: { [ACCOUNT_ID]: ACCOUNT } },
    byAccountId: { [ACCOUNT_ID]: { balances: { byTokenId: { 'ton:native': 1n } } } },
  });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('importToken', () => {
  it('shows the loaded token after the import pause and adds its zero balance', async () => {
    void getPromiseActions().importToken(PAYLOAD);

    await jest.advanceTimersByTimeAsync(IMPORT_TOKEN_PAUSE_MS - 1);
    expect(getGlobal().settings.importToken).toEqual({ isLoading: true, token: undefined, error: undefined });
    expect(getGlobal().tokenInfo.byTokenId[TOKEN.tokenId]).toBeUndefined();

    await jest.advanceTimersByTimeAsync(1);
    const global = getGlobal();
    expect(global.tokenInfo.byTokenId[TOKEN.tokenId]).toEqual(LOADED_TOKEN);
    expect(global.settings.importToken).toEqual({ isLoading: false, token: buildUserToken(TOKEN), error: undefined });
    expect(global.byAccountId[ACCOUNT_ID].balances?.byTokenId).toEqual({ 'ton:native': 1n, [TOKEN.tokenId]: 0n });
  });

  it('does not fetch a token that the catalog already has', async () => {
    setGlobal({ ...getGlobal(), tokenInfo: { byTokenId: { [TOKEN.tokenId]: LOADED_TOKEN } } });

    void getPromiseActions().importToken(PAYLOAD);
    await jest.advanceTimersByTimeAsync(0);

    expect(callApiMock.mock.calls).toEqual([['buildTokenId', PAYLOAD.chain, PAYLOAD.address]]);
    expect(getGlobal().settings.importToken?.token).toEqual(buildUserToken(TOKEN));
  });

  it('shows the error of a token that does not load', async () => {
    mockFetchedToken({ error: ApiCommonError.InvalidAddress });

    void getPromiseActions().importToken(PAYLOAD);
    await jest.advanceTimersByTimeAsync(IMPORT_TOKEN_PAUSE_MS);

    expect(getGlobal().settings.importToken).toEqual({ isLoading: false, token: undefined, error: 'Invalid address' });
  });
});
