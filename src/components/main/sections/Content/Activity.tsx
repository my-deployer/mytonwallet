import React from '../../../../lib/teact/teact';

import type {
  ApiActivity,
  ApiBaseCurrency,
  ApiCurrencyRates,
  ApiNft,
  ApiPerpsFill,
  ApiPerpsMarketAsset,
  ApiStakingState,
  ApiSwapAsset,
  ApiTokenWithPrice,
} from '../../../../api/types';
import type { PerpsWithdrawalStop } from '../../../../global/helpers/perps';
import type { ActivityOperationStatus } from '../../../../global/selectors';
import type { Account, AppTheme, PerpsCurrency, SavedAddress } from '../../../../global/types';

import { getTransactionStakingPool } from '../../../../util/activities';

import FuturesActivity, { getFuturesActivityHeight } from './FuturesActivity';
import Swap, { getSwapHeight } from './Swap';
import Transaction, { getTransactionHeight } from './Transaction';

interface OwnProps {
  activity: ApiActivity;
  isLast?: boolean;
  isActive?: boolean;
  isSensitiveDataHidden?: boolean;
  isFuture?: boolean;
  /** A short list without dates, whose rows tell the day of an older activity in place of its time */
  isPreview?: boolean;
  withChainIcon?: boolean;
  className?: string;
  tokensByTokenId: Record<string, ApiTokenWithPrice>;
  swapTokensByTokenId: Record<string, ApiSwapAsset> | undefined;
  perpsAssetsById?: Record<string, ApiPerpsMarketAsset>;
  /** Needed by a list that may show perps rows */
  perpsCurrency?: PerpsCurrency;
  /** The trade of a perps row in the Futures history, which tells what it realized or put in */
  perpsFill?: ApiPerpsFill;
  /** What the close or the reduce of a perps row expects to realize, as the user reviewed it */
  perpsExpectedPnl?: string;
  /** How the withdrawal of the proceeds of a perps row's close or reduce stopped */
  perpsWithdrawalStop?: PerpsWithdrawalStop;
  appTheme: AppTheme;
  isFuturesEnabled?: boolean;
  addonTransferData?: unknown;
  operationStatus?: ActivityOperationStatus;
  nftsByAddress: Record<string, ApiNft> | undefined;
  currentAccountId: string;
  stakingStateByPool: Record<string, ApiStakingState>;
  savedAddresses: SavedAddress[] | undefined;
  accounts: Record<string, Account> | undefined;
  baseCurrency: ApiBaseCurrency;
  currencyRates: ApiCurrencyRates;
  shouldHideStakingAnnualYield?: boolean;
  onClick?: (id: string) => void;
}

export default function Activity({
  activity,
  isLast,
  isActive,
  isSensitiveDataHidden,
  isFuture,
  isPreview,
  withChainIcon,
  className,
  tokensByTokenId,
  swapTokensByTokenId,
  perpsAssetsById,
  perpsCurrency,
  perpsFill,
  perpsExpectedPnl,
  perpsWithdrawalStop,
  appTheme,
  isFuturesEnabled,
  addonTransferData,
  operationStatus,
  nftsByAddress,
  currentAccountId,
  stakingStateByPool,
  savedAddresses,
  accounts,
  baseCurrency,
  currencyRates,
  shouldHideStakingAnnualYield,
  onClick,
}: OwnProps) {
  if (activity.kind === 'swap') {
    return (
      <Swap
        activity={activity}
        tokensByTokenId={tokensByTokenId}
        swapTokensByTokenId={swapTokensByTokenId}
        isLast={isLast}
        isActive={isActive}
        className={className}
        appTheme={appTheme}
        accountChains={accounts?.[currentAccountId]?.byChain}
        isSensitiveDataHidden={isSensitiveDataHidden}
        isFuture={isFuture}
        isPreview={isPreview}
        onClick={onClick}
      />
    );
  } else if (activity.kind === 'perps') {
    return (
      <FuturesActivity
        activity={activity}
        tokensByTokenId={tokensByTokenId}
        perpsAssetsById={perpsAssetsById}
        perpsCurrency={perpsCurrency}
        perpsFill={perpsFill}
        perpsExpectedPnl={perpsExpectedPnl}
        perpsWithdrawalStop={perpsWithdrawalStop}
        isLast={isLast}
        isActive={isActive}
        className={className}
        appTheme={appTheme}
        isSensitiveDataHidden={isSensitiveDataHidden}
        isFuture={isFuture}
        isPreview={isPreview}
        onClick={onClick}
      />
    );
  } else {
    const doesNftExist = Boolean(activity.nft && nftsByAddress?.[activity.nft.address]);
    const { annualYield, yieldType } = stakingStateByPool[getTransactionStakingPool(activity)] ?? {};

    return (
      <Transaction
        currentAccountId={currentAccountId}
        transaction={activity}
        tokensByTokenId={tokensByTokenId}
        isActive={isActive}
        className={className}
        annualYield={annualYield}
        yieldType={yieldType}
        isLast={isLast}
        savedAddresses={savedAddresses}
        withChainIcon={withChainIcon}
        isFuturesEnabled={isFuturesEnabled}
        addonTransferData={addonTransferData}
        operationStatus={operationStatus}
        appTheme={appTheme}
        doesNftExist={doesNftExist}
        isSensitiveDataHidden={isSensitiveDataHidden}
        isFuture={isFuture}
        isPreview={isPreview}
        accounts={accounts}
        baseCurrency={baseCurrency}
        currencyRates={currencyRates}
        shouldHideStakingAnnualYield={shouldHideStakingAnnualYield}
        onClick={onClick}
      />
    );
  }
}

export function getActivityHeight(activity: ApiActivity) {
  if (activity.kind === 'swap') return getSwapHeight();
  if (activity.kind === 'perps') return getFuturesActivityHeight();

  return getTransactionHeight(activity);
}
