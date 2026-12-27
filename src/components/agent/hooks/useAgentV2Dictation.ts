import { useEffect, useRef, useState } from '../../../lib/teact/teact';
import { getActions } from '../../../global';

import type { AgentV2ErrorCode } from '../../../api/agentV2/protocol/types';
import type { DictationRecorder, DictationRecording } from '../helpers/dictationRecorder';

import { getTranslation } from '../../../util/langProvider';
import { IS_ELECTRON } from '../../../util/windowEnvironment';
import { callApi } from '../../../api';
import {
  DICTATION_MAX_DURATION_MS,
  DICTATION_MIN_DURATION_MS,
  startDictationRecorder,
} from '../helpers/dictationRecorder';
import { getMicrophoneDeniedLangKey } from '../helpers/dictationSupport';

import useLastCallback from '../../../hooks/useLastCallback';

export type AgentDictationPhase = 'idle' | 'recording' | 'recognizing';

/** Why a dictation ended without text; the microphone turns red and a screen reader hears it, as on mobile */
export type AgentDictationFailure =
  | { kind: 'noSpeech' }
  | { kind: 'tooShort' }
  | { kind: 'microphoneDenied' }
  | { kind: 'error'; code: AgentV2ErrorCode };

/** Shown under the composer only when the browser refuses the microphone, which nothing else would explain */
export type AgentDictationNotice = { kind: 'microphoneDenied' };

export interface AgentDictation {
  phase: AgentDictationPhase;
  preview?: string;
  /** How much of `preview`, from its start, recognition has committed: it may still revise the rest */
  previewStableLength?: number;
  /** The latest input level, 0…1 */
  level: number;
  /** The input's peak amplitude in the latest reading, 0…1, which the hands-free thread of light spins with */
  peakLevel: number;
  /** The recording being recognized goes as the question once it is text, rather than into the draft */
  isSending: boolean;
  /** The recording has heard speech, so there is something to recognize and send */
  hasSpeech: boolean;
  notice?: AgentDictationNotice;
  /** The latest dictation that ended without a transcript */
  failure?: AgentDictationFailure;
  /** Grows with every transcript put into the composer */
  transcriptCount: number;
  /** Grows with every dictation that ends without a transcript */
  failureCount: number;
  /** How long the microphone has been recording, 0 before it opens and after the recording ends */
  getElapsedMs: () => number;
  /** Starts a recording, and tells whether it did: it doesn't while another one is under way or the chat is inactive */
  start: () => boolean;
  /** Stops the recording: its text goes into the draft, or as the question at once with `isSending` */
  finish: (isSending?: boolean) => void;
  cancel: NoneToVoidFunction;
  cancelRecognition: NoneToVoidFunction;
  dismissNotice: NoneToVoidFunction;
}

/**
 * Records one phrase and turns it into text through the agent. The text goes to `onTranscript` for the user to
 * read before sending, or, for a recording finished to be sent, to `onSendTranscript` to go as the question. A question
 * that `onSendTranscript` can't send, which it tells by returning `false`, goes to `onTranscript` instead.
 */
