import { type ElementRef, useEffect } from '../lib/teact/teact';

import { IS_TOUCH_ENV } from '../util/windowEnvironment';

const ANIMATION_DURATION = 400;

export default function useFocusAfterAnimation(
  ref: ElementRef<HTMLInputElement>, isDisabled = false,
) {
  useEffect(() => {
    if (IS_TOUCH_ENV || isDisabled) {
      return;
    }

    setTimeout(() => {
      ref.current?.focus();
    }, ANIMATION_DURATION);
  }, [ref, isDisabled]);
}
