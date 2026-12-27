import type { ApiProviderPaymentProof, UTXOChain } from '../types';

import { fetchJson } from '../../util/fetch';
import depositFixture from '../../../tests/fixtures/perpsDeposit.json';
import { mockWebLocks } from '../../../tests/helpers/webLocks';
import { getTonClient } from '../chains/ton/util/tonCore';
import { getWalletSeqno } from '../chains/ton/wallet';
import { getTronClient } from '../chains/tron/util/tronweb';
import { storage } from '../storages';
import { broadcastProviderPayment, hasPendingProviderPayment, type RecordedPayment } from './providerPayment';

jest.mock('../storages', () => ({ storage: { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() } }));
jest.mock('../../util/fetch', () => ({ ...jest.requireActual('../../util/fetch'), fetchJson: jest.fn() }));
jest.mock('../chains/ton/util/tonCore', () => ({
  ...jest.requireActual('../chains/ton/util/tonCore'), getTonClient: jest.fn(),
}));
jest.mock('../chains/ton/wallet', () => ({ ...jest.requireActual('../chains/ton/wallet'), getWalletSeqno: jest.fn() }));
jest.mock('../chains/tron/util/tronweb', () => ({
  ...jest.requireActual('../chains/tron/util/tronweb'), getTronClient: jest.fn(),
}));

const WALLET = depositFixture.permitData.values.from;

describe('converted Futures deposits across origin chains', () => {
  let saved: RecordedPayment | undefined;
  let restoreLocks: NoneToVoidFunction;
  const check = () => hasPendingProviderPayment('mainnet', WALLET);
  beforeAll(() => {
    restoreLocks = mockWebLocks();
  });
  afterAll(() => {
    restoreLocks();
  });
  beforeEach(() => {
    saved = undefined;
    jest.mocked(storage.getItem).mockImplementation(() => Promise.resolve(saved));
    jest.mocked(storage.setItem).mockImplementation((_key, value) => {
      saved = value as RecordedPayment;
      return Promise.resolve();
    });
  });

  it('checks TON sequence and signed deadline, and confirmed TRON inclusion or expiry', async () => {
    saved = { origin: 'ton', proof: { txId: 'message', from: 'sender', seqno: 7, validUntil: 100 } };
    jest.mocked(getWalletSeqno).mockResolvedValue(7);
    const getAddressInfo = jest.fn().mockResolvedValue({ sync_utime: 99 });
    jest.mocked(getTonClient).mockReturnValue({ getAddressInfo } as never);
    await expect(check()).resolves.toBe(true);
    getAddressInfo.mockResolvedValue({ sync_utime: 100 });
    await expect(check()).resolves.toBe(false);
    saved = { origin: 'ton', proof: { txId: 'message', from: 'sender', seqno: 7 } };
    await expect(check()).resolves.toBe(true);
    jest.mocked(getWalletSeqno).mockResolvedValue(8);
    await expect(check()).resolves.toBe(false);

    saved = { origin: 'tron', proof: { txId: 'signed', expiration: 100 } };
    const getConfirmedCurrentBlock = jest.fn().mockResolvedValue({ block_header: { raw_data: { timestamp: 99 } } });
    const getTransactionInfo = jest.fn().mockResolvedValue({});
    jest.mocked(getTronClient).mockReturnValue({ trx: { getConfirmedCurrentBlock, getTransactionInfo } } as never);
    await expect(check()).resolves.toBe(true);
    getTransactionInfo.mockResolvedValueOnce({ id: 'signed' });
    await expect(check()).resolves.toBe(false);
    getConfirmedCurrentBlock.mockResolvedValue({ block_header: { raw_data: { timestamp: 100 } } });
    await expect(check()).resolves.toBe(false);
  });

  it('sends a second TON payment once the first one is sent, and none after a lost reply', async () => {
    jest.mocked(storage.removeItem).mockImplementation(() => {
      saved = undefined;
      return Promise.resolve();
    });
    jest.mocked(getWalletSeqno).mockResolvedValue(7);
    const deposit = { address: WALLET, expiresAt: Date.now() + 60_000 };
    const broadcast = jest.fn();
    const submit = (seqno: number) => broadcastProviderPayment('mainnet', deposit, () => ({
      origin: 'ton', proof: { txId: `message ${seqno}`, from: 'sender', seqno }, retryKey: `wallet:sender:${seqno}`,
    }), broadcast);

    // A two-factor request waits for approval with no deadline, and the wallet sequence has not moved yet
    broadcast.mockResolvedValueOnce({ mfaRequestHash: 'request' });
    await expect(broadcastProviderPayment('mainnet', deposit, () => ({
      origin: 'ton',
      proof: { txId: 'request', from: 'sender', seqno: 3, extension: 'extension' },
      retryKey: 'mfa:sender:extension:3',
    }), broadcast)).resolves.toEqual({ mfaRequestHash: 'request' });
    broadcast.mockResolvedValueOnce({ txId: 'message 7' });
    await expect(submit(7)).resolves.toEqual({ txId: 'message 7' });
    expect(broadcast).toHaveBeenCalledTimes(2);

    broadcast.mockRejectedValueOnce(new Error('response lost'));
    await expect(submit(8)).resolves.toMatchObject({ isPending: true, txId: 'message 8' });
    await expect(submit(9)).resolves.toEqual({ error: 'EvmUserOperationPending' });
    expect(broadcast).toHaveBeenCalledTimes(3);
  });

  it.each<UTXOChain>(['bitcoin', 'litecoin', 'bitcoincash', 'dogecoin', 'zcash'])(
    'accepts only the same %s outpoint after a lost reply until its spend confirms', async (origin) => {
      const proof: ApiProviderPaymentProof = { txId: 'signed', inputTxId: 'parent', inputIndex: 1 };
      const deposit = { address: WALLET, expiresAt: Date.now() + 60_000 };
      const broadcast = jest.fn().mockRejectedValue(new Error('response lost'));
      const submit = (index: number) => broadcastProviderPayment('mainnet', deposit, () => ({
        origin, proof: { ...proof, inputIndex: index }, retryKey: `parent:${index}`,
      }), broadcast);
      jest.mocked(fetchJson).mockResolvedValue({ txid: 'parent', vout: [{ n: 1 }] });
      await expect(submit(1)).resolves.toMatchObject({ isPending: true, txId: 'signed' });
      await expect(submit(2)).resolves.toEqual({ error: 'EvmUserOperationPending' });
      expect(broadcast).toHaveBeenCalledTimes(1);
      await expect(submit(1)).resolves.toMatchObject({ isPending: true });
      expect(broadcast).toHaveBeenCalledTimes(2);
      jest.mocked(fetchJson).mockResolvedValue({ txid: 'parent', vout: [{ n: 1, spentHeight: 13 }] });
      await expect(check()).resolves.toBe(false);
    },
  );
});
