import type { createRecognizer } from '../../../lib/tinyasr';
import type { DictationHeard } from '../../../lib/tinyasr/tinyasr.worker';

import { IS_TINY_ASR_SUPPORTED } from '../../../config';
import { logDebugError } from '../../logs';

// Classic needs the window for Web Audio. Air implements preparation and cancellation natively.
let current: { id: string; recognizer?: ReturnType<typeof createRecognizer> } | undefined;
let preparation = 0;

export async function prepareLocalDictation(lang?: string) {
  if (process.env.NO_TINY_ASR === '1' || !IS_TINY_ASR_SUPPORTED) return;
  const version = ++preparation;
  const { prepareDictation } = await import('../../../api/dictation/models');
  if (version === preparation) prepareDictation(lang);
}

export function cancelLocalDictation(id: string) {
  if (current?.id !== id) return;
  current.recognizer?.cancel();
  current = undefined;
}

export async function startLocalDictation(id: string, lang: string) {
  if (process.env.NO_TINY_ASR === '1' || !IS_TINY_ASR_SUPPORTED) return false;
  if (current) cancelLocalDictation(current.id);
  const attempt = { id };
  current = attempt;
  try {
    const { prepareDictation } = await import('../../../api/dictation/models');
    if (current !== attempt) return false;
    const weights = prepareDictation(lang);
    if (!weights) return false;
    const { createRecognizer } = await import('../../../lib/tinyasr');
    if (current !== attempt) return false;
    current = { id, recognizer: createRecognizer(weights, lang) };
    return true;
  } catch (error) {
    logDebugError('[TinyASR] Failed to start local dictation', error);
    return false;
  } finally {
    if (current === attempt) current = undefined;
  }
}

export async function pushLocalDictation(id: string, pcm: string) {
  if (current?.id !== id || !current.recognizer) throw new Error('Inactive local dictation');
  return recognize(current.recognizer.push(pcm));
}

export async function finishLocalDictation(id: string, audio?: string) {
  if (current?.id !== id || !current.recognizer) throw new Error('Inactive local dictation');
  const { recognizer } = current;
  try {
    return await recognize(audio ? recognizer.transcribeFile(audio) : recognizer.finish());
  } finally {
    cancelLocalDictation(id);
  }
}

// Only a recognizer failure can request the backup. A broken RPC or cancelled session cannot authorize an upload.
async function recognize(result: Promise<DictationHeard>) {
  try {
    return { ...await result, needsFile: false };
  } catch (error) {
    logDebugError('[TinyASR] Recognition failed', error);
    return { text: '', stableLength: 0, needsFile: true };
  }
}
