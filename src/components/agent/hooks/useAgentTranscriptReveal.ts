import { useEffect, useRef, useState } from '../../../lib/teact/teact';
import { getGlobal } from '../../../global';

import type { DictationSelection, DictationTextPart } from '../helpers/dictationText';

import { ANIMATION_LEVEL_MIN } from '../../../config';
import DictationText from '../helpers/dictationText';
import { STREAMED_CHARACTER_DURATION_MS } from '../helpers/streamingTextAppearance';

import useLastCallback from '../../../hooks/useLastCallback';
import { useMediaQuery } from '../../../hooks/useMediaQuery';

/** A character settles in the text's colour this long after it comes, as a streamed answer's does */
export const TRANSCRIPT_CHARACTER_SETTLE_MS = STREAMED_CHARACTER_DURATION_MS;
/** Where motion is reduced, each character fades in over this long */
export const TRANSCRIPT_FADE_MS = 300;

export interface AgentTranscriptReveal {
  /** The field's text: what the user typed, and the characters the dictation brought, which come and go */
  parts: DictationTextPart[];
  /** Characters fade in instead of coming in out of a glow */
  isReduced: boolean;
  /** The transcript came into the field as the recording was heard, so the field shows no recognition */
  isLive: boolean;
  /** The recognized transcript is coming in, rather than what the user types and moves while recording */
  isCommitted: boolean;
}

// A layout switch finishes these before either layout saves its draft
const runningReveals = new Set<NoneToVoidFunction>();

interface RevealState {
  text: DictationText;
  isLive: boolean;
  isCommitted: boolean;
  isReduced: boolean;
  frame?: number;
}

/**
 * The field's text while the user dictates. What the recording hears goes where the caret is (`startDictation`,
 * `showLiveTranscript`), and the user may type and move the caret meanwhile (`edit`, `select`), as system dictation
 * on the iPhone allows. The recognized transcript goes into the draft at once (`revealTranscript`); a recording that
 * ends without one leaves the draft as the user typed it (`dropTranscript`). The field shows each dictated character
 * as it comes, and a word heard differently fades out for the one in its place; `reveal` tells the input which of its
 * characters are dictated while they move.
 */
