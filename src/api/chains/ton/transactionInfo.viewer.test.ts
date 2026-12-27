import type { ApiActivity } from '../../types';

import { toBase64Address } from './util/tonCore';
import { callToncenterV3 } from './toncenter/other';
import { fetchTransactionById } from './transactionInfo';

jest.mock('../../common/addresses', () => ({
  ...jest.requireActual('../../common/addresses'),
  getNftSuperCollectionsByCollectionAddress: () => Promise.resolve({}),
}));
jest.mock('./toncenter/other', () => ({
  ...jest.requireActual('./toncenter/other'),
  callToncenterV3: jest.fn(),
}));

const SENDER = makeAccount('1');
const FIRST_RECIPIENT = makeAccount('2');
const SECOND_RECIPIENT = makeAccount('3');
const TOKEN_RECIPIENT = makeAccount('4');
const SENDER_JETTON_WALLET = makeAccount('5');
const RECIPIENT_JETTON_WALLET = makeAccount('6');
const JETTON = makeAccount('7');
const CONTRACT = makeAccount('8');
const SALE_CONTRACT = makeAccount('9');

const ROOT_HASH = 'EUK3g7wOzZ65DT8RCGB4ANqkRFrCJXwVIDsGYbFufRY=';
const FIRST_RECIPIENT_HASH = 'dIMvJoaodZakaH2AB+PuTVfHGBcw+KG3DKGF5hQv87A=';
// The same hash in the three forms Toncenter finds it by
const SECOND_RECIPIENT_HASH = 'CBlyhsUuxVovzn6QuZ8Lxm/+qoUgt1TZYkiWlOrVXXE=';
const SECOND_RECIPIENT_HASH_URL_SAFE = 'CBlyhsUuxVovzn6QuZ8Lxm_-qoUgt1TZYkiWlOrVXXE=';
const SECOND_RECIPIENT_HASH_HEX = '08197286c52ec55a2fce7e90b99f0bc66ffeaa8520b754d962489694ead55d71';
const SENDER_JETTON_WALLET_HASH = 'xEq8oJteBI8bZpz5zzhUQhGY8NkuMEjPDlDden4XEbw=';
const RECIPIENT_JETTON_WALLET_HASH = 'e61Zh7dye17zS0UfN+I+yIUz2TxLXkX8ZS3LFrm/588=';
const CONTRACT_HASH = 'kgVu7P4NCLGZ/lIUdzLRLa4cqioQnlQaeR8njl+rFxk=';
const MESSAGE_HASH = 'dJwFfI8YzJRRMwYiD0Zegb5d7HUrVh6Q+/hKREJh8Gs=';

const FIRST_PAYOUT = {
  ...makeAction('first', [ROOT_HASH, FIRST_RECIPIENT_HASH]),
  type: 'ton_transfer',
  details: { source: SENDER.raw, destination: FIRST_RECIPIENT.raw, value: '1000000000' },
};
const SECOND_PAYOUT = {
  ...makeAction('second', [ROOT_HASH, SECOND_RECIPIENT_HASH]),
  type: 'ton_transfer',
  details: { source: SENDER.raw, destination: SECOND_RECIPIENT.raw, value: '68709540946' },
};
const TOKEN_PAYOUT = {
  ...makeAction('token', [ROOT_HASH, SENDER_JETTON_WALLET_HASH, RECIPIENT_JETTON_WALLET_HASH, CONTRACT_HASH]),
  type: 'jetton_transfer',
  details: {
    asset: JETTON.raw,
    sender: SENDER.raw,
    receiver: TOKEN_RECIPIENT.raw,
    sender_jetton_wallet: SENDER_JETTON_WALLET.raw,
    receiver_jetton_wallet: RECIPIENT_JETTON_WALLET.raw,
    amount: '5000000',
  },
};

const MINT = {
  ...makeAction('mint', [ROOT_HASH, RECIPIENT_JETTON_WALLET_HASH]),
  type: 'jetton_mint',
  details: {
    asset: JETTON.raw,
    receiver: TOKEN_RECIPIENT.raw,
    receiver_jetton_wallet: RECIPIENT_JETTON_WALLET.raw,
    amount: '5000000',
  },
};
const BURN = {
  ...makeAction('burn', [ROOT_HASH, SENDER_JETTON_WALLET_HASH]),
  type: 'jetton_burn',
  details: {
    asset: JETTON.raw,
    owner: SENDER.raw,
    owner_jetton_wallet: SENDER_JETTON_WALLET.raw,
    amount: '5000000',
  },
};

