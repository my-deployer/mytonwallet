import { useEffect, useMemo, useRef, useUnmountCleanup } from '../../lib/teact/teact';

import type { AgentMessage } from '../../global/types';
import type { AgentConversationSnowfall } from '../agent/AgentConversationShell';
import type { AgentSnowState } from './agentSnow';

import { getAgentV2LocalState } from '../../util/agent/agentV2LocalState';
import { getAgentSnowChangeTimes, getAgentSnowState, saveAgentSnowChangeTimes } from './agentSnow';

import useLastCallback from '../../hooks/useLastCallback';

interface Options {
  isAvailable: boolean;
  messages: readonly AgentMessage[];
  /** The question whose answer the Agent is at work on while no message of the answer shows yet */
  workingQuestionId?: number;
  threadId?: string;
  hasOlderMessages: boolean;
  /** The messages are a copy of the history, which may be out of date and holds only its latest messages */
  isHistoryCached: boolean;
  /** The history has loaded, so the messages are all of its latest ones rather than only an answer replayed to it */
  isHistoryLoaded: boolean;
  /** The snow stands still and is not drawn, as behind the app's lock */
  isPaused?: boolean;
}

const NO_SNOW: AgentSnowState = { isFalling: false, isTakingEffect: false, changeTimes: [], hasMessages: false };

/**
 * Whether the chat's snow falls, and whether snow that begins falls in at the top, as when the user's phrase brings
 * it, or shows already falling, as in a chat that opens with it. Saves when the snow began and stopped, so that a long
 * chat keeps it once its "let it snow" is among the messages it loads only on scrolling up.
 */
export default function useAgentSnowfall({
  isAvailable, messages, workingQuestionId, threadId, hasOlderMessages, isHistoryCached, isHistoryLoaded, isPaused,
}: Options): AgentConversationSnowfall {
  const mayHaveOlderMessages = hasOlderMessages || isHistoryCached;
  const earlierChangeTimes = isAvailable && mayHaveOlderMessages && threadId
    ? getAgentSnowChangeTimes(threadId)
    : undefined;
  const computedState = useMemo(() => (
    isAvailable ? getAgentSnowState(messages, workingQuestionId, earlierChangeTimes) : NO_SNOW
  ), [earlierChangeTimes, isAvailable, messages, workingQuestionId]);

  const stateRef = useRef<AgentSnowState>(NO_SNOW);
  const shouldFallInRef = useRef(false);
  const previousState = stateRef.current;
  // No messages in sight while older ones remain to load: the chat is swapping its copy of the history for the loaded
  // one, and the snow stays as it was
  const isSwappingHistory = isAvailable && !computedState.hasMessages && hasOlderMessages;
  if (computedState !== previousState && !isSwappingHistory) {
    if (computedState.isFalling && !previousState.isFalling) {
      shouldFallInRef.current = computedState.isTakingEffect || previousState.pendingPhrase === 'start';
    }
    stateRef.current = computedState;
  }
  const state = stateRef.current;

  // A copy of the history may be out of date, and an answer may show before the history loads, so the times are saved
  // only from the history as loaded. A phrase the Agent is still at work on may yet be stopped before it writes
  // anything, which leaves the snow as it was, so its time waits for the answer, unless the user leaves the chat,
  // whose answer then comes in out of sight.
  const {
    hasMessages, isFalling, isTakingEffect, changeTimes,
  } = state;
  const canSave = Boolean(threadId) && !isHistoryCached && isHistoryLoaded && hasMessages;
  // A chat still mounted after a sign-out, which replaces the local state, or after its thread is deleted saves nothing
  const localState = useRef(getAgentV2LocalState()).current;
  const save = useLastCallback(() => {
    const currentLocalState = getAgentV2LocalState();
    if (currentLocalState !== localState || currentLocalState.deletedThreadIds.has(threadId!)) return;

    saveAgentSnowChangeTimes(threadId!, changeTimes);
  });

  useEffect(() => {
    if (!canSave || isTakingEffect) return;

    save();
  }, [canSave, changeTimes, isTakingEffect, save, threadId]);

  const saveOnLeave = useLastCallback(() => {
    if (canSave && isTakingEffect) save();
  });
  useUnmountCleanup(saveOnLeave);

  const shouldFallIn = shouldFallInRef.current;
  return useMemo(() => ({ isFalling, shouldFallIn, isPaused }), [isFalling, isPaused, shouldFallIn]);
}