export default function useAgentTranscriptReveal({ inputValue, onInput }: {
  inputValue: string;
  onInput: (value: string) => void;
}) {
  const isReducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const [reveal, setReveal] = useState<AgentTranscriptReveal>();
  const [value, setValue] = useState<string>();
  const [selection, setSelection] = useState<DictationSelection>();
  // When the field's text as it shows was taken from the dictation. What the user types or where the caret goes is in
  // that text, without the characters that have come since and that the field shows only on its next frame.
  const [shownAt, setShownAt] = useState<number>();
  const stateRef = useRef<RevealState>();
  const settleTimerRef = useRef<number>();

  const render = useLastCallback((state: RevealState) => {
    const now = performance.now();
    const view = state.text.view(now);
    setValue(view.text);
    setSelection(view.selection);
    setShownAt(now);
    setReveal({ parts: view.parts, isReduced: state.isReduced, isLive: state.isLive, isCommitted: state.isCommitted });
  });

  const clearTimers = useLastCallback(() => {
    const frame = stateRef.current?.frame;
    if (frame !== undefined) cancelAnimationFrame(frame);
    window.clearTimeout(settleTimerRef.current);
  });

  const settle = useLastCallback(() => {
    clearTimers();
    runningReveals.delete(finish);
    stateRef.current = undefined;
    setValue(undefined);
    setSelection(undefined);
    setShownAt(undefined);
    setReveal(undefined);
  });

  // Each frame shows the characters due by then and takes away the words that have faded out. A committed transcript
  // leaves the field once its last character has settled.
  const advance = useLastCallback(() => {
    const state = stateRef.current;
    if (!state) return;
    state.frame = undefined;
    const now = performance.now();
    render(state);
    if (state.text.isMoving(now)) {
      state.frame = requestAnimationFrame(advance);
      return;
    }
    if (!state.isCommitted) return;
    window.clearTimeout(settleTimerRef.current);
    const settleMs = state.isReduced ? TRANSCRIPT_FADE_MS : TRANSCRIPT_CHARACTER_SETTLE_MS;
    settleTimerRef.current = window.setTimeout(settle, Math.max(0, state.text.getSettledAt(settleMs) - now));
  });

  const schedule = useLastCallback((state: RevealState) => {
    if (state.frame === undefined) advance();
  });

  // The rest of the transcript comes at once, as when the user sends while it is being written. It tells whether any
  // of it was still to come to the field, which may not show characters that have come since its last frame.
  const finish = useLastCallback(() => {
    const state = stateRef.current;
    if (!state?.isCommitted) return false;

    const wasWriting = state.text.isMoving(shownAt ?? performance.now());
    settle();
    return wasWriting;
  });

  /** A recording starts: what it hears goes at the caret, or after the text */
  const startDictation = useLastCallback((caret?: DictationSelection) => {
    finish();
    const isReduced = Boolean(isReducedMotion) || getGlobal().settings.animationLevel === ANIMATION_LEVEL_MIN;
    const end = inputValue.length;
    stateRef.current = {
      text: new DictationText(inputValue, caret ?? { start: end, end }, isReduced),
      isLive: false,
      isCommitted: false,
      isReduced,
    };
    runningReveals.add(finish);
  });

  /**
   * Shows the recording's text as it is heard, where the caret was. Recognition may still revise what follows its
   * first `stableLength` characters, which shows dimmed.
   */
  const showLiveTranscript = useLastCallback((heard: string, stableLength = heard.length) => {
    const state = stateRef.current;
    if (!state || state.isCommitted) return;
    if (!heard.trim() && !state.isLive) return;
    state.isLive = true;
    state.text.hear(heard, performance.now(), stableLength);
    schedule(state);
  });

  /** Puts the recognized transcript into the draft at once; the field shows the characters the recording didn't */
  const revealTranscript = useLastCallback((transcript: string) => {
    if (!transcript.trim()) return;
    if (!stateRef.current || stateRef.current.isCommitted) startDictation();
    const state = stateRef.current!;
    state.isCommitted = true;
    state.text.hear(transcript, performance.now());
    onInput(state.text.view(Infinity).text);
    schedule(state);
  });

  /** Ends the dictation with the field's text and the recording's `transcript` in it, for a recording sent as it ends */
  const takeTextWith = useLastCallback((transcript: string) => {
    const state = stateRef.current;
    if (!state || state.isCommitted) {
      finish();
      return [inputValue.trim(), transcript.trim()].filter(Boolean).join(' ');
    }
    state.text.hear(transcript, performance.now());
    const text = state.text.view(Infinity).text;
    settle();
    return text;
  });

  /** The recording ended without a transcript: the field keeps what the user typed, and only that */
  const dropTranscript = useLastCallback(() => {
    const state = stateRef.current;
    if (!state || state.isCommitted) return;
    const typed = state.text.getTypedText();
    settle();
    if (typed !== inputValue) onInput(typed);
  });

  /**
   * The user typed into the field while dictating. What the user typed goes into the draft at once, without what the
   * recording heard, so that it stays if the field goes, as when the layout switches. It tells whether the field took
   * the edit as dictation's.
   */
  const edit = useLastCallback((newValue: string, newSelection: DictationSelection) => {
    const state = stateRef.current;
    if (!state || state.isCommitted) return false;
    state.text.edit(newValue, newSelection, shownAt ?? performance.now());
    schedule(state);
    const typed = state.text.getTypedText();
    if (typed !== inputValue) onInput(typed);
    return true;
  });

  /** The user moved the caret, where the field shows the dictation's text */
  const select = useLastCallback((newSelection: DictationSelection) => {
    const state = stateRef.current;
    if (!state) return;
    state.text.select(newSelection, shownAt ?? performance.now());
    schedule(state);
  });

  // A committed transcript is in the draft already, as is what the user typed while recording, and the recording's
  // text goes with the recording
  useEffect(() => settle, [settle]);

  return {
    value: value ?? inputValue,
    selection,
    reveal,
    startDictation,
    showLiveTranscript,
    revealTranscript,
    takeTextWith,
    dropTranscript,
    edit,
    select,
    finishReveal: finish,
  };
}

/** Writes at once the rest of every transcript still coming into a draft */
export function finishTranscriptReveals() {
  runningReveals.forEach((finish) => finish());
}
