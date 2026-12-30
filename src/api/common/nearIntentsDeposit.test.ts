import statusFixture from '../../../tests/fixtures/nearIntentsDepositStatus.json';
import { assertNearIntentsDepositIntegrity } from './nearIntentsDeposit';

jest.mock('../chains', () => {
  const evm = { normalizeAddress: (address: string) => address.toLowerCase() };
  const chains = { arbitrum: evm, ethereum: evm, solana: { normalizeAddress: (address: string) => address } };
  return { __esModule: true, chains, default: chains };
});

// The fixture is 1Click's answer for a 20 USDC deposit paid with 0.013816441479772238 ETH, before it was paid
const WALLET = '0x3E9526b6E3648AbE93DE78994CF4A3EDBEbe6032';
const OTHER = '0x2222222222222222222222222222222222222222';
const deposit = { depositAddress: '0x2E99c2DE19589B593e59eF961b3EAe49614AF159' };
const expected = {
  recipient: WALLET,
  minCredit: '20',
  origin: { chain: 'ethereum' as const, refundTo: WALLET, amountIn: 13816441479772238n },
};

const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
// An excerpt of 1Click's token list: ETH on Ethereum, which the fixture's quote takes, and what it must not be taken for
const TOKENS = [
  { assetId: 'nep141:eth.omft.near', blockchain: 'eth', symbol: 'ETH' },
  {
    assetId: 'nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near',
    blockchain: 'eth',
    contractAddress: USDC.toLowerCase(),
    symbol: 'USDC',
  },
  { assetId: 'nep141:arb.omft.near', blockchain: 'arb', symbol: 'ETH' },
];
// 1Click starts refunds at the deadline of the request, three days before the address of the fixture goes inactive
const DEADLINE = Date.parse(statusFixture.quoteResponse.quoteRequest.deadline);

type Status = typeof statusFixture & { quoteResponse: { quote: { depositMemo?: string } } };

const originalFetch = global.fetch;
let fetchMock: jest.Mock<ReturnType<typeof fetch>, Parameters<typeof fetch>>;

function toUrl(url: Parameters<typeof fetch>[0]) {
  return new URL(url instanceof URL ? url.href : url as string);
}

function getStatusUrl() {
  return fetchMock.mock.calls.map(([url]) => toUrl(url)).find(({ pathname }) => pathname === '/v0/status')!;
}

function answer(change?: (status: Status) => void, httpStatus = 200) {
  const status = JSON.parse(JSON.stringify(statusFixture)) as Status;
  change?.(status);
  fetchMock.mockImplementation((url) => {
    const isStatus = toUrl(url).pathname === '/v0/status';
    const ok = !isStatus || httpStatus === 200;
    return Promise.resolve({
      ok, status: isStatus ? httpStatus : 200, json: () => Promise.resolve(isStatus ? status : TOKENS),
    } as Response);
  });
}

beforeEach(() => {
  jest.useFakeTimers().setSystemTime(new Date('2026-12-03T12:40:00Z'));

  fetchMock = jest.fn();
  global.fetch = fetchMock;
});

afterEach(() => {
  jest.useRealTimers();
  global.fetch = originalFetch;
});

test('accepts the address of an unpaid quote that credits the wallet and refunds it', async () => {
  answer();

  await expect(assertNearIntentsDepositIntegrity(deposit, expected)).resolves.toBe(DEADLINE);

  const url = getStatusUrl();
  expect(url.origin + url.pathname).toBe('https://1click.chaindefuser.com/v0/status');
  expect(Object.fromEntries(url.searchParams)).toEqual({ depositAddress: deposit.depositAddress });
});

test('accepts the recipient and the refund address in another letter case', async () => {
  answer((status) => {
    status.quoteResponse.quoteRequest.recipient = WALLET.toLowerCase();
    status.quoteResponse.quoteRequest.refundTo = WALLET.toLowerCase();
  });

  await expect(assertNearIntentsDepositIntegrity(deposit, expected)).resolves.toBe(DEADLINE);
});

test('accepts a token payment when 1Click takes that token on that chain', async () => {
  answer((status) => {
    status.quoteResponse.quoteRequest.originAsset = TOKENS[1].assetId;
  });

  const origin = { ...expected.origin, contract: USDC };
  await expect(assertNearIntentsDepositIntegrity(deposit, { ...expected, origin })).resolves.toBe(DEADLINE);
});

