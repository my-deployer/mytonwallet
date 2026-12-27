import { gunzipSync } from 'fflate';

import { instantiateWasm } from '../../util/instantiateWasm';
import wasmUrl from './tinyasr.wasm?url';

/*! TinyASR, GPL-3.0-or-later.
 * https://github.com/dkaraush/tinyasr/tree/25cfa0b2a486b4f72b5fd59fdd8c86367a8870b6
 */
// The worker owns one recording. Terminating it also frees the WASM heap, including the decoded audio and model.
interface TinyAsr {
  memory: WebAssembly.Memory;
  tinyasr_alloc: (size: number) => number;
  tinyasr_dealloc: (pointer: number, size: number) => void;
  tinyasr_load: (model: number, size: number, vad: number, vadSize: number, error: number, capacity: number) => number;
  tinyasr_clock: () => number;
  tinyasr_session_new: (
    model: number, lang: number, initial: number, clock: number, beam: number, lowCpu: number,
  ) => number;
  tinyasr_session_push: (session: number, samples: number, count: number) => number;
  tinyasr_session_finish: (session: number) => number;
  tinyasr_file_new: (model: number, samples: number, count: number, lang: number, beam: number) => number;
  tinyasr_file_next: (file: number) => number;
}

/** What recognition heard, of which the first `stableLength` characters are committed: it may still revise the rest */
export interface DictationHeard {
  text: string;
  stableLength: number;
}

export interface DictationRequest {
  model: ArrayBuffer;
  vad: ArrayBuffer;
  samples?: Float32Array;
  lang: string;
}

interface Word {
  text: string;
  join?: boolean;
}

type SpeechEvent = { type: 'partial'; open: Word[]; tail: Word[] }
  | { type: 'commit' | 'replace'; words: Word[] }
  | { type: 'language' | 'eou' };

const BEAM_WIDTH = 4;
const scope = self as DedicatedWorkerGlobalScope;

scope.onmessage = ({ data }: MessageEvent<DictationRequest>) => {
  void recognize(data).then(
    (text) => scope.postMessage({ text, stableLength: text.length } satisfies DictationHeard),
    () => scope.postMessage(undefined),
  );
};

async function recognize({ model, vad, samples, lang }: DictationRequest) {
  const imports = { env: { now: () => performance.now() / 1000 } };
  const { instance } = wasmUrl.startsWith('data:')
    ? await WebAssembly.instantiate(
      Uint8Array.from(atob(wasmUrl.split(',')[1]), (char) => char.charCodeAt(0)), imports,
    )
    : await instantiateWasm(wasmUrl, imports);
  const api = instance.exports as unknown as TinyAsr;

  function copy(bytes: Uint8Array) {
    const pointer = api.tinyasr_alloc(bytes.byteLength);
    if (!pointer) throw new Error('TinyASR allocation failed');
    new Uint8Array(api.memory.buffer, pointer, bytes.byteLength).set(bytes);
    return pointer;
  }

  function unpack(buffer: ArrayBuffer) {
    const bytes = gunzipSync(new Uint8Array(buffer));
    return { pointer: copy(bytes), size: bytes.length };
  }

  const weights = unpack(model);
  const detector = unpack(vad);
  const handle = api.tinyasr_load(weights.pointer, weights.size, detector.pointer, detector.size, 0, 0);
  if (!handle) throw new Error('TinyASR model load failed');
  api.tinyasr_dealloc(weights.pointer, weights.size);
  api.tinyasr_dealloc(detector.pointer, detector.size);

  const language = copy(new TextEncoder().encode(`${lang}\0`));
  const decoder = new TextDecoder();
  function read(pointer: number) {
    if (!pointer) throw new Error('Invalid TinyASR response');
    const bytes = new Uint8Array(api.memory.buffer, pointer);
    const end = bytes.indexOf(0);
    if (end < 0) throw new Error('Invalid TinyASR output');
    return JSON.parse(decoder.decode(bytes.subarray(0, end)));
  }

  let text = '';
  if (samples) {
    const pcm = copy(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength));
    const file = api.tinyasr_file_new(handle, pcm, samples.length, language, BEAM_WIDTH);
    if (!file) throw new Error('TinyASR recording failed');
    for (let pointer = api.tinyasr_file_next(file); pointer; pointer = api.tinyasr_file_next(file)) {
      text = appendWords(text, read(pointer));
    }
    return text.trim();
  }

  const session = api.tinyasr_session_new(handle, language, 0, api.tinyasr_clock(), BEAM_WIDTH, 0);
  if (!session) throw new Error('TinyASR session failed');
  let preview = '';
  scope.onmessage = ({ data }: MessageEvent<Float32Array | undefined>) => {
    try {
      let pointer: number;
      if (data) {
        const pcm = copy(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        pointer = api.tinyasr_session_push(session, pcm, data.length);
        api.tinyasr_dealloc(pcm, data.byteLength);
      } else {
        pointer = api.tinyasr_session_finish(session);
      }
      // A partial revises the entire open phrase, including guesses from earlier chunks.
      for (const event of read(pointer) as SpeechEvent[]) {
        if (event.type === 'commit' || event.type === 'replace') {
          text = appendWords(event.type === 'replace' ? '' : text, event.words);
          preview = text;
        } else if (event.type === 'partial') {
          preview = appendWords(appendWords(text, event.open), event.tail);
        }
      }
      const heard = (data ? preview : text).trim();
      const committed = text.trim();
      scope.postMessage({
        text: heard,
        stableLength: heard.startsWith(committed) ? committed.length : 0,
      } satisfies DictationHeard);
    } catch {
      scope.postMessage(undefined);
    }
  };
  return '';
}

function appendWords(text: string, words: Word[]) {
  for (const word of words) {
    if (text && !word.join) text += ' ';
    text += word.text;
  }
  return text;
}
