import type { ApiAddressInfo, ApiNetwork } from '../../../api/types';
import type { Account } from '../../../global/types';
import type { SearchLookupTarget } from '../types';
import type { AddressInfoByChain } from './addressLookup';

import { getEvmChains } from '../../../util/chain';
import {
  buildSearchTokens,
  getBestMatch,
  getSectionKeys,
  getSectionNames,
  getSectionResults,
  makeSearchToken,
  searchSections,
} from '../../../../tests/helpers/search';
import { buildAddressMatch, buildExternalWallets, parseAddressQuery } from './addressLookup';
import {
  buildExternalWalletDocuments, buildSiteDocuments, buildWalletDocuments, markTokenDocumentsAtAddress,
} from './sources';

const SECRET_PHRASE = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
// The TON constants down to the EVM address are one account
const BOUNCEABLE = 'EQBynBO23ywHy_CgarY9NK9FTz0yDsG82PtcbSTQgGoXwiuA';
const NON_BOUNCEABLE = 'UQBynBO23ywHy_CgarY9NK9FTz0yDsG82PtcbSTQgGoXwnZF';
const PLAIN_BASE64 = 'EQBynBO23ywHy/CgarY9NK9FTz0yDsG82PtcbSTQgGoXwiuA';
const RAW = '0:729c13b6df2c07cbf0a06ab63d34af454f3d320ec1bcd8fb5c6d24d0806a17c2';
const TESTNET_BOUNCEABLE = 'kQBynBO23ywHy_CgarY9NK9FTz0yDsG82PtcbSTQgGoXwpAK';
const TESTNET_NON_BOUNCEABLE = '0QBynBO23ywHy_CgarY9NK9FTz0yDsG82PtcbSTQgGoXws3P';
const BITCOIN_CASH_ADDRESS = 'qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a';
const PRIVATE_KEY = 'a1'.repeat(32);
const EVM_ADDRESS = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const DOMAIN = 'alice.ton';
const EVM_CHAINS = getEvmChains();

const NO_REQUESTS = { isPending: false, isTokenPending: false, failedTargets: [] };

function makeAccount(title: string, byChain: Account['byChain'], type: Account['type'] = 'mnemonic'): Account {
  return { title, type, byChain };
}

function resolve(chains: string[], resolvedAddress: string, addressName?: string): AddressInfoByChain {
  const info: ApiAddressInfo = { resolvedAddress, addressName };

  return Object.fromEntries(chains.map((chain) => [chain, info]));
}

/** The sections for a typed address or domain once the lookups have resolved it to `infoByChain` */
function searchAddress(text: string, infoByChain: AddressInfoByChain, {
  network = 'mainnet', accounts = [], tokens = [], sites = [], lookup = {},
}: {
  network?: ApiNetwork;
  accounts?: Array<[string, Account]>;
  tokens?: ReturnType<typeof makeSearchToken>[];
  sites?: string[];
  lookup?: { isPending?: boolean; isTokenPending?: boolean; failedTargets?: SearchLookupTarget[] };
}) {
  const accountChains = Object.fromEntries(['ton', ...EVM_CHAINS].map((chain) => [chain, { address: 'own' }]));
  const addressQuery = parseAddressQuery(text, network)!;
  const match = buildAddressMatch(addressQuery, infoByChain, accountChains);

  return searchSections([
    ...markTokenDocumentsAtAddress(buildSearchTokens(...tokens), match),
    ...buildWalletDocuments(accounts, match),
    ...buildExternalWalletDocuments(buildExternalWallets(addressQuery, infoByChain, accounts), match),
    ...buildSiteDocuments(sites),
  ], text, { requests: { lookup: { ...NO_REQUESTS, ...lookup } } });
}

