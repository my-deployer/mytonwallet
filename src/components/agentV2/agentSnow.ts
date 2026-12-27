import type { AgentHint, AgentMessage } from '../../global/types';
import type { LangFn } from '../../util/langProvider';

import { AGENT_SNOW_REQUESTS_STORAGE_KEY, getAgentV2LocalState } from '../../util/agent/agentV2LocalState';
import { checkIsRecord } from '../../util/checkIsRecord';
import { areSortedArraysEqual } from '../../util/iteratees';
import { normalizeSearchText } from '../../util/search/searchEngine';
import AGENT_SNOW_PHRASES from '../../i18n/agentSnowPhrases.json';

/** The phrase "let it snow", which brings the snow to a chat, or "stop the snow", which takes it away */
type AgentSnowPhrase = keyof typeof AGENT_SNOW_PHRASES;

/** Whether a chat's snow falls, from the messages it shows */
export interface AgentSnowState {
  isFalling: boolean;
  /** The Agent is still at work on the phrase that took effect last, so the snow it brought begins just now */
  isTakingEffect: boolean;
  /**
   * When the user sent the phrases that began and stopped the chat's snow, in turn from a beginning, so the snow falls
   * while there is an odd number of them
   */
  changeTimes: readonly number[];
  /** The phrase of the user's latest message, while the Agent has not started on it */
  pendingPhrase?: AgentSnowPhrase;
  /** The chat shows messages of the user or the Agent, which tell whether the snow falls */
  hasMessages: boolean;
}

// "Let it snow ❄️", which the client offers while the snow can fall; the server does not know it
const SNOW_HINT_ID = 'client.snowRequest';
const SNOW_HINT_EMOJI = '❄️';
// Chats beyond this many, those whose snow changed longest ago first, are forgotten
const MAX_REMEMBERED_CHATS = 100;
const NO_CHANGE_TIMES: readonly number[] = [];
// Letters typed in place of others: Turkish "ı" as "i", as capitals and keyboards without it write it, and the forms
// of alef, kaf and yeh that Arabic and Persian keyboards differ in
const SAME_LETTERS: Record<string, string> = {
  ı: 'i',
  ٱ: 'ا',
  ك: 'ک',
  ي: 'ی',
  ى: 'ی',
};
const SAME_LETTERS_REGEX = new RegExp(`[${Object.keys(SAME_LETTERS).join('')}]`, 'g');
// Symbols and emoji, such as "™" and "🈵", which the letters of a search would take for letters they stand for
const SYMBOLS_REGEX = /\p{S}/gu;
// Taken apart, a letter and its accent or vowel mark are separate characters, and the mark is no letter
const NOT_LETTERS_REGEX = /\P{L}/gu;

let phrasesByLetters: Map<string, AgentSnowPhrase> | undefined;
// The phrase of each of the user's messages, found once, as the chat's state is taken again with each part of an answer
const phrasesByMessage = new WeakMap<AgentMessage, AgentSnowPhrase | undefined>();

/**
 * The state of the chat that shows `messages`. The user's "let it snow" brings the snow and "stop the snow" takes it
 * away, each once the Agent starts on the message: as its status line shows under `workingQuestionId`, the question it
 * is at work on, or its answer begins. `earlierChangeTimes` are the saved `changeTimes` of the chat, for a chat that may
 * have messages older than those it shows: those before the first of them tell whether the snow falls as they begin.
 */
export function getAgentSnowState(
  messages: readonly AgentMessage[],
  workingQuestionId?: number,
  earlierChangeTimes?: readonly number[],
): AgentSnowState {
  const firstMessageAt = messages.find((message) => message.isOutgoing || getIsAgentWork(message))?.timestamp;
  if (firstMessageAt === undefined) {
    return { isFalling: false, isTakingEffect: false, changeTimes: NO_CHANGE_TIMES, hasMessages: false };
  }

  // The loaded messages alone tell how the snow changed from the first of them on
  const changeTimes = earlierChangeTimes?.filter((time) => time < firstMessageAt) ?? [];
  const state: AgentSnowState = {
    isFalling: changeTimes.length % 2 === 1, isTakingEffect: false, changeTimes, hasMessages: true,
  };
  let pendingPhraseAt: number | undefined;

  function takeEffect(isAgentAtWork: boolean) {
    if (!state.pendingPhrase) return;
    const willFall = state.pendingPhrase === 'start';
    if (willFall !== state.isFalling) changeTimes.push(pendingPhraseAt!);
    state.isFalling = willFall;
    state.isTakingEffect = isAgentAtWork;
    state.pendingPhrase = undefined;
  }

  for (const message of messages) {
    if (message.isOutgoing) {
      // A phrase the Agent never started on, as when it was stopped first, is gone with the next message
      state.pendingPhrase = getMessagePhrase(message);
      pendingPhraseAt = message.timestamp;
      if (message.id === workingQuestionId) takeEffect(true);
    } else if (getIsAgentWork(message)) {
      takeEffect(Boolean(message.isStreaming || message.isTyping));
    }
  }

  return state;
}

