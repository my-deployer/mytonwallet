import React from '../../../lib/teact/teact';

import type { ApiPerpsQuote } from '../../../api/types';
import type { PerpsCurrency } from '../../../global/types';

import { Big } from '../../../lib/big.js';
import { formatPerpsMoneyRounded, formatPerpsPrice, formatPerpsUsdc } from '../helpers/formatPerps';

import useLang from '../../../hooks/useLang';

import DetailRow from '../DetailRow';

import styles from './TradeModal.module.scss';

export function MarginTopUpDetails({ quote, currency, szDecimals }: {
  quote: ApiPerpsQuote;
  currency: PerpsCurrency;
  szDecimals?: number;
}) {
  const lang = useLang();
  const available = Big(quote.marginTopUp!.maxMarginAmount);
  const isRemoval = quote.kind === 'marginRemoval';
  const after = isRemoval ? available.plus(quote.paymentAmount) : available.minus(quote.paymentAmount);

  return (
    <div className={styles.card}>
      {quote.funding === 'balance' && (
        <DetailRow
          className={styles.marginRow}
          valueClassName={styles.marginValue}
          label={lang('PerpsBalance')}
          prevValue={formatPerpsUsdc(available.toFixed())}
          value={formatPerpsUsdc(after.toFixed())}
        />
      )}
      <DetailRow
        className={styles.marginRow}
        valueClassName={styles.marginValue}
        label={lang('Invested')}
        prevValue={formatPerpsMoneyRounded(quote.previousCollateral, currency)}
        value={formatPerpsMoneyRounded(quote.collateral, currency)}
      />
      <DetailRow
        className={styles.marginRow}
        valueClassName={styles.marginValue}
        label={lang('Liquidation Price')}
        hint={lang('$perps_liquidation_price_hint')}
        prevValue={formatPerpsPrice(quote.liquidationPrice, currency, szDecimals)}
        value={formatPerpsPrice(quote.estimatedLiquidationPrice, currency, szDecimals)}
      />
    </div>
  );
}
