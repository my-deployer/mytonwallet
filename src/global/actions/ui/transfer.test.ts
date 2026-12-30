import './transfer';

import type { ApiNft } from '../../../api/types';
import type { GlobalState } from '../../types';
import { TransferState } from '../../types';

import { addActionHandler, setGlobal } from '../../index';

jest.mock('../../index', () => ({
  addActionHandler: jest.fn(),
  getGlobal: jest.fn(),
  setGlobal: jest.fn(),
  getActions: jest.fn(() => ({})),
}));

const NFT_TRANSFER = {
  nfts: [{ address: 'nft', chain: 'ton' } as ApiNft],
  comment: 'For the NFT',
  binPayload: 'payload',
  stateInit: 'init',
};
const LINK_TRANSFER = { tokenId: 'ton:native', toAddress: 'link-address', amount: 5n, shouldRequireFreshAuth: true };
const CLEAN_LINK_TRANSFER = { ...LINK_TRANSFER, state: TransferState.Initial };

type ActionHandler = (global: GlobalState, actions: AnyLiteral, payload?: AnyLiteral) => GlobalState;

function getHandler(name: string): ActionHandler {
  const call = (addActionHandler as jest.Mock).mock.calls.find(([actionName]) => actionName === name);
  return call![1] as ActionHandler;
}

function confirm(shouldRequireFreshAuth: boolean) {
  const actions = { submitTransfer: jest.fn() };
  const global = {
    currentTransfer: { state: TransferState.Confirm, tokenId: 'ton:native', shouldRequireFreshAuth },
    enclaveSession: { token: 'passcode:aa', validUntil: Date.now() + 60_000 },
  } as unknown as GlobalState;

  const result = getHandler('submitTransferConfirm')(global, actions);

  return { result, actions };
}

function start(currentTransfer: Partial<GlobalState['currentTransfer']>, payload?: AnyLiteral) {
  const actions = { submitTransferInitial: jest.fn() };
  const global = { currentTransfer: { tokenId: 'ton:native', ...currentTransfer } } as unknown as GlobalState;

  getHandler('startTransfer')(global, actions, payload);

  return (setGlobal as jest.Mock).mock.lastCall[0].currentTransfer as GlobalState['currentTransfer'];
}

function startAndReadValues(...args: Parameters<typeof start>) {
  const { startId, ...values } = start(...args);
  return values;
}

describe('startTransfer', () => {
  it('starts the transfer of a link without the values of the open one', () => {
    expect(startAndReadValues({ ...NFT_TRANSFER, state: TransferState.Initial }, LINK_TRANSFER))
      .toEqual(CLEAN_LINK_TRANSFER);
  });

  it.each([TransferState.None, TransferState.Initial, TransferState.Confirm])(
    'starts a sale without the values of a transfer in state %s', (state) => {
      expect(startAndReadValues({ ...NFT_TRANSFER, state }, { ...LINK_TRANSFER, isOfframp: true }))
        .toEqual({ ...CLEAN_LINK_TRANSFER, isOfframp: true });
    },
  );

  // Scan closes the form before it hands over the code
  it('fills the form that Scan has closed', () => {
    expect(startAndReadValues({ ...NFT_TRANSFER, state: TransferState.None }, LINK_TRANSFER))
      .toEqual({ ...NFT_TRANSFER, ...CLEAN_LINK_TRANSFER });
  });

  // The form keys on the id, so it checks the transfer of the second link again
  it('gives each start of the same link an id of its own', () => {
    const first = start({ state: TransferState.Initial }, LINK_TRANSFER);

    expect(start(first, LINK_TRANSFER).startId).not.toBe(first.startId);
  });
});

describe('setTransferToAddress', () => {
  const RESOLVED = { toAddress: 'alice.eth', toAddressName: 'alice.eth', resolvedAddress: '0x1' };

  function enter(toAddress: string) {
    return getHandler('setTransferToAddress')({
      currentTransfer: { tokenId: 'ethereum:native', amount: 1n, ...RESOLVED },
    } as unknown as GlobalState, {}, { toAddress }).currentTransfer;
  }

  it('forgets what the previous address resolved to, so the form does not show it for the new one', () => {
    expect(enter('bob.eth')).toMatchObject({
      toAddress: 'bob.eth', toAddressName: undefined, resolvedAddress: undefined,
    });
  });

  it('keeps it while the address stays the same', () => {
    expect(enter('alice.eth')).toMatchObject(RESOLVED);
  });
});

describe('submitTransferConfirm', () => {
  it('closes a revoked return before asking for the passcode', () => {
    const actions = { showError: jest.fn() };
    const global = {
      currentTransfer: {
        state: TransferState.Confirm, tokenId: 'ton:native', testCardReturnAddress: 'nft', ...NFT_TRANSFER,
      },
      byAccountId: {},
    } as unknown as GlobalState;

    getHandler('submitTransferConfirm')(global, actions);

    expect((setGlobal as jest.Mock).mock.lastCall[0].currentTransfer.state).toBe(TransferState.None);
    expect(actions.showError).toHaveBeenCalledWith({ error: 'This action is no longer available.' });
  });

  it('sends with the Remember Passcode window', () => {
    const { result, actions } = confirm(false);

    expect(actions.submitTransfer).toHaveBeenCalledWith({ enclaveToken: 'passcode:aa' });
    expect(result.currentTransfer.state).toBe(TransferState.Confirm);
  });

  // The recipient and the amount of such a transfer were chosen outside the app
  it('asks for the passcode for a transfer opened from a deeplink, a QR code or the agent', () => {
    const { result, actions } = confirm(true);

    expect(actions.submitTransfer).not.toHaveBeenCalled();
    expect(result.currentTransfer.state).toBe(TransferState.Password);
  });
});