test.each<[string, string, string | undefined]>([
  ['the same coin on another chain', 'nep141:arb.omft.near', undefined],
  ['a token instead of the coin', TOKENS[1].assetId, undefined],
  ['the coin instead of a token', 'nep141:eth.omft.near', USDC],
  ['a token 1Click does not list', 'nep141:eth-0x1111111111111111111111111111111111111111.omft.near', undefined],
])('refuses an address whose quote takes %s', async (_, originAsset, contract) => {
  answer((status) => {
    status.quoteResponse.quoteRequest.originAsset = originAsset;
  });

  await expect(assertNearIntentsDepositIntegrity(deposit, { ...expected, origin: { ...expected.origin, contract } }))
    .rejects.toThrow('PerpsReviewChanged');
});

test.each<[string, (status: Status) => void]>([
  ['credits another account', (status) => { status.quoteResponse.quoteRequest.recipient = OTHER; }],
  ['refunds to another account', (status) => { status.quoteResponse.quoteRequest.refundTo = OTHER; }],
  ['pays out on another chain', (status) => {
    status.quoteResponse.quoteRequest.destinationAsset = 'nep141:eth.omft.near';
  }],
  ['credits a NEAR Intents account', (status) => { status.quoteResponse.quoteRequest.recipientType = 'INTENTS'; }],
  ['refunds to a NEAR Intents account', (status) => { status.quoteResponse.quoteRequest.refundType = 'INTENTS'; }],
  ['takes another amount', (status) => { status.quoteResponse.quote.amountIn = '13816441479772239'; }],
  ['may credit less than was reviewed', (status) => { status.quoteResponse.quote.minAmountOut = '1999999999'; }],
  ['is of another address', (status) => { status.quoteResponse.quote.depositAddress = OTHER; }],
  ['asks for a memo the build did not name', (status) => { status.quoteResponse.quote.depositMemo = '42'; }],
  ['was paid already', (status) => { status.status = 'SUCCESS'; }],
  ['has reached the start of refunds', (status) => {
    status.quoteResponse.quoteRequest.deadline = '2026-12-03T12:39:59Z';
  }],
  ['names no start of refunds', (status) => {
    delete (status.quoteResponse.quoteRequest as { deadline?: string }).deadline;
  }],
  ['has passed its deadline', (status) => { status.quoteResponse.quote.deadline = '2026-12-03T12:39:59Z'; }],
  ['has an address that went inactive', (status) => {
    status.quoteResponse.quote.timeWhenInactive = '2026-12-03T12:39:59Z';
  }],
  ['names an inactivity time that does not parse', (status) => {
    status.quoteResponse.quote.timeWhenInactive = 'soon';
  }],
  ['is a dry one', (status) => { status.quoteResponse.quoteRequest.dry = true; }],
  ['is missing', (status) => { delete (status as Partial<Status>).quoteResponse; }],
])('refuses an address whose quote %s', async (_, change) => {
  answer(change);

  await expect(assertNearIntentsDepositIntegrity(deposit, expected)).rejects.toThrow('PerpsReviewChanged');
});

test('returns the time the address goes inactive when it comes before the deadline', async () => {
  answer((status) => {
    status.quoteResponse.quote.timeWhenInactive = '2026-12-03T12:45:00Z';
  });

  await expect(assertNearIntentsDepositIntegrity(deposit, expected))
    .resolves.toBe(Date.parse('2026-12-03T12:45:00Z'));
});

test('refuses an address 1Click does not know', async () => {
  answer(undefined, 404);

  await expect(assertNearIntentsDepositIntegrity(deposit, expected)).rejects.toThrow('PerpsReviewChanged');
});

test('asks for a quote by its memo and accepts it when the memo is the same', async () => {
  answer((status) => {
    status.quoteResponse.quote.depositMemo = '42';
  });

  await expect(assertNearIntentsDepositIntegrity({ ...deposit, depositMemo: '42' }, expected))
    .resolves.toBe(DEADLINE);
  expect(getStatusUrl().searchParams.get('depositMemo')).toBe('42');
});

test('does not pass an address it could not check', async () => {
  fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

  const check = assertNearIntentsDepositIntegrity(deposit, expected);
  const settled = expect(check).rejects.toThrow();
  await jest.runAllTimersAsync();
  await settled;
});