// One transaction of the sender pays three recipients
const RESPONSE = {
  traces: [{
    trace_id: ROOT_HASH,
    actions: [FIRST_PAYOUT, SECOND_PAYOUT, TOKEN_PAYOUT],
    trace: { tx_hash: ROOT_HASH, children: [] },
    transactions: {
      [ROOT_HASH]: { account: SENDER.raw, in_msg: { opcode: '0x7369676e' }, out_msgs: [] },
      [FIRST_RECIPIENT_HASH]: { account: FIRST_RECIPIENT.raw },
      [SECOND_RECIPIENT_HASH]: { account: SECOND_RECIPIENT.raw },
      [SENDER_JETTON_WALLET_HASH]: { account: SENDER_JETTON_WALLET.raw },
      [RECIPIENT_JETTON_WALLET_HASH]: { account: RECIPIENT_JETTON_WALLET.raw },
      [CONTRACT_HASH]: { account: CONTRACT.raw },
    },
  }],
  address_book: Object.fromEntries([
    SENDER, FIRST_RECIPIENT, SECOND_RECIPIENT, TOKEN_RECIPIENT, SENDER_JETTON_WALLET, RECIPIENT_JETTON_WALLET, JETTON,
    SALE_CONTRACT,
  ].map(({ raw, address }) => [raw, { user_friendly: address }])),
  metadata: {
    [SENDER_JETTON_WALLET.raw]: makeJettonWalletMetadata(SENDER.raw),
    [RECIPIENT_JETTON_WALLET.raw]: makeJettonWalletMetadata(TOKEN_RECIPIENT.raw),
  },
};

const FIRST_SENT = { from: SENDER.address, to: FIRST_RECIPIENT.address, amount: -1000000000n, isIncoming: false };
const SECOND_SENT = { from: SENDER.address, to: SECOND_RECIPIENT.address, amount: -68709540946n, isIncoming: false };
const SECOND_RECEIVED = { ...SECOND_SENT, amount: 68709540946n, isIncoming: true };
const TOKEN_SENT = { from: SENDER.address, to: TOKEN_RECIPIENT.address, amount: -5000000n, isIncoming: false };
const TOKEN_RECEIVED = { ...TOKEN_SENT, amount: 5000000n, isIncoming: true };

