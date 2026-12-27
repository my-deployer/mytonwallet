import type { PerpsBalanceDepositState } from '../../../global/types';
import type { LangFn } from '../../../util/langProvider';

import { ARBITRUM_USDC_MAINNET } from '../../../config';
import { getChainTitle } from '../../../util/chain';
import { formatCurrencyExact, formatNumber } from '../../../util/formatNumber';
import { shortenAddress } from '../../../util/shortenAddress';
import { isolateLtr } from '../../../util/stringFormat';

type BalanceDepositQuote = PerpsBalanceDepositState['quote'];

export function formatBalanceDepositCredit(amount: string) {
  return formatNumber(amount, ARBITRUM_USDC_MAINNET.decimals, true, true);
}

export function getBalanceDepositRecipient(address?: string) {
  const network = getChainTitle('hyperliquid');

  return address ? `${network} · ${shortenAddress(address)}` : network;
}

export function formatBalanceDepositNetworkFee(lang: LangFn, quote: BalanceDepositQuote) {
  const fee = quote?.networkFee;
  if (!fee) return undefined;

  const formatted = formatCurrencyExact(fee.amount, fee.symbol);

  return fee.isMaximum ? lang('Up to %amount%', { amount: isolateLtr(lang, formatted) }) : formatted;
}
