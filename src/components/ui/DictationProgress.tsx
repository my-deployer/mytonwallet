import React, { memo } from '../../lib/teact/teact';
import { getActions } from '../../global';

import type { DictationProgress as Progress } from '../../api/dictation/progress';
import type { LangFn } from '../../hooks/useLang';

import { getDictationProgress } from '../../api/dictation/progress';

import useDerivedState from '../../hooks/useDerivedState';
import useLang from '../../hooks/useLang';

import styles from './DictationProgress.module.scss';

const LENGTH = 2 * Math.PI * 14;

function getMessage(lang: LangFn, { percent, received, total, isWaiting }: Progress): string {
  if (isWaiting) return lang('$agent_dictation_waiting');
  const size = new Intl.NumberFormat(lang.code, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const values = [`${percent}%`, `${size.format(received / 1e6)} / ${size.format(total / 1e6)}`];
  return lang('$agent_dictation_progress', values) as string;
}

export function showDictationProgress(lang: LangFn) {
  const progress = getDictationProgress();
  if (progress) getActions().showToast({ message: getMessage(lang, progress) });
}

function DictationProgress() {
  const lang = useLang();
  const progress = useDerivedState(getDictationProgress);
  if (!progress) return undefined;

  return (
    <svg
      className={styles.ring}
      viewBox="0 0 30 30"
      role="img"
      aria-label={getMessage(lang, progress)}
      fill="none"
      stroke-width="1.5"
    >
      <circle cx="15" cy="15" r="14" stroke="currentColor" opacity="0.25" />
      <circle
        cx="15"
        cy="15"
        r="14"
        stroke={progress.isWaiting ? 'currentColor' : 'var(--color-accent)'}
        stroke-linecap="round"
        stroke-dasharray={progress.isWaiting ? '3 3' : LENGTH}
        stroke-dashoffset={progress.isWaiting ? 0 : LENGTH * (1 - progress.percent / 100)}
      />
    </svg>
  );
}

export default memo(DictationProgress);
