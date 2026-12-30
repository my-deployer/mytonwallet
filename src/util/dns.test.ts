import { TON_DNS_ZONES } from '../config';
import {
  getDnsDomainZone,
  getDnsZoneByCollection,
  isEnsDomain,
  isEnsDomainPrefix,
  isTonChainDns,
} from './dns';

const correctDomains = [
  {
    zone: TON_DNS_ZONES.find((zone) => zone.suffixes[0] === 'ton'),
    domains: [
      { full: 'foo-bar.ton', base: 'foo-bar' },
      { full: 'sub.domain.ton', base: 'sub.domain' },
      { full: 'sub.sub.domain.ton', base: 'sub.sub.domain' },
    ],
  },
  {
    zone: TON_DNS_ZONES.find((zone) => zone.suffixes[0] === 't.me'),
    domains: [
      { full: 'foo-bar_baz.t.me', base: 'foo-bar_baz' },
      { full: 'sub.domain.t.me', base: 'sub.domain' },
      { full: 'sub.sub.domain.t.me', base: 'sub.sub.domain' },
    ],
  },
  {
    zone: TON_DNS_ZONES.find((zone) => zone.suffixes[0] === 'vip'),
    domains: [
      { full: 'boss777.vip', base: 'boss777' },
      { full: 'boss777.ton.vip', base: 'boss777' },
      { full: 'boss777.vip.ton', base: 'boss777' },
      { full: 'sub.domain.vip', base: 'sub.domain' },
      { full: 'sub.sub.domain.vip', base: 'sub.sub.domain' },
    ],
  },
  {
    zone: TON_DNS_ZONES.find((zone) => zone.suffixes[0] === 'grm'),
    domains: [
      { full: 'tele.grm', base: 'tele' },
      { full: 'sub.domain.grm', base: 'sub.domain' },
      { full: 'sub.sub.domain.grm', base: 'sub.sub.domain' },
    ],
  },
];

const incorrectDomains = [
  // Unknown TLD
  'mywallet.me',
  'tele.gram',
  'sub.domain.gram',
  'sub.sub.domain.gram',

  // Forbidden symbols
  'foo_bar.ton',
  'h@cker.t.me',
  'foo-bar.vip',
  ' domain.ton',

  // Too short
  'ton',
  'a.ton',
  't.me',
  'b.t.me',

  // Too long
  '0000000000111111111122222222223333333333444444444455555555556666666666777777777788888888889999999999'
  + '000000000011111111112222222222.ton',
  '0123456789012345678901234567890123456789.t.me',
  '012345678901234567890123456789.vip',
  '0000000000111111111122222222223333333333444444444455555555556666666666777777777788888888889999999999'
  + '000000000011111111112222222222.gram',
  '0000000000111111111122222222223333333333444444444455555555556666666666777777777788888888889999999999'
  + '000000000011111111112222222222.grm',

  // Too deep
  'one.two.three.domain.ton',
  'one.two.three.domain.t.me',
  'one.two.three.domain.vip',
  'one.two.three.domain.gram',
  'one.two.three.domain.grm',
];

describe('isTonBlockchainDns', () => {
  it.each(correctDomains.flatMap(({ domains }) => domains))(
    'returns true for $full',
    (domain) => {
      expect(isTonChainDns(domain.full)).toBe(true);
    },
  );

  it.each(incorrectDomains)(
    'returns false for %s',
    (domain) => {
      expect(isTonChainDns(domain)).toBe(false);
    },
  );
});

