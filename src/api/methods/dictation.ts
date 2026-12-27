import type { AgentV2Transcription } from '../agentV2/types';

import { runSafeAgentV2Operation } from '../agentV2/mutation';
import { getAgentV2Runtime } from '../agentV2/service';
import { startSession, submitFile } from '../dictation/session';

export { cancelDictation, finishDictation, pushDictationAudio } from '../dictation/session';

export function startDictation(id: string, lang: string) {
  return startSession(id, lang, getAgentV2Runtime());
}

export function submitDictationFile(id: string, file: AgentV2Transcription) {
  return runSafeAgentV2Operation(() => submitFile(id, file));
}
