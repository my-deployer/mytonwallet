import type {
  ApiBalanceByTokenId, ApiChain, ApiPerpsDepositAsset, ApiPerpsFundingSource, ApiTokenWithPrice,
} from '../../../api/types';

import { ARBITRUM_USDC_MAINNET } from '../../../config';
import { getIsSupportedChain } from '../../../util/chain';
import { toDecimal } from '../../../util/decimals';
import { findSwapDepositBalance, getSwapDepositTokenIds } from '../../../util/swapDeposit';
import { isPerpsRouteDepositAsset } from '../../../api/common/perps';

type FundingSource = { fundingSource: ApiPerpsFundingSource } | { depositTokenId: string };

/** The USDC that pays with no exchange: on the Futures Balance, and in the wallet on Arbitrum */
export type PerpsUsdcBalances = Record<'balance' | 'bridge', number>;

// A smaller Futures Balance pays for no order, so it does not go before a token worth more that has to be swapped first
const MIN_FUTURES_BALANCE = 0.25;

// Room for the fees of the order, the bridge and the network, over the dollars an edit adds
const FEE_SHARE = 0.05;
const FEE_DOLLARS = 1;

/**
 * What pays for an edit of a position by default, whichever tab is open: the Futures Balance, the USDC on Arbitrum or
 * a token of `depositAssets`, whichever is worth the most. The Futures Balance goes first among equals, since it
 * crosses no bridge. A token that has to be swapped first pays where the others hold nothing, or less than `required`,
 * the dollars an edit adds.
 */
export function findLargestFundingSource(
  spendableUsdc: string | undefined,
  depositAssets: ApiPerpsDepositAsset[] = [],
  balancesByTokenId: ApiBalanceByTokenId = {},
  availableChains: Partial<Record<ApiChain, unknown>> = {},
  tokensByTokenId: Record<string, ApiTokenWithPrice> = {},
  required = 0,
): FundingSource {
  const { direct, routed } = findWalletSources(depositAssets, balancesByTokenId, availableChains, tokensByTokenId);
  const spendable = Number(spendableUsdc ?? 0);
  const directValue = Math.max(direct.value, spendable);
  if (routed.tokenId && directValue < required && directValue < routed.value) return { depositTokenId: routed.tokenId };

  const largest = pickWalletSource(direct, routed);
  // A token that pays through a route swaps first, so it gives way to any balance that pays directly
  if (largest.isRouted ? spendable > MIN_FUTURES_BALANCE : spendable > 0 && spendable >= largest.value) {
    return { fundingSource: 'balance' };
  }

  return largest.tokenId ? { depositTokenId: largest.tokenId } : { fundingSource: 'bridge' };
}

export function getPerpsUsdcBalances(
  spendableUsdc?: string, balancesByTokenId: ApiBalanceByTokenId = {},
): PerpsUsdcBalances {
  return {
    balance: Number(spendableUsdc ?? 0),
    bridge: Number(toDecimal(balancesByTokenId[ARBITRUM_USDC_MAINNET.tokenId] ?? 0n, ARBITRUM_USDC_MAINNET.decimals)),
  };
}

/**
 * The source an edit moves to by itself after its amount has changed, or `undefined` while it keeps the `current` one,
 * as it does as long as that is USDC and covers `required`, the dollars the edit adds. USDC that has come in since
 * `pickedUsdc` takes over once it covers them. A source that holds too little gives way to the one worth the most if
 * that covers them.
 */
