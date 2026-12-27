import * as idb from 'idb-keyval';

import type { LangCode } from '../../global/types';

import { INDEXED_DB_NAME, TINY_ASR_MODELS_URL } from '../../config';
import { mergeAbortSignalsWithTimeout } from '../../util/abortSignal';
import { base64FromArrayBuffer } from '../../util/casting';
import { onFocusAwareDelay } from '../../util/focusAwareDelay';
import { withTimeout } from '../../util/schedulers';
import withCacheAsync from '../../util/withCacheAsync';
import catalog from './catalog.json';
import { getDictationProgress, setDictationProgress } from './progress';

const MODEL_BY_LANG = catalog.languages satisfies Record<LangCode, string>;
const HASH_BY_FILE: Record<string, string> = catalog.sha256;
const BYTE_LENGTH_BY_FILE: Record<string, number> = catalog.byteLengths;
const CHUNK_SIZE = 8 * 1024 * 1024;
const VAD_FILE = catalog.vad;
const READ_TIMEOUT_MS = 10_000;
const DOWNLOAD_TIMEOUT_MS = 180_000;
const store = idb.createStore(`${INDEXED_DB_NAME}-tinyasr`, 'weights');
const filesToReload = new Set<string>();

const FIRST_RETRY_MS = 5000;
const MAX_RETRY_MS = 300000;

export interface ModelWeights {
  readModel: () => Promise<ArrayBuffer>;
  readVad: () => Promise<ArrayBuffer>;
}

interface Pack {
  file: string;
  read?: () => Promise<ArrayBuffer>;
  cancelRetry?: NoneToVoidFunction;
  received?: number;
  isWaiting?: boolean;
}

let languagePack: Pack | undefined;
let detector: Pack | undefined;

function updateProgress() {
  if (!languagePack || !detector || (languagePack.received === undefined && detector.received === undefined)) {
    setDictationProgress(undefined);
    return;
  }

  const total = BYTE_LENGTH_BY_FILE[languagePack.file] + BYTE_LENGTH_BY_FILE[VAD_FILE];
  const received = [languagePack, detector].reduce((sum, pack) => (
    sum + (pack.read ? BYTE_LENGTH_BY_FILE[pack.file] : pack.received ?? 0)
  ), 0);
  const percent = Math.min(99, Math.floor(received * 100 / total));
  const isWaiting = Boolean(languagePack.isWaiting || detector.isWaiting);
  const previous = getDictationProgress();
  if (previous?.percent !== percent || previous.total !== total || previous.isWaiting !== isWaiting) {
    setDictationProgress({ received, total, percent, isWaiting });
  }
}

// Retries replace bytes from the failed request. Only count the completed ranges and the current response.
function report(file: string, received: number) {
  const pack = file === VAD_FILE ? detector : languagePack;
  if (pack?.file !== file || pack.read) return;
  pack.received = received;
  pack.isWaiting = false;
  updateProgress();
}

async function readPart(response: Response, file: string, offset: number, end: number) {
  if (!response.body || typeof TransformStream === 'undefined') return response.blob();

  let received = offset;
  const stream = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > end) throw new TypeError('Oversized TinyASR download');
      report(file, received);
      controller.enqueue(chunk);
    },
  }));
  return new Response(stream).blob();
}

async function isValid(file: string, blob: Blob) {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return base64FromArrayBuffer(digest) === HASH_BY_FILE[file];
}