/** When the phrases that began and stopped the snow of the chat of `threadId` were sent, as this device saved them */
export function getAgentSnowChangeTimes(threadId: string): readonly number[] {
  return getChangeTimesByThreadId()[threadId] ?? NO_CHANGE_TIMES;
}

/**
 * Saves when the phrases that began and stopped the snow of the chat of `threadId` were sent, so that the snow goes on
 * once they are older than the messages the chat loads; with none the chat has no snow to keep
 */
export function saveAgentSnowChangeTimes(threadId: string, changeTimes: readonly number[]) {
  const changeTimesByThreadId = getChangeTimesByThreadId();
  if (areSortedArraysEqual(changeTimesByThreadId[threadId] ?? NO_CHANGE_TIMES, changeTimes)) return;

  if (!changeTimes.length) {
    delete changeTimesByThreadId[threadId];
  } else {
    changeTimesByThreadId[threadId] = changeTimes;
    const threadIds = Object.keys(changeTimesByThreadId);
    if (threadIds.length > MAX_REMEMBERED_CHATS) {
      delete changeTimesByThreadId[threadIds.reduce((oldest, id) => (
        changeTimesByThreadId[id].at(-1)! < changeTimesByThreadId[oldest].at(-1)! ? id : oldest
      ))];
    }
  }

  try {
    localStorage.setItem(AGENT_SNOW_REQUESTS_STORAGE_KEY, JSON.stringify(changeTimesByThreadId));
  } catch {
    // The next save writes them all again, and without storage a long chat keeps its snow until the next launch
  }
}

/** "Let it snow ❄️" in the app's language, which the hints offer after the Agent's own while the snow can fall */
export function buildAgentSnowHint(lang: LangFn): AgentHint {
  const phrase = `${lang('$agent_snow_start')} ${SNOW_HINT_EMOJI}`;
  return {
    id: SNOW_HINT_ID, langCode: lang.code ?? 'en', title: phrase, subtitle: phrase, prompt: phrase,
  };
}

export function getIsAgentSnowHint(hint: AgentHint) {
  return hint.id === SNOW_HINT_ID;
}

/**
 * The phrase the message's text is, in any of the app's languages: in any case, with or without accents and vowel
 * marks, and with any spacing, punctuation or emoji around its words
 */
function getMessagePhrase(message: AgentMessage) {
  if (phrasesByMessage.has(message)) return phrasesByMessage.get(message);

  phrasesByLetters ??= buildPhrasesByLetters();
  const phrase = phrasesByLetters.get(extractLetters(message.text));
  phrasesByMessage.set(message, phrase);
  return phrase;
}

function buildPhrasesByLetters() {
  const map = new Map<string, AgentSnowPhrase>();
  (Object.keys(AGENT_SNOW_PHRASES) as AgentSnowPhrase[]).forEach((phrase) => {
    AGENT_SNOW_PHRASES[phrase].forEach((text) => {
      const letters = extractLetters(text);
      if (letters) map.set(letters, phrase);
    });
  });
  return map;
}

/**
 * The letters of `text` alone, in lower case and without accents or vowel marks, so that "Que nieve" and
 * "¡Qué  NIEVE!" are the same and so are phrases of the languages that write their words together, with spaces or
 * without. A letter typed in more than one way is taken in one of them.
 */
function extractLetters(text: string) {
  return normalizeSearchText(text.replace(SYMBOLS_REGEX, ''))
    .replace(SAME_LETTERS_REGEX, (letter) => SAME_LETTERS[letter])
    .replace(NOT_LETTERS_REGEX, '');
}

// The Agent's answer, or its status line while it thinks. An answer that shows nothing, as a failure or one stopped
// before it wrote anything, does not count, and neither do an operator's replies and the lines about support.
function getIsAgentWork(message: AgentMessage) {
  if (message.isOutgoing || message.operator || message.isNewsPost || message.supportEvent || message.failureText) {
    return false;
  }

  return Boolean(
    message.isTyping || message.isStreaming || message.text.trim() || message.semanticContent
    || message.tables?.length || message.tableReferences?.length || message.actions?.length,
  );
}

function getChangeTimesByThreadId() {
  const localState = getAgentV2LocalState();
  localState.snowChangeTimes ??= readChangeTimesByThreadId();
  return localState.snowChangeTimes;
}

// None of the times when the storage cannot be read or they are not as saved, which keeps no chat's snow
function readChangeTimesByThreadId(): Record<string, readonly number[]> {
  try {
    const json = localStorage.getItem(AGENT_SNOW_REQUESTS_STORAGE_KEY);
    const stored: unknown = json ? JSON.parse(json) : undefined;
    if (checkIsRecord(stored)) {
      return Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, number[]] => (
        Array.isArray(entry[1]) && entry[1].length > 0 && entry[1].every((time) => typeof time === 'number')
      )));
    }
  } catch {
    // An unreadable record keeps no chat's snow
  }

  return {};
}
