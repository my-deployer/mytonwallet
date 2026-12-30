import type { ApiNetwork, ApiSwapAsset, ApiTokenWithPrice } from '../../api/types';
import type { GlobalState } from '../../global/types';

import { MYCOIN_MAINNET, MYCOIN_TESTNET, TONCOIN } from '../../config';
import {
  selectCurrentAccount,
  selectCurrentAccountTokenBalance,
  selectCurrentNetwork,
  selectToken,
} from '../../global/selectors';
import { findChainConfig, getDisplayOrderedChains } from '../chain';
import { toBig } from '../decimals';
import { normalizeSearchText } from '../search/searchEngine';
import { resolveLegacyTokenIdentifier } from '../tokenIdMigration';
import { getIsNativeToken } from '../tokens';
import { TONCOIN_TICKERS } from './constants';

export type LinkToken = ApiTokenWithPrice | ApiSwapAsset;

enum TrustTier {
  Listed,
  Popular,
  Official,
}

const TOKEN_ACTIONS = ['send', 'receive', 'fund', 'buy', 'sell', 'swap', 'stake', 'long', 'short'] as const;

export type TokenAction = typeof TOKEN_ACTIONS[number];

/** Explorer only needs the route, including `send/{chain}:{ticker}`, before the wallet resolves the target */
export function matchTokenActionPath(pathname: string) {
  const parts = pathname.split('/').filter(Boolean);
  const isTokenFirst = parts.length === 3 && parts[0] === 'token';
  if (!isTokenFirst && parts.length !== 2) return undefined;

  const [actionPart, tokenPart] = isTokenFirst ? [parts[2], parts[1]] : parts;
  const action = TOKEN_ACTIONS.find((tokenAction) => tokenAction === actionPart);
  if (!action) return undefined;

  return { action, tokenPart, isTokenFirst };
}

export function parseTokenActionPath(pathname: string) {
  const match = matchTokenActionPath(pathname);
  if (!match) return undefined;

  const { action, tokenPart, isTokenFirst } = match;
  const identifier = decodeURIComponent(tokenPart);
  // `send/{chain}:{address}` names a recipient, and `processSendDeeplink` tells it from `send/{chain}:{ticker}`
  if (!isTokenFirst && action === 'send' && identifier.includes(':')) return undefined;

  return { action, identifier };
}

/**
 * Finds the tokens that a link can name by an ID, `{ticker}` or `{chain}:{ticker}`; `pickPreferredToken` chooses between
 * several. Anyone can issue a token with a known ticker, so an official token wins over a popular one, and a ticker that
 * several other listed tokens share names none of them. Until the catalogue loads, such a rival can be missing, so only
 * an ID or an official token is found.
 */
export function findLinkTokens<T extends LinkToken>(
  global: GlobalState,
  identifier: string,
  tokens: T[],
  { isCatalogLoaded, network = selectCurrentNetwork(global) }: { isCatalogLoaded: boolean; network?: ApiNetwork },
): T[] {
  const separatorIndex = identifier.indexOf(':');
  const chain = separatorIndex === -1 ? undefined : identifier.slice(0, separatorIndex).toLowerCase();
  const name = identifier.slice(separatorIndex + 1);

  if (chain !== undefined) {
    const tokenId = resolveLegacyTokenIdentifier(`${chain}:${name}`);
    const token = tokens.find((candidate) => candidate.tokenId === tokenId);
    if (token) return [token];
  }

  const ticker = normalizeTicker(name);
  let bestTier = isCatalogLoaded ? TrustTier.Listed : TrustTier.Official;
  let candidates: T[] = [];

  for (const token of tokens) {
    if (chain !== undefined && token.chain !== chain) continue;
    if (normalizeTicker(token.symbol) !== ticker) continue;

    const tier = getTrustTier(global, token, network);
    if (tier === undefined || tier < bestTier) continue;
    if (tier > bestTier) candidates = [];

    bestTier = tier;
    candidates.push(token);
  }

  return bestTier === TrustTier.Listed && candidates.length > 1 ? [] : candidates;
}

/** Gram trades as GRAM or as TON, so its market is looked up by both */
export function getMarketTickers(ticker: string): Iterable<string> {
  return TONCOIN_TICKERS.has(normalizeSearchText(ticker)) ? TONCOIN_TICKERS : [ticker];
}

function normalizeTicker(value: string) {
  const ticker = normalizeSearchText(value).trim();
  return TONCOIN_TICKERS.has(ticker) ? normalizeSearchText(TONCOIN.symbol) : ticker;
}

function getTrustTier(global: GlobalState, token: LinkToken, network: ApiNetwork) {
  const { tokenId } = token;
  const chainConfig = findChainConfig(token.chain);
  const isOfficial = getIsNativeToken(tokenId)
    || tokenId === chainConfig?.usdtTokenId[network]
    || tokenId === chainConfig?.usdcTokenId?.[network]
    || chainConfig?.additionalTradeStablecoinIds?.includes(tokenId)
    || chainConfig?.additionalPerpsStablecoinIds?.includes(tokenId)
    || tokenId === (network === 'testnet' ? MYCOIN_TESTNET : MYCOIN_MAINNET).tokenId;

  if (isOfficial) return TrustTier.Official;
  if (token.isPopular) return TrustTier.Popular;

  // The catalogues also hold the tokens that anyone sent to the wallet and those that the user added by address
  const swapAsset = global.swapTokenInfo.byTokenId[tokenId];
  const isListed = (swapAsset && !swapAsset.isImported) || selectToken(global, tokenId)?.isFromBackend;

  return isListed ? TrustTier.Listed : undefined;
}

/** Returns `undefined` on a full tie: such tokens share a chain, so the ticker names neither of them */
export function pickPreferredToken<T extends LinkToken>(global: GlobalState, tokens: T[]): T | undefined {
  if (tokens.length < 2) return tokens[0];

  const accountChains = selectCurrentAccount(global)?.byChain ?? {};
  const orderedChains: string[] = getDisplayOrderedChains();

  const candidates = tokens.map((token) => {
    const chainIndex = orderedChains.indexOf(token.chain);

    return {
      token,
      // The candidates share a ticker, so their amounts compare without prices
      amount: toBig(selectCurrentAccountTokenBalance(global, token.tokenId), token.decimals).toNumber(),
      isOnAccountChain: token.chain in accountChains,
      chainIndex: chainIndex === -1 ? orderedChains.length : chainIndex,
    };
  });

  type Candidate = typeof candidates[number];

  function compareCandidates(a: Candidate, b: Candidate) {
    return b.amount - a.amount
      || Number(b.isOnAccountChain) - Number(a.isOnAccountChain)
      || a.chainIndex - b.chainIndex;
  }

  const [best, next] = candidates.sort(compareCandidates);

  return compareCandidates(best, next) ? best.token : undefined;
}