export default function useAgentV2Dictation({
  isActive, langCode, onTranscript, onSendTranscript,
}: {
  isActive: boolean;
  langCode?: string;
  onTranscript: (text: string) => void;
  onSendTranscript?: (text: string) => boolean;
}): AgentDictation {
  const [preview, setPreview] = useState({ text: '', stableLength: 0 });
  const [phase, setPhase] = useState<AgentDictationPhase>('idle');
  const [isSending, setIsSending] = useState(false);
  const [level, setLevel] = useState(0);
  const [peakLevel, setPeakLevel] = useState(0);
  const [hasSpeech, setHasSpeech] = useState(false);
  const [notice, setNotice] = useState<AgentDictationNotice>();
  const [failure, setFailure] = useState<AgentDictationFailure>();
  const [transcriptCount, setTranscriptCount] = useState(0);
  const [failureCount, setFailureCount] = useState(0);
  const recorderRef = useRef<DictationRecorder>();
  const recordingStartedAtRef = useRef(0);
  // The browser is asking for the microphone or opening it
  const isStartingRef = useRef(false);
  const openingRef = useRef<AbortController>();
  const isStoppingRef = useRef(false);
  const limitTimerRef = useRef<number>();
  // A cancelled start or recognition can still resolve; only the latest one may change the state
  const attemptRef = useRef(0);

  const getRecordedMs = useLastCallback(() => Date.now() - recordingStartedAtRef.current);
  const getElapsedMs = useLastCallback(() => (phase === 'recording' && !isStartingRef.current ? getRecordedMs() : 0));

  const fail = useLastCallback((reason: AgentDictationFailure) => {
    setFailure(reason);
    setFailureCount((count) => count + 1);
    if (reason.kind === 'microphoneDenied') {
      setNotice(reason);
      getActions().showToast({ message: getTranslation(getMicrophoneDeniedLangKey()) });
    }
  });

  useEffect(() => () => {
    attemptRef.current += 1;
    openingRef.current?.abort();
    openingRef.current = undefined;
    window.clearTimeout(limitTimerRef.current);
    recorderRef.current?.cancel();
  }, []);

  const deliver = useLastCallback((text: string, shouldSend: boolean) => {
    if (shouldSend && onSendTranscript?.(text)) return;
    onTranscript(text);
    setTranscriptCount((count) => count + 1);
  });

  const transcribe = useLastCallback(async (recording: DictationRecording, isSendingTranscript: boolean) => {
    const attempt = attemptRef.current;
    setIsSending(isSendingTranscript);
    setPhase('recognizing');
    const result = await callApi('submitDictationFile', recording.id, {
      audio: recording.audio,
      format: recording.format,
    });
    if (attempt !== attemptRef.current) return;

    setPhase('idle');
    if (!result) {
      fail({ kind: 'error', code: 'network_error' });
      return;
    }
    if (!result.ok) {
      fail({ kind: 'error', code: result.error.code });
      return;
    }

    if (result.value.outcome === 'no_speech') {
      fail({ kind: 'noSpeech' });
      return;
    }
    deliver(result.value.text, isSendingTranscript);
  });

  const stopRecording = useLastCallback(async (isSendingTranscript = false) => {
    const recorder = recorderRef.current;
    if (!recorder || isStoppingRef.current) return;
    isStoppingRef.current = true;
    const attempt = attemptRef.current;
    const recordedMs = getRecordedMs();
    window.clearTimeout(limitTimerRef.current);

    if (recordedMs < DICTATION_MIN_DURATION_MS) {
      recorder.cancel();
      recorderRef.current = undefined;
      setPhase('idle');
      fail({ kind: 'tooShort' });
      return;
    }

    setPhase('recognizing');
    setIsSending(isSendingTranscript);
    let recording: DictationRecording;
    try {
      recording = await recorder.stop();
    } catch {
      if (attempt !== attemptRef.current) return;
      recorderRef.current = undefined;
      setPhase('idle');
      fail({ kind: 'error', code: 'audio_unreadable' });
      return;
    }
    if (attempt !== attemptRef.current) return;
    if (recording.transcript !== undefined) {
      recorderRef.current = undefined;
      setPhase('idle');
      if (recording.transcript.trim()) deliver(recording.transcript, isSendingTranscript);
      else fail({ kind: 'noSpeech' });
      return;
    }
    if (!recording.hasSpeech || !recording.audio) {
      recorderRef.current = undefined;
      setPhase('idle');
      fail({ kind: 'noSpeech' });
      return;
    }

    await transcribe(recording, isSendingTranscript);
    if (attempt === attemptRef.current) recorderRef.current = undefined;
  });

  const start = useLastCallback(() => {
    // A second start in the same frame sees the phase idle still, so the one that is opening the microphone counts too
    if (!isActive || phase !== 'idle' || isStartingRef.current) return false;
    void openRecorder();
    return true;
  });

  const openRecorder = useLastCallback(async () => {
    const attempt = ++attemptRef.current;
    setNotice(undefined);
    setPreview({ text: '', stableLength: 0 });
    setLevel(0);
    setPeakLevel(0);
    setHasSpeech(false);
    setIsSending(false);
    setPhase('recording');
    isStartingRef.current = true;
    isStoppingRef.current = false;
    const opening = new AbortController();
    openingRef.current = opening;

    let recorder: DictationRecorder;
    try {
      if (IS_ELECTRON) {
        const hasMicrophoneAccess = await window.electron?.requestMicrophoneAccess?.();
        if (attempt !== attemptRef.current) return;
        if (!hasMicrophoneAccess) throw new DOMException('Microphone access denied', 'NotAllowedError');
      }
      recorder = await startDictationRecorder((inputLevel, peak, hasHeardSpeech) => {
        // A microphone that opens after its recording was cancelled says nothing about the one started since
        if (attempt !== attemptRef.current) return;
        setLevel(inputLevel);
        setPeakLevel(peak);
        if (hasHeardSpeech) setHasSpeech(true);
      }, langCode || 'en', (text, stableLength) => {
        if (attempt === attemptRef.current) setPreview({ text, stableLength });
      }, () => {
        if (attempt !== attemptRef.current) return;
        cancel();
        fail({ kind: 'error', code: 'audio_unreadable' });
      }, opening.signal);
    } catch (err) {
      if (attempt !== attemptRef.current) return;
      isStartingRef.current = false;
      setPhase('idle');
      const isMicrophoneDenied = err instanceof Error
        && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
      fail(isMicrophoneDenied
        ? { kind: 'microphoneDenied' }
        : { kind: 'error', code: 'internal_error' });
      return;
    }
    // Cancelled while the browser was asking for the microphone
    if (attempt !== attemptRef.current) {
      recorder.cancel();
      return;
    }

    isStartingRef.current = false;
    openingRef.current = undefined;
    recorderRef.current = recorder;
    // The clock starts once the microphone is open, not while the browser asks for it
    recordingStartedAtRef.current = Date.now();
    // At the limit the recording finishes by itself
    limitTimerRef.current = window.setTimeout(() => void stopRecording(), DICTATION_MAX_DURATION_MS);
  });

  const cancel = useLastCallback(() => {
    attemptRef.current += 1;
    openingRef.current?.abort();
    openingRef.current = undefined;
    isStartingRef.current = false;
    window.clearTimeout(limitTimerRef.current);
    recorderRef.current?.cancel();
    recorderRef.current = undefined;
    setPhase('idle');
    setLevel(0);
    setPeakLevel(0);
    setHasSpeech(false);
  });

  // A recording let go of while the browser is still opening the microphone never starts
  const finish = useLastCallback((isSendingTranscript = false) => {
    if (isStartingRef.current) {
      cancel();
      return;
    }
    void stopRecording(isSendingTranscript);
  });

  const cancelRecognition = useLastCallback(() => {
    attemptRef.current += 1;
    openingRef.current?.abort();
    openingRef.current = undefined;
    recorderRef.current?.cancel();
    recorderRef.current = undefined;
    setPhase('idle');
  });

  useEffect(() => {
    if (isActive) return;
    if (phase === 'recording') cancel();
    else if (phase === 'recognizing') cancelRecognition();
  }, [cancel, cancelRecognition, isActive, phase]);

  // A hidden page, as behind another tab or app, does not keep the microphone open where the user cannot see it
  useEffect(() => {
    if (phase !== 'recording') return undefined;

    function handleVisibilityChange() {
      if (document.hidden) cancel();
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);
    // The page may have been hidden before the listener came, while the recording was starting
    handleVisibilityChange();
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [cancel, phase]);

  const dismissNotice = useLastCallback(() => {
    setNotice(undefined);
  });

  return {
    phase,
    preview: preview.text,
    previewStableLength: preview.stableLength,
    level,
    peakLevel,
    isSending,
    hasSpeech,
    notice,
    failure,
    transcriptCount,
    failureCount,
    getElapsedMs,
    start,
    finish,
    cancel,
    cancelRecognition,
    dismissNotice,
  };
}
