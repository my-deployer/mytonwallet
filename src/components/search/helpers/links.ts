import type { SearchResult } from '../types';
import type { SearchResultDocument } from './sources';

import { isSelfDeeplink } from '../../../util/deeplink';
import { getHasWords, getIsLongIdentifierQuery } from '../../../util/search/searchEngine';
import { getHasSentSecret, WEB_SCHEME_REGEX } from '../../../util/secretPhrase';
import { isValidUrl, normalizeUrl, safeParseUrl } from '../../../util/url';
import { getIsDomain } from './addressLookup';

export type SearchLinkResult = Extract<SearchResult, { kind: 'openWebsite' | 'openInApp' }>;

const WHITESPACE_REGEX = /\s/;

/**
 * The link that a query without spaces stands for: a deeplink of the app, or else a website. A website needs an
 * `http(s)` scheme or a dot in a bare host. A bare domain of a network, such as `wallet.ton` or `name.t.me`, names a
 * wallet rather than a website, while with a scheme, a path, a query or a fragment it is a website.
 *
 * Text with a secret, as `getHasSentSecret` finds it, is no link, even with the words joined by dots, slashes or URL
 * escapes: opening it would send the secret in a request and keep it in the browser history.
 */
export function buildLinkResult(query: string): SearchLinkResult | undefined {
  if (WHITESPACE_REGEX.test(query) || getHasSentSecret(query)) return undefined;
  if (isSelfDeeplink(query)) return { kind: 'openInApp', url: query };

  const hasScheme = WEB_SCHEME_REGEX.test(query);
  const url = normalizeUrl(query.replace(WEB_SCHEME_REGEX, ''));
  if (isSelfDeeplink(url)) return { kind: 'openInApp', url };

  const isWebsite = (hasScheme || query.includes('.')) && isValidUrl(url) && !getIsDomain(query);

  // The URL is kept in its parsed form, which `findPageDocuments` compares
  return isWebsite ? { kind: 'openWebsite', url: new URL(url).href, title: query } : undefined;
}

/** Whether the query can go to a search by words. A link and a long identifier find only what they name. */
export function getIsTextQuery(query: string) {
  return getHasWords(query) && !buildLinkResult(query) && !getIsLongIdentifierQuery(query);
}

/**
 * The apps and the visited sites that open the page of a website link. An app has several links, so it opens the one
 * typed. The scheme and the host ignore case, and a default port or an empty path make no difference, while another
 * path, query or fragment is another page.
 */
export function findPageDocuments(documents: SearchResultDocument[], link: SearchLinkResult): SearchResultDocument[] {
  if (link.kind !== 'openWebsite') return [];

  return documents.flatMap((document) => {
    const { payload } = document;
    if (payload.kind === 'site') return getIsSamePage(payload.url, link.url) ? [document] : [];
    if (payload.kind !== 'app' || !payload.pageUrls.some((url) => getIsSamePage(url, link.url))) return [];

    return [{ ...document, payload: { ...payload, url: link.url } }];
  });
}

function getIsSamePage(url: string, linkUrl: string) {
  return safeParseUrl(url)?.href === linkUrl;
}