describe('isEnsDomain', () => {
  it.each([
    'vitalik.eth', 'Vitalik.ETH', 'jesse.base.eth', 'a.b.c.d.vitalik.eth', 'x.eth', '_dnslink.vitalik.eth', '1-2.eth',
    '🦇🔊.eth', 'кошелёк.eth',
  ])('returns true for %s', (domain) => {
    expect(isEnsDomain(domain)).toBe(true);
  });

  it.each([
    'eth', '.eth', 'vitalik.eth.', 'vitalik..eth', 'vitalik.ton', 'vitalik.eth.ton', 'vitalik', ' vitalik.eth',
    'my wallet.eth', 'https://vitalik.eth', 'app/vitalik.eth', 'user@vitalik.eth', 'vitalik.eth/path', 'ensfairy.xyz',
  ])('returns false for %s', (domain) => {
    expect(isEnsDomain(domain)).toBe(false);
  });
});

describe('isEnsDomainPrefix', () => {
  it('accepts every step of typing a domain', () => {
    const domain = 'jesse.base.eth';
    for (let length = 1; length <= domain.length; length++) {
      expect(isEnsDomainPrefix(domain.slice(0, length))).toBe(true);
    }
  });

  it.each(['.', 'vitalik..', 'my wallet', 'https:', 'ton://'])('rejects %j', (text) => {
    expect(isEnsDomainPrefix(text)).toBe(false);
  });
});

describe('getDnsDomainZone', () => {
  for (const { zone, domains } of correctDomains) {
    it.each(domains)(
      'recognizes $full',
      (domain) => {
        expect(getDnsDomainZone(domain.full)).toEqual({ base: domain.base, zone });
      },
    );
  }

  it.each(incorrectDomains)(
    'returns undefined for %s',
    (domain) => {
      expect(getDnsDomainZone(domain)).toBe(undefined);
    },
  );
});

describe('getDnsZoneByCollection', () => {
  it.each(TON_DNS_ZONES)(
    'finds $resolver',
    (zone) => {
      expect(getDnsZoneByCollection(zone.resolver)).toBe(zone);
    },
  );
});

describe('getTelegramAvatarUrlFromDomain', () => {
  async function withTelegramAvatarHelper(
    isGramWallet: boolean,
    run: (getTelegramAvatarUrlFromDomain: typeof import('./dns').getTelegramAvatarUrlFromDomain) => void,
  ) {
    const previousIsGramWallet = process.env.IS_GRAMWALLET;
    process.env.IS_GRAMWALLET = isGramWallet ? '1' : '0';

    try {
      await jest.isolateModulesAsync(async () => {
        const { getTelegramAvatarUrlFromDomain } = await import('./dns');
        run(getTelegramAvatarUrlFromDomain);
      });
    } finally {
      if (previousIsGramWallet === undefined) {
        delete process.env.IS_GRAMWALLET;
      } else {
        process.env.IS_GRAMWALLET = previousIsGramWallet;
      }
    }
  }

  it('returns undefined outside Gram Wallet', async () => {
    await withTelegramAvatarHelper(false, (getTelegramAvatarUrlFromDomain) => {
      expect(getTelegramAvatarUrlFromDomain('tonsbid.t.me')).toBeUndefined();
    });
  });

  it('returns a Telegram avatar URL for direct .t.me domains in Gram Wallet', async () => {
    await withTelegramAvatarHelper(true, (getTelegramAvatarUrlFromDomain) => {
      expect(getTelegramAvatarUrlFromDomain('tonsbid.t.me')).toBe('https://t.me/i/userpic/320/tonsbid.jpg');
      expect(getTelegramAvatarUrlFromDomain('  Foo-Bar_Baz.t.me  ')).toBe(
        'https://t.me/i/userpic/320/foo-bar_baz.jpg',
      );
    });
  });

  it('returns undefined for non-Telegram and Telegram subdomains in Gram Wallet', async () => {
    await withTelegramAvatarHelper(true, (getTelegramAvatarUrlFromDomain) => {
      expect(getTelegramAvatarUrlFromDomain('tonsbid.ton')).toBeUndefined();
      expect(getTelegramAvatarUrlFromDomain('sub.tonsbid.t.me')).toBeUndefined();
      expect(getTelegramAvatarUrlFromDomain()).toBeUndefined();
    });
  });
});
