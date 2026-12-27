import { createMfaRequest } from './mfa';

it('requires a successful MFA response with a request ID before opening Telegram', async () => {
  const original = globalThis.fetch;
  const fetch = jest.fn();
  globalThis.fetch = fetch;
  const publish = () => createMfaRequest({
    walletAddress: 'wallet', payload: Buffer.alloc(0), signature: Buffer.alloc(0),
  });
  try {
    fetch.mockResolvedValueOnce({ ok: false, status: 400, json: () => Promise.resolve({ error: 'Rejected' }) });
    await expect(publish()).rejects.toMatchObject({ statusCode: 400 });
    fetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({}) });
    await expect(publish()).rejects.toThrow('Missing MFA request ID');
    fetch.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ reqId: 'request' }) });
    await expect(publish()).resolves.toEqual({ reqId: 'request' });
  } finally {
    globalThis.fetch = original;
  }
});
