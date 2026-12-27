import React, { memo } from '../../../lib/teact/teact';
import { getActions } from '../../../global';

import type { ApiPerpsFundingRequirements } from '../../../api/types';
import type { PerpsCurrency } from '../../../global/types';
import type { LangFn } from '../../../util/langProvider';

import { ARBITRUM, ARBITRUM_USDC_MAINNET } from '../../../config';
import { Big } from '../../../lib/big.js';
import { formatNumber } from '../../../util/formatNumber';
import { toNativeDigits } from '../../../util/nativeDigits';
import { isolateLtr } from '../../../util/stringFormat';
import { getPerpsUsdcShortfall } from '../../../api/common/perpsPresentation';
import { formatPerpsMoneyRounded } from '../helpers/formatPerps';

import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';

import TradeNotice from '../../swap/TradeNotice';

const AMOUNT_FRACTION_DIGITS = 2;

interface OwnProps {
  block: PerpsFundingBlock;
  isSwapDisabled: boolean;
  /** The requirements are being estimated anew for a changed amount, so the amount to buy is not known yet */
  isUpdating?: boolean;
}

type PerpsFundingBlock = {
  title: string;
  description: string;
  /** The text of the main button of the form */
  buttonText: string;
  action: 'receive' | 'buy';
  buyUsdc?: string;
  tokenId: string;
  tokenSymbol: string;
};

function FundingNotice({ block, isSwapDisabled, isUpdating }: OwnProps) {
  const shouldReceive = block.action === 'receive' || isSwapDisabled;
  const { openReceiveModal, startTokenTrade } = getActions();
  const lang = useLang();

  const handleAction = useLastCallback(() => {
    if (shouldReceive) {
      openReceiveModal({ chain: ARBITRUM.chain });
    } else {
      startTokenTrade({ tokenId: block.tokenId, direction: 'buy', buyUsdc: block.buyUsdc });
    }
  });

  const labelKey = shouldReceive ? 'PerpsReceiveToken' : 'Buy %token%';

  return (
    <TradeNotice
      title={block.title}
      message={block.description}
      actionTitle={shouldReceive || !isUpdating ? lang(labelKey, { token: block.tokenSymbol }) : undefined}
      onActionClick={handleAction}
    />
  );
}

export default memo(FundingNotice);

/**
 * What the account lacks on Arbitrum to pay for the trade: USDC for the deposit, ETH for the network fee, or both.
 * The notice shows before any amount is typed, so the user can top up first.
 */
export function getPerpsFundingBlock(
  lang: LangFn,
  funding: ApiPerpsFundingRequirements,
  currency: PerpsCurrency,
  isEdit: boolean,
  requiredUsdc?: string,
  walletBalance = funding.usdcBalance,
): PerpsFundingBlock | undefined {
  if (!funding.needsUsdc && !funding.needsEth) return undefined;

  // A wallet without ETH pays the network fee in USDC, so buying only the deposit would leave the fee unpaid
  const minimum = Big(funding.requiredUsdc).plus(funding.requiredGasUsdc);
  const required = requiredUsdc && minimum.lt(requiredUsdc) ? requiredUsdc : minimum.toFixed();
  const minUsdc = formatAmountRoundedUp(required);
  const buyUsdc = funding.needsUsdc ? getPerpsUsdcShortfall(required, walletBalance) : undefined;
  const feeEth = formatAmountRoundedUp(funding.requiredEth);

  if (!buyUsdc && !funding.needsEth) return undefined;

  if (buyUsdc && funding.needsEth) {
    return {
      title: lang('PerpsFundingMissingTitle'),
      description: lang('$perps_funding_missing', { minUSDC: minUsdc, feeETH: feeEth }) as string,
      buttonText: lang('Not Enough Funds'),
      action: 'buy',
      buyUsdc,
      tokenId: ARBITRUM_USDC_MAINNET.tokenId,
      tokenSymbol: ARBITRUM_USDC_MAINNET.symbol,
    };
  }

  if (buyUsdc) {
    return {
      title: lang('$not_enough_symbol_lowercase', { symbol: ARBITRUM_USDC_MAINNET.symbol }) as string,
      description: lang(isEdit ? '$perps_funding_usdc_increase' : '$perps_funding_usdc', {
        minUSDC: minUsdc,
      }) as string,
      buttonText: lang('Not Enough %symbol%', { symbol: ARBITRUM_USDC_MAINNET.symbol }) as string,
      action: 'buy',
      buyUsdc,
      tokenId: ARBITRUM_USDC_MAINNET.tokenId,
      tokenSymbol: ARBITRUM_USDC_MAINNET.symbol,
    };
  }

  return {
    title: lang('PerpsFundingGasTitle'),
    description: lang('$perps_funding_gas', {
      feeETH: feeEth,
      feeFiat: isolateLtr(lang, formatPerpsMoneyRounded(funding.requiredEthUsd, currency)),
    }) as string,
    buttonText: lang('Not Enough %symbol%', { symbol: ARBITRUM.symbol }) as string,
    action: 'receive',
    tokenId: ARBITRUM.tokenId,
    tokenSymbol: ARBITRUM.symbol,
  };
}

function formatAmountRoundedUp(value: Big | string) {
  return toNativeDigits(formatNumber(value, AMOUNT_FRACTION_DIGITS, undefined, undefined, Big.roundUp));
}