// A language switch can return to a pack while its request is still in flight.
const download = withCacheAsync(async (file: string) => {
  const size = BYTE_LENGTH_BY_FILE[file];
  const parts: Blob[] = [];
  let ranged = false;
  let retries = 0;
  let offset = 0;
  while (offset < size) {
    const end = ranged ? Math.min(offset + CHUNK_SIZE, size) : size;
    const { signal, cleanup } = mergeAbortSignalsWithTimeout(DOWNLOAD_TIMEOUT_MS);
    try {
      report(file, offset);
      const response = await fetch(TINY_ASR_MODELS_URL + file, {
        cache: ranged || filesToReload.has(file) ? 'reload' : 'default',
        credentials: 'omit', referrerPolicy: 'no-referrer', signal,
        headers: ranged ? { Range: `bytes=${offset}-${end - 1}` } : undefined,
      });
      if (response.status !== (ranged ? 206 : 200)) throw new Error('TinyASR download failed');
      const part = await readPart(response, file, offset, end);
      if (part.size !== end - offset) {
        filesToReload.add(file);
        throw new TypeError('Incomplete TinyASR download');
      }
      parts.push(part);
      offset = end;
      report(file, offset);
      retries = 0;
    } catch (error) {
      if (!(error instanceof TypeError) && !signal.aborted) throw error;
      if (ranged && retries >= 2) throw error;
      if (ranged) retries++;
      ranged = true;
    } finally {
      cleanup();
    }
  }
  const blob = parts.length === 1 ? parts[0] : new Blob(parts);
  if (!await isValid(file, blob)) {
    // The browser can cache an immutable response before we verify its hash.
    filesToReload.add(file);
    throw new Error('Invalid TinyASR weights');
  }
  filesToReload.delete(file);
  void idb.set(file, blob, store).catch(() => undefined);
  return blob;
}, 'never');

async function readCache(file: string) {
  const blob = await idb.get<Blob>(file, store);
  return blob && await isValid(file, blob) ? blob : undefined;
}

function loadPack(file: string): Pack {
  const pack: Pack = { file };
  void load();
  return pack;

  function isCurrent() {
    return pack === languagePack || pack === detector;
  }

  async function load() {
    const cached = await withTimeout(readCache(file), READ_TIMEOUT_MS, undefined);
    if (!isCurrent()) return;
    if (cached) install(cached);
    else void restore();
  }

  async function restore(delay = FIRST_RETRY_MS) {
    try {
      const blob = await download(file);
      if (isCurrent()) install(blob);
    } catch (error) {
      if (!isCurrent()) return;
      pack.isWaiting = error instanceof TypeError || !navigator.onLine;
      pack.received = 0;
      updateProgress();
      pack.cancelRetry = onFocusAwareDelay(delay, delay * 2, () => {
        void restore(Math.min(delay * 2, MAX_RETRY_MS));
      });
    }
  }

  function install(blob: Blob) {
    pack.received = undefined;
    pack.isWaiting = false;
    // A file-backed Blob can become unreadable after verification. Only replace this exact copy.
    pack.read = async function read() {
      try {
        const bytes = await withTimeout(blob.arrayBuffer(), READ_TIMEOUT_MS, undefined);
        if (!bytes) throw new Error('Unreadable TinyASR weights');
        return bytes;
      } catch (error) {
        if (isCurrent() && pack.read === read) {
          pack.read = undefined;
          void restore();
        }
        throw error;
      }
    };
    updateProgress();
  }
}

// Starting a recording takes a snapshot. Neither storage nor a download can hold up the microphone.
export function prepareDictation(lang?: string): ModelWeights | undefined {
  if (!lang) {
    languagePack?.cancelRetry?.();
    detector?.cancelRetry?.();
    languagePack = detector = undefined;
    updateProgress();
    return undefined;
  }
  if (!Object.hasOwn(MODEL_BY_LANG, lang)) throw new Error('Unsupported dictation language');
  const file = `${MODEL_BY_LANG[lang as LangCode]}.tzf.gz`;
  if (languagePack?.file !== file) {
    languagePack?.cancelRetry?.();
    languagePack = loadPack(file);
    updateProgress();
  }
  detector ??= loadPack(VAD_FILE);
  const { read: readModel } = languagePack;
  const { read: readVad } = detector;
  return readModel && readVad ? { readModel, readVad } : undefined;
}