describe('parseAddressQuery', () => {
  it('reads an address or a domain, trimmed, and no other text', () => {
    expect(parseAddressQuery(` ${NON_BOUNCEABLE} `, 'mainnet'))
      .toEqual({ text: NON_BOUNCEABLE, textByChain: { ton: NON_BOUNCEABLE } });
    expect(parseAddressQuery('wolf.t.me', 'mainnet'))
      .toEqual({ text: 'wolf.t.me', domain: 'wolf.t.me', textByChain: { ton: 'wolf.t.me' } });
    expect(parseAddressQuery('vitalik', 'mainnet')).toBeUndefined();
    expect(parseAddressQuery('toncoin', 'mainnet')).toBeUndefined();
    expect(parseAddressQuery('https://wolf.t.me', 'mainnet')).toBeUndefined();
  });

  it('looks up an ENS domain on Ethereum alone, and an EVM address on every EVM chain', () => {
    expect(parseAddressQuery('Vitalik.ETH', 'mainnet'))
      .toEqual({ text: 'Vitalik.ETH', domain: 'vitalik.eth', textByChain: { ethereum: 'vitalik.eth' } });
    expect(Object.keys(parseAddressQuery(EVM_ADDRESS, 'mainnet')!.textByChain)).toEqual(EVM_CHAINS);
  });

  it('ignores the letter case of a domain and keeps the one of an address', () => {
    expect(parseAddressQuery('Alice.TON', 'mainnet')).toMatchObject({ domain: 'alice.ton' });
    expect(parseAddressQuery('Wolf.T.me', 'mainnet')).toMatchObject({ domain: 'wolf.t.me' });
    expect(parseAddressQuery(EVM_ADDRESS, 'mainnet')!.textByChain).toMatchObject({ ethereum: EVM_ADDRESS });
    expect(parseAddressQuery(EVM_ADDRESS.replace('0x', '0X'), 'mainnet')).toBeUndefined();
  });

  it('turns a raw TON address and one in plain Base64 into the common spelling', () => {
    expect(parseAddressQuery(RAW, 'mainnet')!.textByChain).toEqual({ ton: BOUNCEABLE });
    expect(parseAddressQuery(RAW.toUpperCase(), 'mainnet')!.textByChain).toEqual({ ton: BOUNCEABLE });
    expect(parseAddressQuery(RAW, 'testnet')!.textByChain).toEqual({ ton: TESTNET_BOUNCEABLE });
    expect(parseAddressQuery(PLAIN_BASE64, 'mainnet')!.textByChain).toEqual({ ton: BOUNCEABLE });
    expect(parseAddressQuery(PLAIN_BASE64.replace('/', '+'), 'mainnet')).toBeUndefined();
    expect(parseAddressQuery('docs/search', 'mainnet')).toBeUndefined();
  });

  it('has nothing to look up for an address of the other network', () => {
    expect(parseAddressQuery(TESTNET_BOUNCEABLE, 'mainnet')).toEqual({ text: TESTNET_BOUNCEABLE, textByChain: {} });
    expect(parseAddressQuery(`bchtest:${BITCOIN_CASH_ADDRESS}`, 'mainnet')!.textByChain).toEqual({});
    expect(parseAddressQuery(`bchtest:${BITCOIN_CASH_ADDRESS}`, 'testnet')!.textByChain)
      .toEqual({ bitcoincash: BITCOIN_CASH_ADDRESS });
  });

  it.each([
    `${SECRET_PHRASE.replaceAll(' ', '-')}.ton`,
    `${SECRET_PHRASE.split(' ').slice(0, 6).join('-')}.ton`,
    `${SECRET_PHRASE.split(' ').slice(0, 6).join('-')}.TON`,
    PRIVATE_KEY,
    `1:${PRIVATE_KEY}`,
    `-1:${PRIVATE_KEY}`,
    `12:${PRIVATE_KEY}`,
  ])('never looks up a secret: %s', (query) => {
    expect(parseAddressQuery(query, 'mainnet')).toBeUndefined();
  });
});