export function findFundingSourceForIncrease(
  {
    current, required, pickedUsdc, spendableUsdc, depositAssets = [], balancesByTokenId, availableChains,
    tokensByTokenId,
  }: {
    current: { fundingSource?: ApiPerpsFundingSource; depositTokenId?: string };
    required: number;
    pickedUsdc: PerpsUsdcBalances;
    spendableUsdc?: string;
    depositAssets?: ApiPerpsDepositAsset[];
    balancesByTokenId?: ApiBalanceByTokenId;
    availableChains?: Partial<Record<ApiChain, unknown>>;
    tokensByTokenId?: Record<string, ApiTokenWithPrice>;
  },
): FundingSource | undefined {
  const usdc = getPerpsUsdcBalances(spendableUsdc, balancesByTokenId);
  const findAsset = (tokenId: string) => depositAssets.find((asset) => asset.tokenId === tokenId);
  const getValue = ({ fundingSource, depositTokenId }: typeof current) => {
    if (!depositTokenId) return fundingSource === 'balance' ? usdc.balance : usdc.bridge;

    const asset = findAsset(depositTokenId);
    return asset ? getDepositAssetValue(asset, balancesByTokenId, availableChains, tokensByTokenId) : 0;
  };

  const currentValue = getValue(current);
  if (!current.depositTokenId && currentValue >= required) return undefined;

  const requiredWithFees = required * (1 + FEE_SHARE) + FEE_DOLLARS;
  const arrived = (['balance', 'bridge'] as const).find((source) => (
    usdc[source] > pickedUsdc[source] && usdc[source] >= requiredWithFees
  ));
  if (arrived) return { fundingSource: arrived };

  const largest = findLargestFundingSource(
    spendableUsdc, depositAssets, balancesByTokenId, availableChains, tokensByTokenId, required,
  );
  const getIsRouted = (tokenId?: string) => {
    const asset = tokenId ? findAsset(tokenId) : undefined;

    return Boolean(asset && isPerpsRouteDepositAsset(asset));
  };
  const largestTokenId = 'depositTokenId' in largest ? largest.depositTokenId : undefined;
  // A token that has to be swapped first pays only while the others don't cover the change
  if (getIsRouted(largestTokenId) !== getIsRouted(current.depositTokenId)) return largest;

  return currentValue < required && getValue(largest) >= requiredWithFees ? largest : undefined;
}

export function findDepositAssetWorthMore(
  depositAssets: ApiPerpsDepositAsset[],
  balancesByTokenId?: ApiBalanceByTokenId,
  availableChains?: Partial<Record<ApiChain, unknown>>,
  tokensByTokenId?: Record<string, ApiTokenWithPrice>,
) {
  const { direct, routed } = findWalletSources(depositAssets, balancesByTokenId, availableChains, tokensByTokenId);
  return pickWalletSource(direct, routed).tokenId;
}

/** Without a `tokenId`, the USDC on Arbitrum, which pays with no token named */
interface WalletSource {
  tokenId?: string;
  value: number;
}

/** The wallet's source worth the most among those that pay directly, and among those that have to be swapped first */
function findWalletSources(
  depositAssets: ApiPerpsDepositAsset[],
  balancesByTokenId: ApiBalanceByTokenId = {},
  availableChains: Partial<Record<ApiChain, unknown>> = {},
  tokensByTokenId: Record<string, ApiTokenWithPrice> = {},
): { direct: WalletSource; routed: WalletSource } {
  const usdcBalance = balancesByTokenId[ARBITRUM_USDC_MAINNET.tokenId] ?? 0n;
  let direct: WalletSource = {
    value: Number(toDecimal(usdcBalance, ARBITRUM_USDC_MAINNET.decimals)),
  };
  let routed: WalletSource = { value: 0 };

  for (const asset of depositAssets) {
    const isRouted = isPerpsRouteDepositAsset(asset);
    if (!isRouted && getSwapDepositTokenIds(asset).includes(ARBITRUM_USDC_MAINNET.tokenId)) continue;

    const value = getDepositAssetValue(asset, balancesByTokenId, availableChains, tokensByTokenId);
    if (isRouted) {
      if (value > routed.value) routed = { tokenId: asset.tokenId, value };
    } else if (value > direct.value) {
      direct = { tokenId: asset.tokenId, value };
    }
  }

  return { direct, routed };
}

/** What the wallet holds of the asset, in dollars */
function getDepositAssetValue(
  asset: ApiPerpsDepositAsset,
  balancesByTokenId: ApiBalanceByTokenId = {},
  availableChains: Partial<Record<ApiChain, unknown>> = {},
  tokensByTokenId: Record<string, ApiTokenWithPrice> = {},
) {
  // A token that pays through a route is listed under the wallet's own id
  const balance = isPerpsRouteDepositAsset(asset)
    ? balancesByTokenId[asset.tokenId] ?? 0n : findSwapDepositBalance(balancesByTokenId, asset);
  const known = tokensByTokenId[asset.tokenId];
  const chain = known?.chain ?? (getIsSupportedChain(asset.blockchain) ? asset.blockchain : undefined);
  if (balance <= 0n || !chain || !(chain in availableChains)) return 0;

  return Number(toDecimal(balance, known?.decimals ?? asset.decimals)) * asset.priceUsd;
}

// A token that pays through a route swaps first, so it is offered only when nothing in the wallet pays directly
function pickWalletSource(direct: WalletSource, routed: WalletSource): WalletSource & { isRouted?: boolean } {
  return direct.value > 0 || !routed.tokenId ? direct : { ...routed, isRouted: true };
}
