import type { DictationFormat } from './dictationSupport';

import { base64FromArrayBuffer } from '../../../util/casting';
import { withTimeout } from '../../../util/schedulers';
import { callApiWithThrow } from '../../../api';
import { getDictationRecorderFormat } from './dictationSupport';

export interface DictationRecording {
  id: string;
  /** The recording's bytes, base64-encoded */
  audio: string;
  transcript?: string;
  format: DictationFormat;
  /** Whether the input rose above the level of a quiet room at any point */
  hasSpeech: boolean;
}

export interface DictationRecorder {
  stop: () => Promise<DictationRecording>;
  cancel: NoneToVoidFunction;
}

/**
 * The input's loudness, 0 to 1, its peak amplitude in the latest analyser window, 0 to 1, and whether the recording
 * would be sent as it stands, as `DictationRecording.hasSpeech` tells once it stops
 */
type DictationLevelListener = (level: number, peak: number, hasSpeech: boolean) => void;

/** The longest dictation the agent accepts */
export const DICTATION_MAX_DURATION_MS = 60_000;
/** A shorter recording is a tap rather than a phrase, and does not leave the device, as on mobile */
export const DICTATION_MIN_DURATION_MS = 700;

// Speech needs far less than a recorder's default: a minute at this rate is a quarter of the agent's 1 MiB limit
const AUDIO_BITS_PER_SECOND = 32_000;
const LEVEL_SAMPLE_INTERVAL_MS = 80;
const ANALYSER_FFT_SIZE = 1024;
// Above this RMS a frame is speech rather than room noise. A recording that never reaches it is not sent:
// on silence the transcription model writes down an invented word.
const SPEECH_RMS_THRESHOLD = 0.02;
// The RMS that fills the level meter
const FULL_SCALE_RMS = 0.25;

export async function startDictationRecorder(
  onLevel: DictationLevelListener,
  lang: string,
  onPreview?: (text: string, stableLength: number) => void,
  onFailure?: NoneToVoidFunction,
  signal?: AbortSignal,
): Promise<DictationRecorder> {
  const format = getDictationRecorderFormat();
  if (!format) throw new Error('Unsupported recording format');

  const id = crypto.randomUUID();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  const chunks: Blob[] = [];
  let recorder: MediaRecorder | undefined;
  let meter: ReturnType<typeof startLevelMeter> | undefined;
  let node: AudioWorkletNode | undefined;
  let mode: Promise<'stream' | 'file' | 'pending'>;
  let isCancelled = false;
  let isStopping = false;
  let shouldSubmitFile = false;
  let queue = Promise.resolve();
  let acknowledge: NoneToVoidFunction | undefined;
  let rejectStop: ((error: Error) => void) | undefined;

  function release() {
    signal?.removeEventListener('abort', cancel);
    meter?.stop();
    meter = undefined;
    stream.getTracks().forEach((track) => track.stop());
  }

  function cancel() {
    if (isCancelled) return;
    isCancelled = true;
    acknowledge?.();
    rejectStop?.(new Error('Recording cancelled'));
    if (!isStopping && recorder && recorder.state !== 'inactive') recorder.stop();
    chunks.length = 0;
    release();
    void callApiWithThrow('cancelDictation', id).catch(() => undefined);
  }

  function fail() {
    if (isCancelled) return;
    cancel();
    onFailure?.();
  }

  function useRecording() {
    // Keep the independent MediaRecorder running. If possible, decode its file locally at Stop.
    node?.port.close();
    node = undefined;
    acknowledge?.();
  }

  async function attachWorklet() {
    const { context, source } = meter ?? {};
    if (process.env.NO_TINY_ASR === '1' || typeof AudioWorkletNode === 'undefined') return;
    if (!context || !source || isStopping || isCancelled) return;
    const { default: url } = await import('./dictation.worklet.js?url&no-inline');
    if (isCancelled || isStopping) return;
    await context.audioWorklet.addModule(url);
    // If speech preceded the worklet, decode the complete file locally instead of a partial stream.
    if (isCancelled || isStopping || meter?.hasSpeech()) return;
    node = new AudioWorkletNode(context, 'dictation', { numberOfOutputs: 0, channelCount: 1 });
    node.port.onmessage = ({ data }: MessageEvent<ArrayBuffer | undefined>) => {
      if (!data) {
        acknowledge?.();
        return;
      }
      queue = queue.then(async () => {
        if (isCancelled || !node || shouldSubmitFile) return;
        const update = await callApiWithThrow('pushDictationAudio', id, base64FromArrayBuffer(data));
        if (isCancelled) return;
        if (update.needsFile) {
          shouldSubmitFile = true;
          useRecording();
        } else if (!isStopping) {
          onPreview?.(update.text, update.stableLength);
        }
      }).catch(fail);
    };
    node.onprocessorerror = useRecording;
    source.connect(node);
  }

  try {
    if (signal?.aborted) throw new Error('Cancelled dictation');
    signal?.addEventListener('abort', cancel, { once: true });
    recorder = new MediaRecorder(stream, { mimeType: format.mimeType, audioBitsPerSecond: AUDIO_BITS_PER_SECOND });
    recorder.ondataavailable = (event) => {
      if (!isCancelled && event.data.size) chunks.push(event.data);
    };
    recorder.onerror = fail;
    recorder.onstop = () => {
      if (!isStopping) fail();
    };
    stream.getTracks().forEach((track) => track.addEventListener?.('ended', fail, { once: true }));
    meter = startLevelMeter(stream, onLevel);
    recorder.start();
    mode = callApiWithThrow('startDictation', id, lang);
    void mode.then((selected) => {
      if (selected === 'stream') void attachWorklet().catch(useRecording);
      else if (selected !== 'file') fail();
    }, fail);
  } catch (error) {
    cancel();
    throw error;
  }

  async function stop(): Promise<DictationRecording> {
    if (isCancelled || isStopping || !recorder || !meter) throw new Error('Inactive recording');
    isStopping = true;
    const hasSpeech = meter.hasSpeech();
    try {
      const stopped = new Promise<void>((resolve, reject) => {
        rejectStop = reject;
        recorder.onstop = () => resolve();
        recorder.stop();
      });
      const flushed = new Promise<void>((resolve) => {
        if (!node || meter?.context?.state !== 'running') {
          useRecording();
          resolve();
          return;
        }
        const timer = window.setTimeout(useRecording, 2000);
        acknowledge = () => {
          window.clearTimeout(timer);
          resolve();
        };
        node.port.postMessage('stop');
      });
      await Promise.all([stopped, flushed]);
      release();
      await queue;
      if (isCancelled) throw new Error('Cancelled dictation');
      const recording = { id, format: format!.format, hasSpeech };
      const selected = await withTimeout(mode, 10_000, undefined);
      if (isCancelled || !selected) throw new Error('Cannot start dictation');
      let audio = '';
      // TinyASR can recognize quiet speech below the threshold for cloud uploads
      if (selected === 'stream' && !shouldSubmitFile) {
        if (!node) {
          audio = await blobToBase64(new Blob(chunks, { type: recorder.mimeType }));
          if (!audio) throw new Error('Empty recording');
        }
        if (isCancelled) throw new Error('Cancelled dictation');
        const result = await callApiWithThrow('finishDictation', id, audio || undefined);
        if (!result.needsFile) return { ...recording, audio: '', transcript: result.text };
      }
      if (!hasSpeech) {
        cancel();
        return { ...recording, audio: '' };
      }
      if (!audio) audio = await blobToBase64(new Blob(chunks, { type: recorder.mimeType }));
      if (!audio) throw new Error('Empty recording');
      if (isCancelled) throw new Error('Cancelled dictation');
      return { ...recording, audio };
    } catch (error) {
      cancel();
      throw error;
    } finally {
      chunks.length = 0;
    }
  }

  return { stop, cancel };
}

