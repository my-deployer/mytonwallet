import * as backend from '../common/backend';
import { setBackendConfigCache } from '../common/cache';
import { ApiServerError } from '../errors';
import { storage } from '../storages';
import { swapBuildTransfer } from './swap';

const ACCOUNT_ID = '0-testnet';
const REQUEST = {
  from: 'solana:native', to: 'solana:token', fromAddress: 'sender', fromAmount: '1', toMinAmount: '9',
};
const PRICE_MOVED = 'Jupiter quote moved below the requested minimum output';

describe('swapBuildTransfer', () => {
  beforeEach(() => {
    setBackendConfigCache({ country: 'DE', isLimited: false, isUpdateRequired: false, now: 0 });
    jest.spyOn(storage, 'getItem').mockResolvedValue({
      [ACCOUNT_ID]: { byChain: { ton: { version: 'W5', authToken: 'stored' } } },
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    ['a quote below the confirmed minimum', new ApiServerError(PRICE_MOVED, 400), 'SlippageError'],
    ['an offline fetch', new TypeError('Load failed'), 'ServerError'],
    ['a network failure', new DOMException('Offline', 'NetworkError'), 'ServerError'],
    ['a timeout', new DOMException('Request timed out.', 'TimeoutError'), 'ServerError'],
  ])('returns a display error for %s without repeating the build', async (_, failure, error) => {
    const post = jest.spyOn(backend, 'callBackendPost').mockRejectedValue(failure);

    await expect(swapBuildTransfer(ACCOUNT_ID, '', { ...REQUEST })).resolves.toEqual({ error });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an unrelated refusal', new ApiServerError('Invalid request', 400)],
    ['a server failure with a matching message', new ApiServerError(PRICE_MOVED, 500)],
    ['a programming error', new TypeError('Invalid argument')],
    ['a cancellation', new DOMException('Cancelled', 'AbortError')],
  ])('propagates %s', async (_, failure) => {
    jest.spyOn(backend, 'callBackendPost').mockRejectedValue(failure);

    await expect(swapBuildTransfer(ACCOUNT_ID, '', { ...REQUEST })).rejects.toBe(failure);
  });

  it('propagates a storage failure even when it resembles a network failure', async () => {
    const failure = new TypeError('Load failed');
    jest.mocked(storage.getItem).mockRejectedValueOnce(failure);

    await expect(swapBuildTransfer(ACCOUNT_ID, '', { ...REQUEST })).rejects.toBe(failure);
  });

  it('rejects an exchange order in place of a DEX build', async () => {
    jest.spyOn(backend, 'callBackendPost').mockResolvedValue({ route: 'cex' });

    await expect(swapBuildTransfer(ACCOUNT_ID, '', { ...REQUEST })).rejects.toThrow('Unexpected non-DEX response');
  });

  it.each([
    ['a price change', new ApiServerError(PRICE_MOVED, 400)],
    ['a lost response', new TypeError('Load failed')],
  ])('lets the route choose which attempt to retry after %s', async (_, failure) => {
    jest.spyOn(backend, 'callBackendPost').mockRejectedValue(failure);

    await expect(swapBuildTransfer(ACCOUNT_ID, '', { ...REQUEST }, {
      id: 'route', step: 'hop1', attemptId: 'attempt',
    })).rejects.toBe(failure);
  });
});
