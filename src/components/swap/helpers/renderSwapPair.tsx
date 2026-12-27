import type { TeactNode } from '../../../lib/teact/teact';
import React from '../../../lib/teact/teact';

import type { LangFn } from '../../../util/langProvider';

import buildClassName from '../../../util/buildClassName';
import { isolateLtrPair } from '../../../util/stringFormat';

import styles from '../Swap.module.scss';

/** Names what is swapped for what, as "Swap TON › USDT", with the pair from left to right in every language */
export default function renderSwapPair(lang: LangFn, symbolIn = '', symbolOut = '') {
  return lang('$swap_from_to', {
    ...isolateLtrPair(lang, symbolIn, symbolOut),
    icon: <i className={buildClassName('icon-chevron-right', styles.swapArrowIcon)} aria-hidden />,
  }) as TeactNode[];
}
