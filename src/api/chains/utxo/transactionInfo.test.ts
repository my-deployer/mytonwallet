import type { UtxoTransaction } from './types';

import { fetchJson } from '../../../util/fetch';
import { fetchTransactionById } from './transactionInfo';

jest.mock('../../../util/fetch', () => ({ fetchJson: jest.fn() }));

const TX_ID = '23da89e694db51605c18a6c96a1066c46fdb1f39326d577fe933b09514a78337';
const SENDER = 'bc1q7cyrfmck2ffu2ud3rn5l5a8yv6f0chkp0zpemf';
const OTHER_RECIPIENT = 'bc1q6hf23kxckch39mfsq3jl3mzhhg29wzwhx6x48n';
const WALLET = 'bc1qvl49upqhkzqy9apl3kwrg7np8dwrlcyl0q27fu';

// A mainnet transaction as `/api/v2/tx/` answers it: without `isOwn`, which only an address request has
const BATCH_PAYMENT: UtxoTransaction = {
  txid: TX_ID,
  version: 2,
  vin: [{
    txid: 'e846996b9b8c32d361342da4fc48f5adcd938b7e86bdd7f8dfbffef5e0d72a8a',
    vout: 3,
    sequence: 4294967293,
    n: 0,
    addresses: [SENDER],
    isAddress: true,
    value: '787338280',
  }],
  vout: [
    { value: '859457', n: 0, addresses: [OTHER_RECIPIENT], isAddress: true },
    { value: '915990', n: 1, addresses: [WALLET], isAddress: true },
    { value: '785560033', n: 2, addresses: [SENDER], isAddress: true },
  ],
  blockHash: '00000000000000000002a0b5db2a7f8d9087464c2586b546be7bce8eb53b8187',
  blockHeight: 850000,
  confirmations: 131574,
  blockTime: 1719689674,
  value: '787335480',
  valueIn: '787338280',
  fees: '2800',
};

describe('fetchTransactionById', () => {
  it.each([
    ['ID', { txId: TX_ID }],
    ['hash', { txHash: TX_ID }],
  ])('shows the wallet its own share of an incoming batch payment found by %s', async (_name, transaction) => {
    jest.mocked(fetchJson).mockReset().mockResolvedValue(BATCH_PAYMENT);

    const activities = await fetchTransactionById('bitcoin', {
      network: 'mainnet', walletAddress: WALLET, ...transaction,
    });

    expect(activities).toMatchObject([{
      id: TX_ID,
      kind: 'transaction',
      isIncoming: true,
      amount: 915990n,
      tokenId: 'bitcoin:native',
      fromAddress: SENDER,
      toAddress: WALLET,
      fee: 2800n,
      timestamp: 1719689674000,
      status: 'completed',
      shouldHide: false,
    }]);
    expect(fetchJson).toHaveBeenCalledTimes(1);
    expect(fetchJson).toHaveBeenCalledWith(expect.stringMatching(`/bitcoin/v2/api/v2/tx/${TX_ID}$`));
  });
});