describe('fetchTransactionById without a known wallet', () => {
  beforeEach(() => {
    jest.mocked(callToncenterV3).mockImplementation((network, path, data) => {
      const isMessage = data?.tx_hash === MESSAGE_HASH;
      return Promise.resolve(isMessage ? { traces: [], address_book: {}, metadata: {} } : RESPONSE);
    });
  });

  it.each([
    ['base64', SECOND_RECIPIENT_HASH],
    ['URL-safe base64', SECOND_RECIPIENT_HASH_URL_SAFE],
    ['hex', SECOND_RECIPIENT_HASH_HEX],
    ['prefixed hex', `0x${SECOND_RECIPIENT_HASH_HEX}`],
  ])('shows only the transfer of the recipient by the hash of its transaction in %s', async (_, hash) => {
    expect(await fetchShown(hash)).toEqual([SECOND_RECEIVED]);
  });

  it('shows the token transfer from the side of the wallet behind the jetton wallet', async () => {
    expect(await fetchShown(RECIPIENT_JETTON_WALLET_HASH)).toEqual([TOKEN_RECEIVED]);
    expect(await fetchShown(SENDER_JETTON_WALLET_HASH)).toEqual([TOKEN_SENT]);
  });

  it('shows minted tokens to the wallet behind the jetton wallet that the mint deploys', async () => {
    mockTraceActions([MINT, {
      ...makeAction('deploy', [RECIPIENT_JETTON_WALLET_HASH]),
      type: 'contract_deploy',
      details: { source: JETTON.raw, destination: RECIPIENT_JETTON_WALLET.raw },
    }]);

    expect(await fetchShown(RECIPIENT_JETTON_WALLET_HASH)).toEqual([{
      from: RECIPIENT_JETTON_WALLET.address, to: TOKEN_RECIPIENT.address, amount: 5000000n, isIncoming: true,
    }]);
  });

  it('shows burned tokens as spent by the wallet behind the jetton wallet', async () => {
    mockTraceActions([BURN]);

    expect(await fetchShown(SENDER_JETTON_WALLET_HASH)).toEqual([{
      from: SENDER.address, to: SENDER_JETTON_WALLET.address, amount: -5000000n, isIncoming: false,
    }]);
  });

  it.each([
    ['sent', TOKEN_PAYOUT, SENDER_JETTON_WALLET_HASH, SENDER.address, -5000000n],
    ['received', TOKEN_PAYOUT, RECIPIENT_JETTON_WALLET_HASH, TOKEN_RECIPIENT.address, 5000000n],
    ['minted', MINT, RECIPIENT_JETTON_WALLET_HASH, TOKEN_RECIPIENT.address, 5000000n],
    ['burned', BURN, SENDER_JETTON_WALLET_HASH, SENDER.address, -5000000n],
  ])('shows %s tokens to the wallet that the action names while the jetton wallet is not indexed', async (
    _, action, hash, walletAddress, amount,
  ) => {
    mockTraceActions([action], undefined, {});

    const [{ from, to, isIncoming, amount: shownAmount }] = await fetchShown(hash);

    expect({ wallet: isIncoming ? to : from, amount: shownAmount }).toEqual({ wallet: walletAddress, amount });
  });

  it.each([
    ['the trace id', ROOT_HASH],
    ['a message hash', MESSAGE_HASH],
    ['the hash of a contract that is no side of a transfer', CONTRACT_HASH],
  ])('shows all transfers of the signer by %s', async (_, hash) => {
    expect(await fetchShown(hash)).toEqual([FIRST_SENT, SECOND_SENT, TOKEN_SENT]);
  });

  it.each([
    ['only the swap', [ROOT_HASH, FIRST_RECIPIENT_HASH], ['swap']],
    ['the swap and a transfer', [ROOT_HASH, SENDER_JETTON_WALLET_HASH], ['swap', 'transaction']],
  ])('shows %s by the hash of a later transaction of the swap', async (_, transferHashes, kinds) => {
    mockTraceActions([{
      ...makeAction('swap', [ROOT_HASH, SENDER_JETTON_WALLET_HASH]),
      type: 'jetton_swap',
      details: {
        sender: SENDER.raw,
        dex_incoming_transfer: { asset: JETTON.raw, amount: '5000000000', source: SENDER.raw },
        dex_outgoing_transfer: { amount: '2000000000', destination: SENDER.raw },
      },
    }, { ...FIRST_PAYOUT, transactions: transferHashes }]);

    const activities = await fetchTransactionById({
      network: 'mainnet', walletAddress: '', txId: SENDER_JETTON_WALLET_HASH,
    });

    expect(activities.map(({ kind }) => kind)).toEqual(kinds);
  });

  it.each([
    ['a DEX router', ['stonfi_router', 'stonfi_router_v2'], SECOND_SENT],
    ['a jetton wallet of an unknown owner', ['jetton_wallet'], SECOND_SENT],
    ['a wallet', ['wallet_v5r1'], SECOND_RECEIVED],
    ['a Telegram wallet', ['tg_wallet'], SECOND_RECEIVED],
    ['a multisig wallet', ['multisig_v2'], SECOND_RECEIVED],
    ['an account Toncenter does not recognize', [], SECOND_RECEIVED],
  ])('shows the transfer to %s from the side of a wallet', async (_, interfaces, shown) => {
    mockTraceActions([SECOND_PAYOUT], {
      [SECOND_RECIPIENT.raw]: { user_friendly: SECOND_RECIPIENT.address, interfaces },
    });

    expect(await fetchShown(SECOND_RECIPIENT_HASH)).toEqual([shown]);
  });

  it('shows the purchase of an NFT to the buyer that signed it', async () => {
    mockTraceActions([{
      ...makeAction('purchase', [ROOT_HASH]),
      type: 'nft_purchase',
      details: {
        nft_item: CONTRACT.raw,
        old_owner: FIRST_RECIPIENT.raw,
        new_owner: SENDER.raw,
        is_purchase: true,
        price: '10800000000',
      },
    }]);

    expect(await fetchShown(ROOT_HASH)).toEqual([{
      from: FIRST_RECIPIENT.address, to: SENDER.address, amount: -10800000000n, isIncoming: false,
    }]);
  });

  describe('when an NFT sale pays wallets that are no side of the NFT transfer', () => {
    const SALE = {
      ...makeAction('sale', [ROOT_HASH, FIRST_RECIPIENT_HASH, SECOND_RECIPIENT_HASH]),
      type: 'nft_transfer',
      details: {
        nft_item: CONTRACT.raw,
        old_owner: SALE_CONTRACT.raw,
        new_owner: SENDER.raw,
        is_purchase: true,
        price: '20000000000',
        payout_amount: '18000000000',
        payout_address: SECOND_RECIPIENT.raw,
        royalty_amount: '1000000000',
        royalty_address: FIRST_RECIPIENT.raw,
      },
    };

    it.each([
      ['seller', SECOND_RECIPIENT_HASH, SECOND_RECIPIENT, 18000000000n],
      ['royalty recipient', FIRST_RECIPIENT_HASH, FIRST_RECIPIENT, 1000000000n],
    ])('shows the %s the payout by the hash of its transaction', async (_, hash, payee, amount) => {
      mockTraceActions([SALE]);

      expect(await fetchShown(hash)).toEqual([{
        from: payee.address, to: SENDER.address, amount, isIncoming: true,
      }]);
    });

    it('shows the buyer the purchase', async () => {
      mockTraceActions([SALE]);

      expect(await fetchShown(ROOT_HASH)).toEqual([{
        from: SALE_CONTRACT.address, to: SENDER.address, amount: -20000000000n, isIncoming: false,
      }]);
    });

    it('shows the purchase by the hash of a contract when the sale does not name whom it paid', async () => {
      mockTraceActions([{
        ...SALE,
        transactions: [ROOT_HASH, CONTRACT_HASH],
        details: { ...SALE.details, payout_address: undefined, payout_amount: undefined },
      }]);

      expect(await fetchShown(CONTRACT_HASH)).toEqual([{
        from: SALE_CONTRACT.address, to: SENDER.address, amount: -20000000000n, isIncoming: false,
      }]);
    });

    it('shows the payout to the seller that signed the sale', async () => {
      mockTraceActions([{
        ...SALE,
        details: { ...SALE.details, new_owner: FIRST_RECIPIENT.raw, payout_address: SENDER.raw },
      }]);

      expect(await fetchShown(ROOT_HASH)).toEqual([{
        from: SENDER.address, to: FIRST_RECIPIENT.address, amount: 18000000000n, isIncoming: true,
      }]);
    });
  });

  it('keeps the side of the wallet when the wallet is known', async () => {
    const shown = await fetchShown(SECOND_RECIPIENT_HASH, SENDER.address);

    expect(shown).toEqual([FIRST_SENT, SECOND_SENT, TOKEN_SENT]);
  });
});

