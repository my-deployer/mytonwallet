import type { TeactNode } from '../../lib/teact/teact';
import React, { memo, useEffect, useRef } from '../../lib/teact/teact';

import { IS_TOUCH_ENV } from '../../util/windowEnvironment';

import useLang from '../../hooks/useLang';

import RichNumberInput, { placeCaretAtTheEnd } from '../ui/RichNumberInput';

import styles from './TokenTrade.module.scss';

// Waits for the screen or the modal with the field to finish opening, as `useFocusAfterAnimation` does
const FOCUS_DELAY_MS = 400;

interface OwnProps {
  id: string;
  value?: string;
  prefix?: string;
  suffix?: string;
  decimals?: number;
  /** Colors the amount red, as when it is more than the balance */
  hasError?: boolean;
  /** Hides the clear button, which otherwise shows while the field has a value */
  noClear?: boolean;
  /**
   * Puts the cursor at the end of the field once the form has opened, so the amount can be typed without a click.
   * Only without an on-screen keyboard, which the focus would open.
   */
  shouldFocus?: boolean;
  /** A control at the end of the row, level with the amount */
  action?: TeactNode;
  onChange: (value?: string) => void;
  onPressEnter: (e: React.FormEvent | React.UIEvent) => void;
  onClear: NoneToVoidFunction;
}

/** The amount field of a trade form together with its clear button */
function TradeAmountInput({
  id, value, prefix, suffix, decimals, hasError, noClear, shouldFocus, action, onChange, onPressEnter, onClear,
}: OwnProps) {
  const lang = useLang();
  const inputRef = useRef<HTMLInputElement>();

  useEffect(() => {
    if (!shouldFocus || IS_TOUCH_ENV) return undefined;

    const timeout = window.setTimeout(() => {
      const input = inputRef.current;
      if (!input) return;

      input.focus({ preventScroll: true });
      placeCaretAtTheEnd(input);
    }, FOCUS_DELAY_MS);

    return () => window.clearTimeout(timeout);
  }, [shouldFocus]);

  // A switch of the unit rewrites the field, which leaves the cursor at its start
  useEffect(() => {
    const input = inputRef.current;
    if (input && document.activeElement === input) placeCaretAtTheEnd(input);
  }, [prefix, suffix]);

  function renderButton() {
    return !noClear && Boolean(value) && (
      <button type="button" className={styles.clearButton} aria-label={lang('Clear')} onClick={onClear}>
        <i className="icon-close-filled" aria-hidden />
      </button>
    );
  }

  return (
    <div className={styles.amountRow}>
      <RichNumberInput
        ref={inputRef}
        id={id}
        labelText={lang('Amount')}
        labelClassName="visually-hidden"
        value={value}
        prefix={prefix}
        suffix={suffix}
        decimals={decimals}
        hasError={hasError}
        className={styles.amountInput}
        inputClassName={styles.amountInputWrapper}
        valueClassName={styles.amountValue}
        onChange={onChange}
        onPressEnter={onPressEnter}
      />
      {renderButton()}
      {action}
    </div>
  );
}

export default memo(TradeAmountInput);
