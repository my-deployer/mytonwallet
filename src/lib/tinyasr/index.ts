import type { ModelWeights } from '../../api/dictation/models';
import type { DictationHeard, DictationRequest } from './tinyasr.worker';

import { mergeAbortSignalsWithTimeout, raceWithAbortSignal } from '../../util/abortSignal';
import { bufferFromBase64 } from '../../util/casting';
import { withTimeout } from '../../util/schedulers';

const PCM16_SCALE = 32768;
const SAMPLE_RATE = 16000;
const DECODE_TIMEOUT_MS = 10_000;
const RECOGNITION_TIMEOUT_MS = 60_000;

function createSession(weights: ModelWeights, lang: string, samples?: Float32Array) {
  let worker: Worker | undefined;
  let rejectPending: ((error: Error) => void) | undefined;
  let isCancelled = false;

  function cancel() {
    isCancelled = true;
    worker?.terminate();
    rejectPending?.(new Error('Dictation cancelled'));
  }

  async function request(data: DictationRequest | Float32Array | undefined, transfer: Transferable[]) {
    if (!worker || isCancelled || rejectPending) throw new Error('Invalid dictation state');
    const active = worker;
    const { signal, cleanup } = mergeAbortSignalsWithTimeout(RECOGNITION_TIMEOUT_MS);
    try {
      const result = new Promise<DictationHeard>((resolve, reject) => {
        rejectPending = reject;
        active.onmessage = ({ data: heard }: MessageEvent<DictationHeard | undefined>) => {
          if (typeof heard?.text === 'string' && typeof heard.stableLength === 'number') resolve(heard);
          else reject(new Error('TinyASR recognition failed'));
        };
        active.onerror = active.onmessageerror = () => reject(new Error('TinyASR worker failed'));
        active.postMessage(data, transfer);
      });
      return await raceWithAbortSignal(result, signal);
    } finally {
      rejectPending = undefined;
      cleanup();
    }
  }

  async function init() {
    const { default: DictationWorker } = await import('./tinyasr.worker?worker');
    // WebKit cannot read a file-backed Blob from a blob worker.
    const [model, vad] = await Promise.all([weights.readModel(), weights.readVad()]);
    if (isCancelled) throw new Error('Dictation cancelled');
    worker = new DictationWorker();
    return request({ model, vad, samples, lang }, samples ? [model, vad, samples.buffer] : [model, vad]);
  }

  const ready = init();
  void ready.catch(cancel);
  return { ready, request, cancel };
}

export function createRecognizer(weights: ModelWeights, lang: string) {
  let session: ReturnType<typeof createSession> | undefined;
  let isCancelled = false;

  async function recognize(samples?: Float32Array) {
    if (isCancelled) throw new Error('Cancelled dictation');
    session ??= createSession(weights, lang);
    await session.ready;
    return session.request(samples, samples ? [samples.buffer] : []);
  }

  return {
    push(audio: string) {
      const bytes = Uint8Array.from(bufferFromBase64(audio));
      return recognize(Float32Array.from(new Int16Array(bytes.buffer), (value) => value / PCM16_SCALE));
    },
    finish: () => recognize(),
    // Browsers without a compatible worklet can still recognize the MediaRecorder file locally.
    async transcribeFile(audio: string) {
      // Only decodeAudioData runs here. The output buffer needs the minimum legal length of one frame.
      const context = new OfflineAudioContext({ numberOfChannels: 1, length: 1, sampleRate: SAMPLE_RATE });
      const decoding = context.decodeAudioData(Uint8Array.from(bufferFromBase64(audio)).buffer);
      const decoded = await withTimeout(decoding, DECODE_TIMEOUT_MS, undefined);
      if (!decoded) throw new Error('Cannot decode dictation audio');
      if (isCancelled) throw new Error('Cancelled dictation');
      session?.cancel();
      session = createSession(weights, lang, decoded.getChannelData(0).slice());
      return session.ready;
    },
    cancel() {
      isCancelled = true;
      session?.cancel();
    },
  };
}
