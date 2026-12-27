import { Wallet } from 'ethers';

import { hashHyperliquidL1Action } from './hyperliquidActionHash';

// Vectors of tests/signing_test.py in the official hyperliquid-python-sdk
const SDK_WALLET = new Wallet('0x0123456789012345678901234567890123456789012345678901234567890123');

function buildSdkOrder(order: Record<string, unknown>) {
  return { type: 'order', orders: [order], grouping: 'na' };
}

test('matches the connectionId of the official SDK', () => {
  const action = buildSdkOrder({ a: 4, b: true, p: '1670.1', s: '0.0147', r: false, t: { limit: { tif: 'Ioc' } } });

  expect(hashHyperliquidL1Action(action, 1677777606040))
    .toBe('0x0fcbeda5ae3c4950a548021552a4fea2226858c4453571bf3f24ba017eac2908');
});

const GTC_ORDER = { a: 1, b: true, p: '100', s: '100', r: false, t: { limit: { tif: 'Gtc' } } };

test.each([
  ['a number above 32 bits', { type: 'dummy', num: 100_000_000_000 },
    '0x53749d5b30552aeb2fca34b530185976545bb22d0b3ce6f62e31be961a59298'],
  ['an order', buildSdkOrder(GTC_ORDER), '0xd65369825a9df5d80099e513cce430311d7d26ddf477f5b3a33d2806b100d78e'],
  ['a string over 31 bytes', buildSdkOrder({ ...GTC_ORDER, c: '0x00000000000000000000000000000001' }),
    '0x41ae18e8239a56cacbc5dad94d45d0b747e5da11ad564077fcac71277a946e3'],
])('gives the signature of the official SDK for %s', async (_name, action, r) => {
  const signature = await SDK_WALLET.signTypedData(
    { name: 'Exchange', version: '1', chainId: 1337, verifyingContract: `0x${'0'.repeat(40)}` },
    { Agent: [{ name: 'source', type: 'string' }, { name: 'connectionId', type: 'bytes32' }] },
    { source: 'a', connectionId: hashHyperliquidL1Action(action, 0) },
  );

  // The SDK prints `r` without leading zeros
  expect(BigInt(signature.slice(0, 66))).toBe(BigInt(r));
});

// From `actionHash` of the backend's Hyperliquid SDK
test.each([
  [-10_000_000, '0xe30d44c1b38883bd8c578aa0a65923842b1c6c3aaf5d2c929eee954ef8e96b2e'],
  [5_000_000_000, '0x01d355ed95d21b83955c867a59a50a8a97a711a4091e25624a8882faf4b42b97'],
  [-5_000_000_000, '0xe526783da798c8d2233773f4d6965719999e501fbfd5a701adeb3690a3257309'],
])('hashes a margin change of %d', (ntli, hash) => {
  const action = { type: 'updateIsolatedMargin', asset: 0, isBuy: true, ntli };

  expect(hashHyperliquidL1Action(action, 1700000000123)).toBe(hash);
});

test.each([
  // eslint-disable-next-line no-null/no-null
  1.5, 2 ** 53, null, undefined, 1n, 'x'.repeat(256), Array(16).fill(0),
])('refuses a value outside the wire format', (value) => {
  expect(() => hashHyperliquidL1Action({ type: 'order', value }, 0)).toThrow(/Hyperliquid action/u);
});
