import '../../global/actions/api/swap';
import '../../global/actions/api/transfer';
import '../../global/actions/api/wallet';
import '../../global/actions/ui/initial';
import '../../global/actions/ui/tokens';
import '../../global/actions/ui/transfer';

import { addActionHandler, getGlobal, getPromiseActions, setGlobal } from '../../global';

import type { GlobalState, UserSwapToken } from '../../global/types';
import { SwapState, TransferState } from '../../global/types';

import {
  DEFAULT_SWAP_FIRST_TOKEN_ID, DEFAULT_SWAP_SECOND_TOKEN_ID, MYCOIN_MAINNET, TON_USDT_MAINNET, TONCOIN,
} from '../../config';
import { INITIAL_STATE } from '../../global/initialState';
import { cloneDeep } from '../iteratees';
import { processSelfDeeplink } from './index';

jest.mock('../../api', () => ({
  callApi: jest.fn().mockResolvedValue(undefined),
  callApiWithThrow: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../api/db/dexie', () => ({
  loadLegacyTokenAliases: jest.fn().mockResolvedValue({}),
}));

jest.mock('../notificationSound', () => ({
  initializeSounds: jest.fn(),
}));

jest.mock('../renderPromise', () => ({
  waitRender: jest.fn().mockResolvedValue(undefined),
}));

addActionHandler('setActiveContentTab', jest.fn());

const ACCOUNT_ID = '0-mainnet';
const ONE_GRAM_TO_RECIPIENT = {
  tokenId: TONCOIN.tokenId, toAddress: 'recipient', amount: 1_000_000_000n, comment: 'For the rent',
};

function openTransfer(currentTransfer: Partial<GlobalState['currentTransfer']>) {
  const global = cloneDeep(INITIAL_STATE);
  setGlobal({
    ...global,
    currentAccountId: ACCOUNT_ID,
    accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: { ton: { address: 'ton-address' } } } } },
    byAccountId: {
      [ACCOUNT_ID]: {
        balances: { byTokenId: { [TONCOIN.tokenId]: 5n, [TON_USDT_MAINNET.tokenId]: 5n } }, isAppReady: true,
      },
    },
    settings: { ...global.settings, byAccountId: { [ACCOUNT_ID]: {} } },
    currentTransfer: { ...global.currentTransfer, ...currentTransfer },
  } as GlobalState);
}

it.each([TransferState.Initial, TransferState.Confirm, TransferState.Password])(
  'opens a token under a transfer in state %s without changing the transfer', async (state) => {
    openTransfer({ ...ONE_GRAM_TO_RECIPIENT, state });

    expect(await processSelfDeeplink('https://my.tt/token/ton:usdt')).toBe(true);

    expect(getGlobal().byAccountId[ACCOUNT_ID].currentTokenId).toBe(TON_USDT_MAINNET.tokenId);
    expect(getGlobal().currentTransfer).toMatchObject({ ...ONE_GRAM_TO_RECIPIENT, state });
  },
);

it('keeps an open transfer of a token when its screen is closed', async () => {
  openTransfer({ ...ONE_GRAM_TO_RECIPIENT, tokenId: TON_USDT_MAINNET.tokenId, state: TransferState.Confirm });
  await processSelfDeeplink('https://my.tt/token/ton:usdt');

  await getPromiseActions().selectToken();
  expect(getGlobal().currentTransfer).toMatchObject({ ...ONE_GRAM_TO_RECIPIENT, tokenId: TON_USDT_MAINNET.tokenId });
});

it.each([TransferState.None, TransferState.Confirm])(
  'starts Send of a token without the values of a transfer in state %s', async (state) => {
    openTransfer({ ...ONE_GRAM_TO_RECIPIENT, state, binPayload: 'payload', stateInit: 'init' });

    expect(await processSelfDeeplink('https://my.tt/send/ton:usdt')).toBe(true);

    const { currentTransfer } = getGlobal();
    expect(currentTransfer).toMatchObject({
      state: TransferState.Initial, tokenId: TON_USDT_MAINNET.tokenId, shouldRequireFreshAuth: true,
    });

    for (const field of ['toAddress', 'amount', 'comment', 'binPayload', 'stateInit'] as const) {
      expect(currentTransfer[field]).toBeUndefined();
    }
  },
);

it('starts Send on the screen of the token that a link opened under another transfer', async () => {
  openTransfer({ ...ONE_GRAM_TO_RECIPIENT, state: TransferState.Initial });
  await processSelfDeeplink('https://my.tt/token/ton:usdt');

  await getPromiseActions().cancelTransfer({ shouldReset: true });
  await getPromiseActions().startTransfer();

  const { currentTransfer } = getGlobal();
  expect(currentTransfer).toMatchObject({ state: TransferState.Initial, tokenId: TON_USDT_MAINNET.tokenId });
  expect(currentTransfer.toAddress).toBeUndefined();
  expect(currentTransfer.amount).toBeUndefined();
});

it.each([
  SwapState.Initial, SwapState.Password,
])('keeps an open swap in state %s under a token link and drops its pair once the swap is closed', async (state) => {
  openTransfer({});
  const global = getGlobal();
  const pair = { tokenInId: MYCOIN_MAINNET.tokenId, tokenOutId: TONCOIN.tokenId };
  setGlobal({
    ...global,
    byAccountId: { [ACCOUNT_ID]: { ...global.byAccountId[ACCOUNT_ID], currentTokenId: MYCOIN_MAINNET.tokenId } },
    currentSwap: { ...global.currentSwap, ...pair, state, amountIn: '1' },
  });

  await processSelfDeeplink('https://my.tt/token/ton:usdt');
  expect(getGlobal().currentSwap).toMatchObject({ ...pair, state, amountIn: '1' });

  await getPromiseActions().cancelSwap({ shouldReset: true });
  expect(getGlobal().currentSwap).toMatchObject({
    state: SwapState.None, tokenInId: DEFAULT_SWAP_FIRST_TOKEN_ID, tokenOutId: DEFAULT_SWAP_SECOND_TOKEN_ID,
  });
});

it('does not take a token that the user added to the swap by its address for a listed one', async () => {
  openTransfer({});
  setGlobal({ ...getGlobal(), swapTokenInfo: { ...getGlobal().swapTokenInfo, isLoaded: true } });
  await getPromiseActions().addSwapToken({ token: {
    tokenId: 'ton:EQCvxJy4eG8hyHBFsZ7eePxrRsUQSFE_jpptRAYBmcG_DOGS', symbol: 'DOGS', chain: 'ton', decimals: 9,
  } as UserSwapToken });

  await processSelfDeeplink('https://my.tt/buy/dogs');

  expect(getGlobal().currentSwap.state).toBe(SwapState.None);
});