function mockTraceActions(actions: AnyLiteral[], addressBook?: AnyLiteral, metadata: AnyLiteral = RESPONSE.metadata) {
  jest.mocked(callToncenterV3).mockResolvedValue({
    ...RESPONSE,
    traces: [{ ...RESPONSE.traces[0], actions }],
    address_book: { ...RESPONSE.address_book, ...addressBook },
    metadata,
  });
}

async function fetchShown(txId: string, walletAddress = '') {
  const activities = await fetchTransactionById({ network: 'mainnet', walletAddress, txId });
  return activities.map(getShownFields);
}

function getShownFields(activity: ApiActivity) {
  if (activity.kind !== 'transaction') throw new Error(`Unexpected activity kind ${activity.kind}`);

  const { fromAddress: from, toAddress: to, amount, isIncoming } = activity;
  return { from, to, amount, isIncoming };
}

function makeAccount(digit: string) {
  const raw = `0:${digit.repeat(64)}`;
  return { raw, address: toBase64Address(raw, false, 'mainnet') };
}

function makeJettonWalletMetadata(owner: string) {
  return { is_indexed: true, token_info: [{ type: 'jetton_wallets', extra: { owner } }] };
}

function makeAction(actionId: string, transactions: string[]) {
  return {
    trace_id: ROOT_HASH,
    action_id: actionId,
    start_lt: '1',
    end_lt: '2',
    end_utime: 1797966275,
    transactions,
    success: true,
    trace_external_hash: 'external-hash',
  };
}
