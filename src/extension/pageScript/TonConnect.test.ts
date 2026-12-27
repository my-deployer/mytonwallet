import type { Connector } from '../../util/PostMessageConnector';

async function injectWallet(isGramWallet: boolean) {
  if (isGramWallet) process.env.IS_GRAMWALLET = '1';
  else delete process.env.IS_GRAMWALLET;
  jest.resetModules();
  const { initTonConnect } = await import('./TonConnect');
  return initTonConnect({} as Connector);
}

afterEach(() => {
  delete (window as any).mytonwallet;
  delete (window as any).gramwallet;
  delete (window as any).tonwallet;
  delete process.env.IS_GRAMWALLET;
});

it.each([true, false])(
  'keeps coinstalled wallets separate when Gram Wallet loads first: %s',
  async (gramwalletFirst) => {
    const first = await injectWallet(gramwalletFirst);
    const second = await injectWallet(!gramwalletFirst);

    expect(window.gramwallet.tonconnect).toBe(gramwalletFirst ? first : second);
    expect(window.mytonwallet.tonconnect).toBe(gramwalletFirst ? second : first);
    expect((window as any).tonwallet).toBe(window.gramwallet);
    expect(window.gramwallet.tonconnect).not.toBe(window.mytonwallet.tonconnect);
  },
);

it('does not publish Gram Wallet aliases in a My Wallet build', async () => {
  const bridge = await injectWallet(false);

  expect(window.mytonwallet.tonconnect).toBe(bridge);
  expect((window as any).gramwallet).toBeUndefined();
  expect((window as any).tonwallet).toBeUndefined();
});
