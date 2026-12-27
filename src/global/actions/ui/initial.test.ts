import './initial';

import type { GlobalState } from '../../types';
import { SwapState, TransferState } from '../../types';

import { BASE, BASE_USDC_MAINNET } from '../../../config';
import { addActionHandler } from '../../index';

jest.mock('../../index', () => ({
  addActionHandler: jest.fn(),
  getGlobal: jest.fn(),
  setGlobal: jest.fn(),
  getActions: jest.fn(() => ({})),
}));

jest.mock('../../../util/notificationSound', () => ({
  initializeSounds: jest.fn(),
}));

type ActionHandler = (global: GlobalState, actions: AnyLiteral, payload: AnyLiteral) => void;

const ACCOUNT_ID = '0-mainnet';

function getHandler(name: string): ActionHandler {
  const call = (addActionHandler as jest.Mock).mock.calls.find(([actionName]) => actionName === name);
  return call![1] as ActionHandler;
}

describe('selectToken', () => {
  it('sends the selected token and leaves the swap as is', () => {
    const actions = {
      changeTransferToken: jest.fn(),
      setDefaultSwapParams: jest.fn(),
    };
    const global = {
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: {} } },
      byAccountId: { [ACCOUNT_ID]: {} },
      currentSwap: { state: SwapState.None },
      currentTransfer: { state: TransferState.None },
    };

    getHandler('selectToken')(global as unknown as GlobalState, actions, { tokenId: BASE_USDC_MAINNET.tokenId });

    expect(actions.changeTransferToken).toHaveBeenCalledWith({ tokenId: BASE_USDC_MAINNET.tokenId });
    expect(actions.setDefaultSwapParams).not.toHaveBeenCalled();
  });

  it('selects a token of an account whose state is not created yet', () => {
    const actions = {
      changeTransferToken: jest.fn(),
      setDefaultSwapParams: jest.fn(),
    };
    const global = {
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: {} } },
      byAccountId: {},
      currentSwap: { state: SwapState.None },
      currentTransfer: { state: TransferState.None },
    };

    getHandler('selectToken')(global as unknown as GlobalState, actions, { tokenId: BASE_USDC_MAINNET.tokenId });

    expect(actions.changeTransferToken).toHaveBeenCalledWith({ tokenId: BASE_USDC_MAINNET.tokenId });
  });

  it.each([
    ['closing', {}],
    ['switching to another token', { tokenId: BASE.tokenId }],
  ])('resets a swap that carries the token of the screen it is %s', (_, payload) => {
    const actions = {
      changeTransferToken: jest.fn(),
      setDefaultSwapParams: jest.fn(),
    };
    const global = {
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: {} } },
      byAccountId: { [ACCOUNT_ID]: { currentTokenId: BASE_USDC_MAINNET.tokenId } },
      currentSwap: { state: SwapState.None, tokenInId: BASE.tokenId, tokenOutId: BASE_USDC_MAINNET.tokenId },
      currentTransfer: { state: TransferState.None },
    };

    getHandler('selectToken')(global as unknown as GlobalState, actions, payload);

    expect(actions.setDefaultSwapParams).toHaveBeenCalledWith({ withResetAmount: true });
  });
});

describe('selectToken with a market token', () => {
  function selectToken(isMarketOpen?: boolean) {
    const global = {
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: {} } },
      byAccountId: { [ACCOUNT_ID]: { currentTokenId: BASE.tokenId } },
      currentSwap: {},
      currentTransfer: {},
      isMarketOpen,
      marketTokenId: BASE.tokenId,
    };
    const handler = getHandler('selectToken') as unknown as (...args: Parameters<ActionHandler>) => GlobalState;

    return handler(global as unknown as GlobalState, { changeTransferToken: jest.fn() }, {
      tokenId: BASE_USDC_MAINNET.tokenId,
    }).marketTokenId;
  }

  it('follows a switch to another token in the open market', () => {
    expect(selectToken(true)).toBe(BASE_USDC_MAINNET.tokenId);
  });

  it('gives a token selected after the market closes to the wallet', () => {
    expect(selectToken()).toBeUndefined();
  });
});

describe('showSuccessToast', () => {
  const SENT = { tone: 'blue', detail: 'Sent', assets: [] };

  function showSuccessToast(isAppLockActive?: true) {
    const global = { currentAccountId: ACCOUNT_ID, settings: {}, isAppLockActive };
    const handler = getHandler('showSuccessToast') as unknown as (...args: Parameters<ActionHandler>) => GlobalState;

    return handler(global as unknown as GlobalState, {}, SENT)?.successToast;
  }

  it('shows the result of what the user confirmed in the wallet it was confirmed in', () => {
    expect(showSuccessToast()).toEqual({ ...SENT, id: 1, accountId: ACCOUNT_ID, isSensitiveDataHidden: undefined });
  });

  it('shows no toast while the wallet is locked', () => {
    expect(showSuccessToast(true)).toBeUndefined();
  });
});
