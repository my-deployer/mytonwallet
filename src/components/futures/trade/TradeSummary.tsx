import React, { memo, useLayoutEffect, useRef } from '../../../lib/teact/teact';

import type { ApiPerpsPositionSide, ApiToken } from '../../../api/types';

import { Big } from '../../../lib/big.js';
import buildClassName from '../../../util/buildClassName';
import { formatNumber, getIsCurrencySymbolAtStart } from '../../../util/formatNumber';
import { MISSING_VALUE } from '../../../util/formatNumber';
import { ATTACHMENT_CLASS, SPIN_COIN_CLASS } from '../../successToast/helpers/spinClasses';
import { getPerpsValueTone } from '../helpers/formatPerps';
import { PERPS_AMOUNT_MASK } from '../helpers/sensitiveDataMasks';

import useFontScale from '../../../hooks/useFontScale';

import TokenIcon from '../../common/TokenIcon';
import SensitiveData from '../../ui/SensitiveData';

import styles from './TradeSummary.module.scss';

interface OwnProps {
  /** Absent when the SDK does not know it, and a dash shows instead */
  amount?: string;
  /** The amount before the operation, shown with an arrow to `amount` */
  prevAmount?: string;
  /** `amount` is the least the operation makes, shown as "≥ $113.50" */
  isAmountMinimum?: boolean;
  /** Defaults to the symbol of `token` */
  currency?: string;
  formatAmount?: (amount: string) => string;
  /** Shown above the amount, which then goes without its gray box */
  token?: ApiToken;
  /** Names the amount, as in "Profit and Loss" */
  caption?: string;
  label?: string;
  badge?: string;
  side?: ApiPerpsPositionSide;
  /** The amount is a profit or a loss, so it gets a plus or a minus */
  withSign?: boolean;
  isToned?: boolean;
  isSensitiveDataHidden?: true;
  /** An unknown amount is left out instead of showing a dash */
  shouldHideMissingAmount?: boolean;
  className?: string;
}

// The signs match `formatCurrencyExtended`
const SIGN_BY_TONE = {
  positive: '+ ',
  negative: '− ',
} as const;

function TradeSummary({
  amount,
  prevAmount,
  isAmountMinimum,
  currency: currencyProp,
  formatAmount,
  token,
  caption,
  label,
  badge,
  side,
  withSign,
  isToned,
  isSensitiveDataHidden,
  shouldHideMissingAmount,
  className,
}: OwnProps) {
  const amountRef = useRef<HTMLDivElement>();
  const { updateFontScale } = useFontScale(amountRef);

  const currency = currencyProp ?? token?.symbol ?? '';
  const isSymbolAtStart = getIsCurrencySymbolAtStart(currency);
  const isBoxed = !token;

  // A long change, as in "$12,345.67 → $12,400.12", shrinks to fit the width, as on iOS
  useLayoutEffect(updateFontScale, [
    amount, prevAmount, isAmountMinimum, currency, withSign, isBoxed, isSensitiveDataHidden, updateFontScale,
  ]);

  function formatAbsoluteAmount(value: string) {
    return (formatAmount ?? formatNumber)(Big(value).abs().toFixed());
  }

  const amountText = amount !== undefined ? formatAbsoluteAmount(amount) : undefined;
  const prevAmountText = prevAmount !== undefined ? formatAbsoluteAmount(prevAmount) : undefined;
  // A profit is green, and a loss reads in the text color, as a sent transfer does
  const tone = isToned && !isSensitiveDataHidden && amount !== undefined && getPerpsValueTone(amount) === 'positive'
    ? 'positive' : undefined;
  const isPrevAmountShown = prevAmountText !== undefined && (
    amountText === undefined || prevAmountText !== amountText || getSign(prevAmount!) !== getSign(amount!)
  );

  function renderAmount(value: string, text: string, isMinimum?: boolean) {
    const sign = withSign ? getSign(value) : '';
    const [wholePart, fractionPart] = text.split('.');
    const prefix = `${sign}${isSymbolAtStart ? currency : ''}`;

    return (
      <span className={styles.value}>
        {isMinimum && <span className={styles.symbol}>≥&nbsp;</span>}
        {prefix && <span className={styles.symbol}>{prefix}</span>}
        {wholePart}
        {fractionPart && <span className={styles.fraction}>.{fractionPart}</span>}
        {!isSymbolAtStart && <span className={styles.fraction}>&thinsp;{currency}</span>}
      </span>
    );
  }

  function renderAmounts() {
    return (
      <>
        {isPrevAmountShown && (
          <>
            {renderAmount(prevAmount!, prevAmountText)}
            <span className={styles.arrow}>→</span>
          </>
        )}
        {amount !== undefined ? renderAmount(amount, amountText!, isAmountMinimum) : MISSING_VALUE}
      </>
    );
  }

  return (
    <div className={buildClassName(styles.root, className)}>
      {token && (
        <TokenIcon
          token={token}
          size="xxx-large"
          className={buildClassName(styles.icon, badge && styles.iconWithBadge)}
          iconClassName={SPIN_COIN_CLASS}
        >
          {badge && (
            <span className={styles.badgeRow}>
              <span
                className={buildClassName(
                  styles.badge, side === 'short' ? styles.badgeShort : styles.badgeLong, ATTACHMENT_CLASS,
                )}
              >
                {badge}
              </span>
            </span>
          )}
        </TokenIcon>
      )}
      {(amount !== undefined || !shouldHideMissingAmount) && (
        <div
          ref={amountRef}
          className={buildClassName(
            styles.amount, isBoxed && styles.amountBoxed, tone && styles[`amount_${tone}`], 'rounded-font',
          )}
        >
          {isSensitiveDataHidden ? (
            <SensitiveData isActive {...PERPS_AMOUNT_MASK} align="center">
              {renderAmounts()}
            </SensitiveData>
          ) : renderAmounts()}
        </div>
      )}
      {caption && <div className={styles.caption}>{caption}</div>}
      {label && (
        <div
          className={buildClassName(
            styles.label,
            side === 'short' && styles.labelShort,
            side === 'long' && styles.labelLong,
          )}
        >
          {label}
        </div>
      )}
    </div>
  );
}

export default memo(TradeSummary);

function getSign(value: string) {
  const tone = getPerpsValueTone(value);

  return tone ? SIGN_BY_TONE[tone] : '';
}
