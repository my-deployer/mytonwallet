import { useEffect, useRef, useState } from '../../../lib/teact/teact';

import type { PerpsCurrency, PerpsTradeState } from '../../../global/types';
import type { RoundingMode } from '../../../lib/big.js';

import { Big } from '../../../lib/big.js';
import {
  getPerpsFractionAmount, hasPerpsAmount, isPerpsAmountEqual, isPerpsNumber, PERPS_AMOUNT_DECIMALS,
} from '../../../global/helpers/perps';
import { getPerpsInputDecimals } from '../helpers/formatPerps';

import useLastCallback from '../../../hooks/useLastCallback';
import { useStateRef } from '../../../hooks/useStateRef';

/** The coins of the market as the unit of the amount field, where the amount is the size of the position */
export interface PerpsCoinUnit {
  symbol: string;
  decimals: number;
  /** The collateral in dollars that the size takes */
  toDollars: (size: string) => string;
  /**
   * The size that the collateral in dollars opens, on the precision of the field, rounded down by default. A positive
   * amount takes at least one step of the field, so the field keeps it, unless `canBeZero` asks for the size as it is.
   */
  toSize: (dollars: string, rounding?: RoundingMode, canBeZero?: boolean) => string;
}

type Unit = PerpsCurrency['code'] | 'coin';

interface Typed {
  text?: string;
  value?: string;
  unit: Unit;
}

/**
 * The text of the amount field of the trade forms, in the base currency or, as on Android, in the coins of the market.
 * The form keeps the collateral in dollars either way.
 */
