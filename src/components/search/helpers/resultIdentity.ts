import type { ApiChain } from '../../../api/types';
import type { SearchResult } from '../types';
import { TOKEN_ADDRESS_FORMAT_BY_CHAIN } from '../../../api/types';

import { buildResultKey } from '../../../util/search/resultKey';
import { buildTokenId } from '../../../util/tokenId';
import { safeParseUrl } from '../../../util/url';

const TELEGRAM_HOSTS = new Set(['t.me', 'telegram.me']);
const WWW_PREFIX_REGEX = /^www\./;
const URL_PARTS_REGEX = /^[^:]+:\/\/[^/?#]*(.*)$/s;

/** A contract and a wallet may share an address, so the kind is a part of the key */
export function getResultKey(result: SearchResult) {
  const id = getResultId(result);

  return id === undefined ? undefined : buildResultKey(result.kind, id);
}

/** The rows that only act on the query have no ID */
export function getResultId(result: SearchResult) {
  switch (result.kind) {
    case 'token':
      return result.token.tokenId;
    case 'nft':
      return `${result.nft.chain}:${result.nft.address}`;
    case 'collection':
      return `${result.collection.chain}:${result.collection.address}`;
    case 'app':
      return getAppId(result.url);
    case 'site':
      return getPageId(result.url);
    case 'futuresMarket':
      return result.asset.id;
    case 'addonItem':
      return result.item.key;
    case 'wallet':
      return result.accountId;
    case 'externalWallet':
      return getWalletId(result.chains[0], result.address);
    case 'action':
    case 'setting':
      return result.entry.id;
    case 'chat':
      return result.item.thread.id;
    case 'recentSearch':
      return result.query.toLowerCase();
    default:
      return undefined;
  }
}

/** Every Telegram mini app is on the same host, so its bot identifies it */
export function getAppId(url: string) {
  const parsedUrl = safeParseUrl(url);
  if (!parsedUrl) return url;

  const host = parsedUrl.hostname.replace(WWW_PREFIX_REGEX, '');
  const bot = TELEGRAM_HOSTS.has(host) ? parsedUrl.pathname.split('/').find(Boolean) : undefined;

  return bot ? `t.me/${bot.toLowerCase()}` : host;
}

/** Only the scheme and the host ignore the letter case */
export function getPageId(url: string) {
  const parsedUrl = safeParseUrl(url);
  if (!parsedUrl) return url;

  const location = url.match(URL_PARTS_REGEX)?.[1] ?? '';

  return `${parsedUrl.protocol}//${parsedUrl.host}${location.startsWith('/') ? '' : '/'}${location}`;
}

/** The EVM chains share their wallets, and any spelling of an address gives the same ID */
export function getWalletId(chain: ApiChain, address: string) {
  const format = TOKEN_ADDRESS_FORMAT_BY_CHAIN[chain];
  const family = format === 'evm' ? format : chain;
  const canonicalAddress = format && getContractTokenId(chain, address)?.slice(chain.length + 1);

  return `${family}:${canonicalAddress || address}`;
}

export function getContractTokenId(chain: ApiChain, address: string) {
  try {
    return buildTokenId(chain, address);
  } catch {
    return undefined;
  }
}
