import React from '../../lib/teact/teact';

import buildClassName from '../../util/buildClassName';
import { DICTATION_MAX_DURATION_MS } from './helpers/dictationRecorder';

import useLang from '../../hooks/useLang';

import AgentVoiceRibbon from './AgentVoiceRibbon';

import styles from './AgentDictationStrip.module.scss';
import controls from './AgentInputBar.module.scss';

interface OwnProps {
  phase: 'recording' | 'recognizing';
  elapsedMs: number;
  preview?: string;
  peakLevel: number;
  holdZone?: 'stop' | 'cancel';
}

// The countdown appears this long before a dictation reaches its limit
const DICTATION_ENDING_MS = 10_000;

/** The search field shows the voice while it records and the status while it recognizes */
function AgentDictationStrip({
  phase, elapsedMs, peakLevel, holdZone, preview,
}: OwnProps) {
  const lang = useLang();

  if (phase === 'recognizing') {
    return (
      <div className={buildClassName(styles.dictation, styles.dictationRecognizing)}>
        <span className={styles.dictationRecognizingText} role="status">
          {preview || lang('$agent_dictation_recognizing')}
        </span>
      </div>
    );
  }

  const remainingMs = Math.max(0, DICTATION_MAX_DURATION_MS - elapsedMs);
  const isEnding = remainingMs <= DICTATION_ENDING_MS;
  const visiblePreview = holdZone !== 'cancel' && preview;
  return (
    <div className={styles.dictation}>
      <span className="visually-hidden" role="status">
        {isEnding ? lang('$agent_dictation_time_left', DICTATION_ENDING_MS / 1000) : visiblePreview}
      </span>
      {visiblePreview ? (
        <span className={buildClassName(controls.dictationText, controls.dictationPreview)} aria-hidden>
          <bdi>{preview}</bdi>
        </span>
      ) : holdZone ? (
        <span className={buildClassName(controls.dictationText, controls.dictationHint)}>
          {lang(holdZone === 'cancel' ? '$agent_dictation_release_to_cancel' : '$agent_dictation_release_to_stop')}
        </span>
      ) : (
        <span className={styles.ribbon}>
          <AgentVoiceRibbon isRecording ending="stop" level={peakLevel} />
        </span>
      )}
      {isEnding && (
        <span className={styles.dictationEnding}>
          {lang('$agent_dictation_time_left', Math.ceil(remainingMs / 1000))}
        </span>
      )}
    </div>
  );
}

export default AgentDictationStrip;