export default function usePerpsAmountInput(
  value: string, currency: PerpsCurrency,
  onChange: (value?: string, typedAmount?: PerpsTradeState['typedAmount']) => void,
  coin?: PerpsCoinUnit,
  edit?: Pick<PerpsTradeState, 'currentAmount' | 'currentCollateral' | 'typedAmount'>,
) {
  const currentAmount = edit?.currentAmount;
  const isEdit = currentAmount !== undefined;
  const [isCoinUnitSelected, setIsCoinUnitSelected] = useState(false);
  const isCoinUnit = Boolean(coin) && (
    edit?.typedAmount && hasPerpsAmount(value) ? edit.typedAmount.unit === 'coin' : isCoinUnitSelected
  );
  const unit: Unit = isCoinUnit ? 'coin' : currency.code;
  // Keep the user's text across rate updates: converting their rounded dollars back can lose a digit.
  const [localInput, setLocalInput] = useState<Typed>();
  const typed = edit ? edit.typedAmount : localInput;
  const isCurrentInput = typed?.unit === unit && (edit !== undefined || localInput?.value === value);
  const currencyDecimals = getPerpsInputDecimals(currency);
  const text = isCurrentInput ? typed.text : toUnit(value, unit);
  const textRef = useStateRef(text);
  // What was typed before the last toggle and what it became, so that toggling back an untouched amount restores it
  const lastToggleRef = useRef<{ typed: Typed; text?: string }>();
  useEffect(() => {
    if (localInput && !isCurrentInput) {
      setLocalInput(undefined);
      lastToggleRef.current = undefined;
    }
  }, [localInput, isCurrentInput]);

  const updateInput = useLastCallback((newValue: string | undefined, newText: string | undefined, newUnit: Unit) => {
    if (edit) {
      onChange(newValue, { text: newText, unit: newUnit });
    } else {
      setLocalInput({ text: newText, value: newValue, unit: newUnit });
      onChange(newValue);
    }
  });

  // A size stays as typed while the price or the leverage changes, and the collateral it takes follows them
  useEffect(() => {
    if (!isCoinUnit || !isCurrentInput || !hasPerpsAmount(typed.text)) return;
    // The current amount stays unchanged at any price, and its coins follow the price
    if (isEdit && isPerpsAmountEqual(value, currentAmount)) {
      const newText = toUnit(value, unit);
      if (newText !== typed.text) updateInput(value, newText, unit);
      return;
    }

    const newValue = fromUnit(typed.text, unit);
    // Coins shown for an amount can be cut off, so they stand for it while its price gives them, as when the form
    // opens again after the review
    if (newValue === value || (isEdit && toUnit(value, unit) === typed.text)) return;

    // The amount before the last toggle no longer matches the size, so toggling back converts the current one
    lastToggleRef.current = undefined;
    updateInput(newValue, typed.text, typed.unit);
  }, [coin]); // eslint-disable-line react-hooks-static-deps/exhaustive-deps

  const change = useLastCallback((newText: string | undefined, newUnit: Unit) => {
    textRef.current = newText;
    updateInput(fromUnit(newText, newUnit), newText, newUnit);
  });

  function toUnit(dollars: string | undefined, targetUnit: Unit) {
    // Each tab holds the current amount on its own precision, and both show it from the exact collateral
    const isCurrent = isEdit && isPerpsAmountEqual(dollars, currentAmount);
    return isCurrent && targetUnit !== 'coin'
      ? convertToCurrency(edit!.currentCollateral ?? dollars, currency, Big.roundHalfUp)
      : convertToUnit(isCurrent ? edit!.currentCollateral ?? dollars : dollars, targetUnit, currency, coin);
  }

  function fromUnit(unitText: string | undefined, sourceUnit: Unit) {
    if (!isEdit || !isPerpsNumber(unitText)) return convertFromUnit(unitText, sourceUnit, currency, coin);
    // Typing the displayed amount again leaves the position as it is, to the micro-USDC of its margin
    if (isPerpsAmountEqual(unitText, toUnit(currentAmount, sourceUnit))) return currentAmount;

    return convertFromUnit(unitText, sourceUnit, currency, coin);
  }

  const handleChange = useLastCallback((newText?: string) => {
    if (!isEdit) lastToggleRef.current = undefined;
    change(newText, unit);
  });

  /** Switches the field's unit; `coinText` is the coins the field takes in place of the converted amount */
  const toggleUnit = useLastCallback((coinText?: string) => {
    if (!coin) return;

    const nextUnit: Unit = isCoinUnit ? currency.code : 'coin';
    const toggle = lastToggleRef.current;
    lastToggleRef.current = undefined;
    setIsCoinUnitSelected(!isCoinUnit);

    if (
      toggle?.typed.unit === nextUnit && toggle.text === textRef.current
      && fromUnit(toggle.typed.text, nextUnit) === toggle.typed.value
      // An edit keeps its amount as the unit switches, so another amount was typed since if it differs
      && (!isEdit || toggle.typed.value === value)
    ) {
      change(toggle.typed.text, nextUnit);
      return;
    }
    if (!hasPerpsAmount(textRef.current)) {
      textRef.current = undefined;
      setLocalInput(undefined);
      return;
    }

    const converted = nextUnit === 'coin' && coinText !== undefined
      ? coinText
      : toUnit(value, nextUnit);
    lastToggleRef.current = { typed: { text: textRef.current, value, unit }, text: converted };
    if (isEdit) {
      // The unit shows the same amount another way, so the amount keeps the digits the coins cut off
      textRef.current = converted;
      updateInput(value, converted, nextUnit);
      return;
    }
    change(converted, nextUnit);
  });

  // An amount set from a percentage is a share of the dollars, so the field shows it in the base currency
  const selectCurrencyUnit = useLastCallback(() => {
    if (!isEdit) lastToggleRef.current = undefined;
    if (!isCoinUnit) return;

    textRef.current = toUnit(value, currency.code);
    setIsCoinUnitSelected(false);
  });

  // Coins of an edit stay as typed when a lower price needs fewer digits
  const typedDecimals = isEdit ? text?.split('.')[1]?.length ?? 0 : 0;
  const decimals = isCoinUnit ? Math.max(coin.decimals, typedDecimals) : currencyDecimals;
  const adjustAmount = useLastCallback((percent: number) => {
    selectCurrencyUnit();
    const adjusted = getPerpsFractionAmount(
      textRef.current, 100 + percent, currencyDecimals, Big.roundHalfUp,
    );
    if (adjusted !== undefined) change(adjusted, currency.code);
  });

  return {
    value: text,
    /** The current amount of an edit as the field shows it in the base currency */
    currentValue: isEdit ? toUnit(currentAmount, currency.code) : undefined,
    /** The amount as the field shows it in the base currency, whichever unit it is in */
    currencyValue: isCoinUnit ? toUnit(value, currency.code) : text,
    decimals,
    currencyDecimals,
    isCoinUnit,
    onChange: handleChange,
    adjustAmount,
    toggleUnit,
    selectCurrencyUnit,
  };
}

function convertToUnit(value: string | undefined, unit: Unit, currency: PerpsCurrency, coin?: PerpsCoinUnit) {
  if (unit !== 'coin' || !coin) return convertToCurrency(value, currency);

  return isPerpsNumber(value) ? coin.toSize(value) : value;
}

function convertFromUnit(text: string | undefined, unit: Unit, currency: PerpsCurrency, coin?: PerpsCoinUnit) {
  if (unit !== 'coin' || !coin) return convertToDollars(text, currency);

  return isPerpsNumber(text) ? coin.toDollars(text) : text;
}

// Rounds down, so the field never shows more than the form holds. The money in a position rounds as its card shows it.
function convertToCurrency(value: string | undefined, currency: PerpsCurrency, rounding: RoundingMode = Big.roundDown) {
  if (!isPerpsNumber(value)) return value;

  return Big(value).mul(currency.rate).round(getPerpsInputDecimals(currency), rounding).toFixed();
}

// The field takes whole cents, and an amount rounded down never asks for more than the user typed
function convertToDollars(text: string | undefined, { rate }: PerpsCurrency) {
  if (!isPerpsNumber(text)) return text;

  return Big(text).div(rate).round(PERPS_AMOUNT_DECIMALS, Big.roundDown).toFixed();
}