function startLevelMeter(stream: MediaStream, onLevel: DictationLevelListener) {
  let audioContext: AudioContext | undefined;
  let hasRun = false;
  try {
    let source: MediaStreamAudioSourceNode | undefined;
    if (process.env.NO_TINY_ASR !== '1' && typeof AudioWorkletNode !== 'undefined') {
      try {
        audioContext = new AudioContext({ sampleRate: 16000 });
        source = audioContext.createMediaStreamSource(stream);
      } catch {
        // Older Firefox rejects a microphone at a different rate. Let the worklet resample instead.
        void audioContext?.close().catch(() => undefined);
        audioContext = undefined;
      }
    }
    audioContext ??= new AudioContext();
    hasRun = audioContext.state === 'running';
    audioContext.addEventListener('statechange', handleStateChange);
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = ANALYSER_FFT_SIZE;
    source ??= audioContext.createMediaStreamSource(stream);
    source.connect(analyser);
    // A context created after an await may start suspended
    void audioContext.resume().catch(() => undefined);

    const samples = new Float32Array(analyser.fftSize);
    let hasSpeech = false;
    function sample() {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      let peak = 0;
      for (const sample of samples) {
        sum += sample * sample;
        peak = Math.max(peak, Math.abs(sample));
      }
      const rms = Math.sqrt(sum / samples.length);
      if (rms >= SPEECH_RMS_THRESHOLD) hasSpeech = true;
      return { rms, peak };
    }

    const timer = window.setInterval(() => {
      const { rms, peak } = sample();
      onLevel(Math.min(1, rms / FULL_SCALE_RMS), Math.min(1, peak), hasSpeech || !hasRun);
    }, LEVEL_SAMPLE_INTERVAL_MS);

    return {
      context: audioContext,
      source,
      stop: () => {
        window.clearInterval(timer);
        handleStateChange();
        audioContext!.removeEventListener('statechange', handleStateChange);
        void audioContext!.close().catch(() => undefined);
      },
      hasSpeech: () => {
        if (!hasSpeech) sample();
        return hasSpeech || !hasRun;
      },
    };
  } catch {
    audioContext?.removeEventListener('statechange', handleStateChange);
    void audioContext?.close().catch(() => undefined);
    // Without a meter nothing tells silence from speech, so the recording is sent as it is
    onLevel(0, 0, true);
    return { stop: () => undefined, hasSpeech: () => true };
  }

  function handleStateChange() {
    if (audioContext!.state === 'running') hasRun = true;
  }
}

function blobToBase64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      resolve(dataUrl.slice(dataUrl.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Recording could not be read'));
    reader.readAsDataURL(blob);
  });
}
