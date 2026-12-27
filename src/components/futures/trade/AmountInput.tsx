import type { TeactNode } from '../../../lib/teact/teact';
import React, { memo } from '../../../lib/teact/teact';

import type { PerpsCurrency } from '../../../global/types';

import buildClassName from '../../../util/buildClassName';
import { stopEvent } from '../../../util/domEvents';
import { getIsCurrencySymbolAtStart } from '../../../util/formatNumber';
import { formatPerpsQuantity, getPerpsCurrencySymbol } from '../helpers/formatPerps';

import useCurrentOrPrev from '../../../hooks/useCurrentOrPrev';
import useLang from '../../../hooks/useLang';

import TradeAmountInput from '../../swap/TradeAmountInput';

import tradeStyles from '../../swap/TokenTrade.module.scss';

interface OwnProps {
  /** The amount as entered, in the base currency or, with `coinSymbol`, in the coins of the market */
  value?: string;
  currency: PerpsCurrency;
  decimals: number;
  /** The coins of the market the field takes instead of the base currency */
  coinSymbol?: string;
  /**
   * The amount in the other unit, as in "0.0012 BTC" beside an amount in the base currency. Absent while it is
   * unknown.
   */
  unitText?: string;
  /**
   * The coins of the market while the amount in them waits for the price: the chip keeps its place with its last amount
   * in them, or zero, under the glare that the amounts waiting for an update show
   */
  loadingUnit?: string;
  /** Turns the chip into a button that switches the field between the base currency and the coins */
  onUnitToggle?: NoneToVoidFunction;
  /** Puts the cursor in the field once the form has opened, as `TradeAmountInput` describes */
  shouldFocus?: boolean;
  /**
   * Shows the clear button while the field has a value. The edit form keeps it off, since its "Current" line restores
   * the current amount.
   */
  canClear?: boolean;
  /** A control at the end of the row, level with the amount */
  action?: TeactNode;
  onChange: (value?: string) => void;
  onSubmit: (e: React.FormEvent | React.UIEvent) => void;
  onClear: NoneToVoidFunction;
}

/** The collateral field of the trade forms. The user types the amount in the base currency or the coins of the market. */
function AmountInput({
  value, currency, decimals, coinSymbol, unitText, loadingUnit, onUnitToggle, shouldFocus, canClear, action,
  onChange, onSubmit, onClear,
}: OwnProps) {
  const lang = useLang();
  // The chip keeps its place and its last text while it fades out, so the amount below does not move
  const renderedUnitText = useCurrentOrPrev(unitText, true);
  const currencySymbol = getPerpsCurrencySymbol(currency);
  const isSymbolAtStart = !coinSymbol && getIsCurrencySymbolAtStart(currencySymbol);

  function renderChipText() {
    if (!loadingUnit) return renderedUnitText;
    if (renderedUnitText?.includes(loadingUnit)) return renderedUnitText;

    return formatPerpsQuantity(loadingUnit, '0');
  }

  function renderChip() {
    if (!onUnitToggle) {
      const isHidden = !unitText && !loadingUnit;
      return (
        <bdi
          className={buildClassName(
            tradeStyles.valueChip,
            isHidden && tradeStyles.valueChipHidden,
            loadingUnit && 'glare-mask',
          )}
          aria-hidden={isHidden || undefined}
        >
          {renderChipText()}
        </bdi>
      );
    }

    return (
      <button
        type="button"
        className={tradeStyles.unitChip}
        aria-label={lang('Switch Amount Currency')}
        // Keeps the focus in the amount, so typing goes on in the other unit
        onMouseDown={stopEvent}
        onClick={onUnitToggle}
      >
        <bdi className={tradeStyles.unitChipText}>{renderChipText()}</bdi>
        <i className={buildClassName(tradeStyles.unitChipIcon, 'icon-switch')} aria-hidden />
      </button>
    );
  }

  return (
    <div className={tradeStyles.amountBlock}>
      {renderChip()}
      <TradeAmountInput
        id="perps-trade-amount"
        value={value}
        prefix={isSymbolAtStart ? currencySymbol : undefined}
        suffix={isSymbolAtStart ? undefined : (coinSymbol ?? currencySymbol)}
        decimals={decimals}
        noClear={!canClear}
        shouldFocus={shouldFocus}
        action={action}
        onChange={onChange}
        onPressEnter={onSubmit}
        onClear={onClear}
      />
    </div>
  );
}

export default memo(AmountInput);