describe('home.search.address', () => {
  const TOKEN = makeSearchToken(`ton:${BOUNCEABLE}`, { name: 'Jetton', tokenAddress: BOUNCEABLE });

  it('one-wallet: an address of several EVM chains gives one result that covers them all', () => {
    const sections = searchAddress(EVM_ADDRESS, resolve(EVM_CHAINS, EVM_ADDRESS, 'Vitalik'), {});

    expect(getBestMatch(sections)).toEqual({
      kind: 'externalWallet', chains: EVM_CHAINS, address: EVM_ADDRESS, addressName: 'Vitalik', domain: undefined,
    });
    expect(getSectionKeys(sections)).toEqual(['bestMatch', 'askAgent', 'searchWeb']);
  });

  it('contract-and-wallet: `View Wallet` stays below the token of the same address', () => {
    const sections = searchAddress(BOUNCEABLE, resolve(['ton'], BOUNCEABLE), { tokens: [TOKEN] });

    expect(getBestMatch(sections)).toMatchObject({ kind: 'token', token: TOKEN });
    expect(getSectionResults(sections, 'wallets')).toMatchObject([{ kind: 'externalWallet', address: BOUNCEABLE }]);
  });

  it('puts a saved wallet before a token, however the address is spelled, and offers no `View Wallet` for it', () => {
    const accounts: Array<[string, Account]> = [
      ['1-mainnet', makeAccount('Saved', { ton: { address: NON_BOUNCEABLE } }, 'view')],
    ];
    const sections = searchAddress(BOUNCEABLE, resolve(['ton'], BOUNCEABLE), { accounts, tokens: [TOKEN] });

    expect(getBestMatch(sections)).toMatchObject({ kind: 'wallet', accountId: '1-mainnet' });
    expect(getSectionNames(sections, 'tokens')).toEqual([TOKEN.tokenId]);
    expect(getSectionKeys(sections)).not.toContain('wallets');
  });

  it('finds the saved wallet and the known token of an address in another spelling before any network answers', () => {
    const accounts: Array<[string, Account]> = [
      ['1-mainnet', makeAccount('Saved', { ton: { address: BOUNCEABLE } }, 'view')],
    ];
    const lookup = { isPending: true, isTokenPending: true };
    const sections = searchAddress(NON_BOUNCEABLE, {}, { accounts, tokens: [TOKEN], lookup });

    expect(getSectionResults(sections, 'wallets')).toMatchObject([{ kind: 'wallet', accountId: '1-mainnet' }]);
    expect(getSectionNames(sections, 'tokens')).toEqual([TOKEN.tokenId]);
  });

  it.each([
    ['raw', RAW],
    ['plain Base64', PLAIN_BASE64],
  ])('finds the saved wallet, the known token and the new wallet of a %s address', (_, text) => {
    const accounts: Array<[string, Account]> = [
      ['1-mainnet', makeAccount('Saved', { ton: { address: NON_BOUNCEABLE } }, 'view')],
    ];
    const savedSections = searchAddress(text, {}, { accounts, tokens: [TOKEN] });
    const newSections = searchAddress(text, resolve(['ton'], BOUNCEABLE), {});

    expect(getBestMatch(savedSections)).toMatchObject({ kind: 'wallet', accountId: '1-mainnet' });
    expect(getSectionNames(savedSections, 'tokens')).toEqual([TOKEN.tokenId]);
    expect(getBestMatch(newSections)).toMatchObject({ kind: 'externalWallet', address: BOUNCEABLE, domain: undefined });
  });

  it.each([
    TESTNET_BOUNCEABLE, TESTNET_NON_BOUNCEABLE,
  ])('finds nothing on the mainnet by the testnet address %s', (text) => {
    const accounts: Array<[string, Account]> = [
      ['1-mainnet', makeAccount('Saved', { ton: { address: NON_BOUNCEABLE } })],
    ];
    const sections = searchAddress(text, {}, { accounts, tokens: [TOKEN] });

    expect(getSectionKeys(sections)).toEqual(['askAgent', 'searchWeb']);
  });

  it('finds the saved wallet on the testnet by a testnet address', () => {
    const accounts: Array<[string, Account]> = [
      ['1-testnet', makeAccount('Saved', { ton: { address: TESTNET_NON_BOUNCEABLE } })],
    ];

    expect(getBestMatch(searchAddress(TESTNET_BOUNCEABLE, {}, { network: 'testnet', accounts })))
      .toMatchObject({ kind: 'wallet', accountId: '1-testnet' });
  });

  it.each([
    `bitcoincash:${BITCOIN_CASH_ADDRESS}`, `BITCOINCASH:${BITCOIN_CASH_ADDRESS.toUpperCase()}`,
  ])('finds the saved Bitcoin Cash wallet by %s before the network answers', (text) => {
    const accounts: Array<[string, Account]> = [
      ['1-mainnet', makeAccount('Saved', { bitcoincash: { address: BITCOIN_CASH_ADDRESS } })],
    ];

    expect(getBestMatch(searchAddress(text, {}, { accounts })))
      .toMatchObject({ kind: 'wallet', accountId: '1-mainnet' });
    expect(getSectionKeys(searchAddress(`bchtest:${BITCOIN_CASH_ADDRESS}`, {}, { accounts })))
      .toEqual(['askAgent', 'searchWeb']);
  });

  it('takes a domain and the address it resolves to for one wallet', () => {
    const accounts: Array<[string, Account]> = [
      ['1-mainnet', makeAccount('Saved', { ton: { address: NON_BOUNCEABLE } })],
    ];

    expect(getBestMatch(searchAddress(DOMAIN, resolve(['ton'], BOUNCEABLE, DOMAIN), { accounts })))
      .toMatchObject({ kind: 'wallet', accountId: '1-mainnet' });
    expect(getBestMatch(searchAddress(DOMAIN, resolve(['ton'], BOUNCEABLE, DOMAIN), {})))
      .toMatchObject({ kind: 'externalWallet', chains: ['ton'], address: BOUNCEABLE, domain: DOMAIN });
  });

  describe('when a domain has moved away from the address of a saved wallet', () => {
    const NEW_ADDRESS = 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs';
    const STALE_WALLET: [string, Account] = [
      '1-mainnet', makeAccount('Saved', { ton: { address: NON_BOUNCEABLE, domain: DOMAIN } }),
    ];
    const STALE_RESULT = { kind: 'wallet', accountId: '1-mainnet' };

    it('offers the wallet at the new address, and lists the saved one under Wallets', () => {
      const sections = searchAddress(DOMAIN, resolve(['ton'], NEW_ADDRESS, DOMAIN), { accounts: [STALE_WALLET] });

      expect(getBestMatch(sections)).toMatchObject({ kind: 'externalWallet', address: NEW_ADDRESS, domain: DOMAIN });
      expect(getSectionResults(sections, 'wallets')).toMatchObject([STALE_RESULT]);
    });

    it('prefers the saved wallet at the new address to the one with the old domain', () => {
      const accounts: Array<[string, Account]> = [
        STALE_WALLET, ['2-mainnet', makeAccount('New', { ton: { address: NEW_ADDRESS } }, 'view')],
      ];
      const sections = searchAddress(DOMAIN, resolve(['ton'], NEW_ADDRESS, DOMAIN), { accounts });

      expect(getBestMatch(sections)).toMatchObject({ kind: 'wallet', accountId: '2-mainnet' });
      expect(getSectionResults(sections, 'wallets')).toMatchObject([STALE_RESULT]);
    });

    it('has no best match while the domain is looked up', () => {
      const sections = searchAddress(DOMAIN, {}, { accounts: [STALE_WALLET], lookup: { isPending: true } });

      expect(sections[0]).toEqual({ key: 'bestMatch', results: [], loadingIndex: 0 });
      expect(getSectionResults(sections, 'wallets')).toMatchObject([STALE_RESULT]);
    });

    it('has no best match after a failed lookup, which can be repeated', () => {
      const sections = searchAddress(DOMAIN, {}, { accounts: [STALE_WALLET], lookup: { failedTargets: ['wallet'] } });

      expect(getBestMatch(sections)).toBeUndefined();
      expect(getSectionResults(sections, 'viewWallet')).toEqual([{ kind: 'retryLookup', target: 'wallet' }]);
      expect(getSectionResults(sections, 'wallets')).toMatchObject([STALE_RESULT]);
    });
  });

  it('never takes a token at an address that differs in the letter case for the typed one', () => {
    const address = 'So11111111111111111111111111111111111111112';
    const token = makeSearchToken('solana:other', { chain: 'solana', tokenAddress: address.replace('So', 'so') });
    const sections = searchAddress(address, resolve(['solana'], address), { tokens: [token] });

    expect(getBestMatch(sections)).toMatchObject({ kind: 'externalWallet', chains: ['solana'], address });
  });

  it('finds the token contract that a domain resolves to', () => {
    const sections = searchAddress(DOMAIN, resolve(['ton'], NON_BOUNCEABLE, DOMAIN), { tokens: [TOKEN] });

    expect(getBestMatch(sections)).toEqual({ kind: 'token', token: TOKEN, isAtAddress: true });
  });

  it('gives a contract address of several chains a row for each, marked to name its chain', () => {
    const tokens = ['ethereum', 'base'].map((chain) => makeSearchToken(`${chain}:${EVM_ADDRESS}`, {
      chain, name: 'Coin', tokenAddress: EVM_ADDRESS,
    }));
    const typed = EVM_ADDRESS.toLowerCase();
    const sections = searchAddress(typed, resolve(EVM_CHAINS, typed), { tokens });

    expect([getBestMatch(sections), ...getSectionResults(sections, 'tokens')]).toEqual([
      { kind: 'token', token: tokens[1], isAtAddress: true }, { kind: 'token', token: tokens[0], isAtAddress: true },
    ]);
  });

  it('unresolved-domain: a placeholder holds the best match, while confirmed results show in their sections', () => {
    const sections = searchAddress(BOUNCEABLE, resolve(['ton'], BOUNCEABLE), {
      tokens: [TOKEN], lookup: { isPending: true, isTokenPending: true },
    });

    expect(sections[0]).toEqual({ key: 'bestMatch', results: [], loadingIndex: 0 });
    expect(getSectionResults(sections, 'tokens')).toHaveLength(1);
    expect(sections.find(({ key }) => key === 'tokens')?.loadingIndex).toBe(1);
    expect(getSectionResults(sections, 'wallets')).toHaveLength(1);
  });

  it('check-failed: a failed check leaves a row that repeats it, and the confirmed results stay', () => {
    const sections = searchAddress(BOUNCEABLE, resolve(['ton'], BOUNCEABLE), { lookup: { failedTargets: ['token'] } });

    expect(getBestMatch(sections)?.kind).toBe('externalWallet');
    expect(getSectionResults(sections, 'tokens')).toEqual([{ kind: 'retryLookup', target: 'token' }]);
  });

  it('no-fallback: a domain that does not resolve has no best match, whatever else its text finds', () => {
    const sections = searchAddress(DOMAIN, {}, {
      sites: [`https://${DOMAIN}/page`], lookup: { failedTargets: ['wallet'] },
    });

    expect(getBestMatch(sections)).toBeUndefined();
    expect(getSectionResults(sections, 'viewWallet')).toEqual([{ kind: 'retryLookup', target: 'wallet' }]);
    expect(getSectionResults(sections, 'sites')).toHaveLength(1);
  });
});
