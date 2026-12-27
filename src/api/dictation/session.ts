import type { AgentV2Runtime } from '../agentV2/runtime';
import type { AgentV2Transcription } from '../agentV2/types';

import { IS_AIR_APP } from '../../config';
import { raceWithAbortSignal } from '../../util/abortSignal';
import { withTimeout } from '../../util/schedulers';
import { callWindow } from '../../util/windowProvider/connector';
import { getBackendConfigCache, getIsTinyAsrEnabled } from '../common/cache';
import { getAirDictationMode } from '../common/other';

interface Session {
  id: string;
  lang: string;
  runtime: AgentV2Runtime;
  controller: AbortController;
  timeout: ReturnType<typeof setTimeout>;
  phase: 'starting' | 'stream' | 'file' | 'finishing' | 'uploading';
}

// A recorder stops at 60s. Release an abandoned session even if the native view never sends cancel.
const SESSION_TIMEOUT_MS = 180_000;
let current: Session | undefined;

function active(id: string) {
  if (!current || current.id !== id) throw new Error('Inactive dictation');
  return current;
}

function check(session: Session) {
  if (current !== session) throw new Error('Cancelled dictation');
}

function closeLocal(id: string) {
  void callWindow('cancelLocalDictation', id).catch(() => undefined);
}

export function cancelDictation(id: string) {
  if (!current || current.id !== id) return true;
  const session = current;
  current = undefined;
  clearTimeout(session.timeout);
  session.controller.abort();
  if (!IS_AIR_APP && session.phase !== 'file' && session.phase !== 'uploading') closeLocal(id);
  return true;
}

export async function canTranscribeDirectly() {
  if (!IS_AIR_APP) return true;
  // A later config update must never authorize a second path out of a native recording.
  return !current && await getAirDictationMode() === false && !current;
}

export function cancelActiveDictation() {
  if (!current) return;
  if (IS_AIR_APP) closeLocal(current.id);
  cancelDictation(current.id);
}

export async function startSession(id: string, lang: string, runtime: AgentV2Runtime) {
  if (!id || !lang) throw new Error('Invalid dictation');
  cancelActiveDictation();
  const session: Session = {
    id, lang, runtime, phase: 'starting', controller: new AbortController(),
    timeout: setTimeout(cancelActiveDictation, SESSION_TIMEOUT_MS),
  };
  current = session;
  try {
    await runtime.requireConsent();
    check(session);
    if (IS_AIR_APP) {
      let enabled = await getAirDictationMode();
      check(session);
      if (enabled === undefined) {
        await withTimeout(raceWithAbortSignal(getBackendConfigCache(), session.controller.signal), 5000, undefined);
        check(session);
        enabled = getIsTinyAsrEnabled();
        if (enabled === undefined) {
          cancelDictation(id);
          return 'pending' as const;
        }
      }
      // Native owns capture and inference. Only a session that started in file mode may upload.
      session.phase = enabled ? 'stream' : 'file';
    } else {
      const streaming = getIsTinyAsrEnabled() && await callWindow('startLocalDictation', id, lang);
      check(session);
      session.phase = streaming ? 'stream' : 'file';
    }
    return session.phase;
  } catch (error) {
    if (current === session) cancelDictation(id);
    throw error;
  }
}

export async function pushDictationAudio(id: string, pcm: string) {
  const session = active(id);
  if (IS_AIR_APP || session.phase !== 'stream' || !pcm) throw new Error('Invalid dictation block');
  const result = await callWindow('pushLocalDictation', id, pcm);
  check(session);
  if (result.needsFile) {
    session.phase = 'file';
    closeLocal(id);
  }
  return result;
}

export async function finishDictation(id: string, audio?: string) {
  const session = active(id);
  if (session.phase === 'file') return { needsFile: true, text: '' };
  if (session.phase !== 'stream') throw new Error('Dictation already finished');
  session.phase = 'finishing';
  if (IS_AIR_APP) {
    cancelDictation(id);
    return { text: '', needsFile: false };
  }
  const result = await callWindow('finishLocalDictation', id, audio);
  check(session);
  if (result.needsFile) session.phase = 'file';
  else cancelDictation(id);
  return result;
}

export async function submitFile(id: string, file: AgentV2Transcription) {
  const session = active(id);
  if (session.phase !== 'file' || !file.audio) throw new Error('Unexpected dictation file');
  session.phase = 'uploading';
  try {
    const result = await session.runtime.transcribe({ ...file, lang: session.lang }, session.controller.signal);
    check(session);
    return result;
  } finally {
    if (current === session) cancelDictation(id);
  }
}
