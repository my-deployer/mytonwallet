import type {
  ApiBalanceByTokenId, ApiBaseCurrency, ApiChain, ApiCurrencyRates, ApiPerpsDepositAsset, ApiTokenWithPrice,
} from '../../../api/types';
import type { UserToken } from '../../../global/types';

import { ARBITRUM_USDC_MAINNET } from '../../../config';
import { buildUserTokenFromTokenInfo } from '../../../global/selectors';
import { getIsSupportedChain } from '../../../util/chain';
import { findSwapDepositBalance, getSwapDepositTokenIds } from '../../../util/swapDeposit';
import { isPerpsRouteDepositAsset } from '../../../api/common/perps';

const ARBITRUM_USDC_TOKEN: ApiTokenWithPrice = { ...ARBITRUM_USDC_MAINNET, percentChange24h: 0 };

export function buildPickerTokens(
  depositAssets: ApiPerpsDepositAsset[] = [],
  balancesByTokenId: ApiBalanceByTokenId = {},
  availableChains: Partial<Record<ApiChain, unknown>> = {},
  tokensByTokenId: Record<string, ApiTokenWithPrice>,
  baseCurrency: ApiBaseCurrency,
  currencyRates: ApiCurrencyRates,
): UserToken[] {
  const usdc = resolveArbitrumUsdc(tokensByTokenId);
  const tokens = [
    buildUserTokenFromTokenInfo(usdc, balancesByTokenId[usdc.tokenId] ?? 0n, baseCurrency, currencyRates),
  ];
  for (const asset of depositAssets) {
    // A token that pays through a route is listed under the wallet's own id, and only while the wallet holds it.
    // Most of the swap catalogue is such a token, so it is left out before anything is computed for it
    const isRouted = isPerpsRouteDepositAsset(asset);
    const balance = isRouted
      ? balancesByTokenId[asset.tokenId] ?? 0n : findSwapDepositBalance(balancesByTokenId, asset);
    if (isRouted && balance <= 0n) continue;
    if (!isRouted && getSwapDepositTokenIds(asset).includes(ARBITRUM_USDC_MAINNET.tokenId)) continue;

    const token = resolveDepositToken(asset, tokensByTokenId);
    if (!token || !(token.chain in availableChains)) continue;

    tokens.push(buildUserTokenFromTokenInfo(token, balance, baseCurrency, currencyRates));
  }

  return tokens;
}

export function resolveDepositToken(
  asset: ApiPerpsDepositAsset,
  tokensByTokenId: Record<string, ApiTokenWithPrice>,
): ApiTokenWithPrice | undefined {
  const known = tokensByTokenId[asset.tokenId];
  if (known) return fillMissingPrice(known, asset.priceUsd);
  if (!getIsSupportedChain(asset.blockchain)) return undefined;

  return {
    name: asset.name || asset.symbol,
    symbol: asset.symbol,
    chain: asset.blockchain,
    tokenId: asset.tokenId,
    decimals: asset.decimals,
    priceUsd: asset.priceUsd,
    percentChange24h: 0,
    image: asset.image || undefined,
    tokenAddress: asset.contract,
  };
}

export function resolveArbitrumUsdc(tokensByTokenId: Record<string, ApiTokenWithPrice>) {
  const known = tokensByTokenId[ARBITRUM_USDC_MAINNET.tokenId];

  return known ? fillMissingPrice(known, ARBITRUM_USDC_TOKEN.priceUsd) : ARBITRUM_USDC_TOKEN;
}

function fillMissingPrice(token: ApiTokenWithPrice, priceUsd: number): ApiTokenWithPrice {
  return token.priceUsd > 0 || !(priceUsd > 0) ? token : { ...token, priceUsd };
}
