import React, { memo, useMemo } from '../../../lib/teact/teact';
import { withGlobal } from '../../../global';

import type { Account, PerpsCurrency } from '../../../global/types';
import type { ConfirmationAsset, ConfirmationRecipient } from '../../common/helpers/confirmationHeader';

import { ARBITRUM_USDC_MAINNET } from '../../../config';
import { selectAccount, selectAccountState } from '../../../global/selectors';
import { getAccountTitle } from '../../../util/account';
import { fromDecimal } from '../../../util/decimals';
import { getTelegramAvatarUrlFromDomain } from '../../../util/dns';
import { isolateLtr } from '../../../util/stringFormat';
import { convertPerpsMoney, formatPerpsUsdc, getPerpsCurrencySymbol, roundPerpsAmount } from '../helpers/formatPerps';

import useLang from '../../../hooks/useLang';

import ConfirmationHeader from '../../common/ConfirmationHeader';

interface OwnProps {
  amount: string;
  currency?: PerpsCurrency;
  accountId: string;
  releasedOperationId?: string;
}

interface StateProps {
  account?: Account;
  bridgeFee?: string;
}

function WithdrawalConfirmationHeader({
  amount, currency, accountId, account, bridgeFee,
}: OwnProps & StateProps) {
  const lang = useLang();

  const assets = useMemo((): ConfirmationAsset[] => [{
    type: 'token',
    token: ARBITRUM_USDC_MAINNET,
    amount: fromDecimal(amount, ARBITRUM_USDC_MAINNET.decimals),
    valueInCurrency: currency && {
      amount: roundPerpsAmount(convertPerpsMoney(amount, currency), currency).toFixed(),
      symbol: getPerpsCurrencySymbol(currency),
    },
  }], [amount, currency]);

  const recipient = useMemo((): ConfirmationRecipient | undefined => account && {
    type: 'wallet',
    name: getAccountTitle(account) ?? '',
    accountId,
    imageUrl: getTelegramAvatarUrlFromDomain(account.byChain.ton?.domain),
  }, [account, accountId]);

  return (
    <ConfirmationHeader
      assets={assets}
      amountSign="none"
      subtitlePrefix={lang('Withdraw to')}
      recipient={recipient}
      footnote={bridgeFee && `${lang('PerpsBridgeFee')} ${isolateLtr(lang, formatPerpsUsdc(bridgeFee))}`}
    />
  );
}

export default memo(withGlobal<OwnProps>((global, { accountId, releasedOperationId }): StateProps => {
  const accountState = releasedOperationId ? selectAccountState(global, accountId) : undefined;
  const reviewedFee = releasedOperationId && accountState?.perpsReceipts?.[releasedOperationId]?.quote.bridgeFee;

  return {
    account: selectAccount(global, accountId),
    bridgeFee: reviewedFee || accountState?.perps?.snapshot?.balanceWithdrawal?.bridgeFee,
  };
})(WithdrawalConfirmationHeader));
