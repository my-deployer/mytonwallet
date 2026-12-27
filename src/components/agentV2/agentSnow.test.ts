import type { AgentHint, AgentMessage } from '../../global/types';
import type { LangFn } from '../../util/langProvider';

import { resetAgentV2LocalState } from '../../util/agent/agentV2LocalState';
import {
  buildAgentSnowHint,
  getAgentSnowChangeTimes,
  getAgentSnowState,
  getIsAgentSnowHint,
  saveAgentSnowChangeTimes,
} from './agentSnow';

type AgentSnowModule = typeof import('./agentSnow');

const STORAGE_KEY = 'mytonwallet-agent-snow-requests';

describe('agentSnow', () => {
  afterEach(() => {
    resetAgentV2LocalState();
    localStorage.clear();
  });

  it('takes "let it snow" and "stop the snow" in any language, case, accents, spacing and punctuation', () => {
    const starts = [
      'let it snow', 'Let It Snow!', '  LET IT SNOW ❄️\n', 'Let it... snow', 'Пусть идёт снег', 'пусть идет снег!',
      '¡Qué nieve!', 'Lass es schneien', '下雪吧', 'ให้ หิมะ ตก', 'لتتساقط الثلوج', 'KAR YAĞSIN', 'kar yagsin',
      'لِتَتَساقَطِ الثُّلوج', 'بگذار برف ببارد', 'Niech pada snieg', 'Che nevichi', 'Нехай іде сніг',
      'Ｌｅｔ ｉｔ ｓｎｏｗ', 'Let it snow™', '下雪吧🈵', 'Let it snow Ⓜ️',
    ];
    starts.forEach((text) => expect([text, findPhrase(text)]).toEqual([text, 'start']));

    const stops = [
      'Stop the snow', 'stop the snow ⛔️', 'Останови снег.', 'Stopp den Schnee', '停止下雪', 'Zatrzymaj snieg',
      'KARI DURDUR', 'kari durdur', 'اوقف الثلج', 'برف را متوقف كن', 'Para la nieve', 'Ferma la neve', 'Зупини сніг',
      'หยุดหิมะ',
    ];
    stops.forEach((text) => expect([text, findPhrase(text)]).toEqual([text, 'stop']));

    const others = ['', 'snow', 'let it snowball', 'Who wrote Let It Snow?', 'Stop', 'снег'];
    others.forEach((text) => expect([text, findPhrase(text)]).toEqual([text, undefined]));
  });

  it('brings the snow as the Agent starts on "let it snow" and takes it away as it starts on "stop the snow"', () => {
    const question = buildUserMessage(1, 'Let it snow!', 1);
    expect(getAgentSnowState([question]))
      .toEqual(expect.objectContaining({ isFalling: false, pendingPhrase: 'start', changeTimes: [] }));

    // The status line shows as the Agent starts on the question, before any message of its answer
    expect(getAgentSnowState([question], question.id))
      .toEqual(expect.objectContaining({ isFalling: true, isTakingEffect: true, changeTimes: [1_000] }));
    expect(getAgentSnowState([question, buildStatusLine(2, 2)]))
      .toEqual(expect.objectContaining({ isFalling: true, isTakingEffect: true, changeTimes: [1_000] }));

    const answered = getAgentSnowState([question, buildAnswer(2, 2)]);
    expect(answered).toEqual(expect.objectContaining({ isFalling: true, isTakingEffect: false, changeTimes: [1_000] }));

    const stop = buildUserMessage(3, 'Stop the snow', 3);
    expect(getAgentSnowState([question, buildAnswer(2, 2), stop]).isFalling).toBe(true);
    const stopped = getAgentSnowState([question, buildAnswer(2, 2), stop, buildStatusLine(4, 4)]);
    expect(stopped)
      .toEqual(expect.objectContaining({ isFalling: false, isTakingEffect: true, changeTimes: [1_000, 3_000] }));

    const restarted = getAgentSnowState([
      question, buildAnswer(2, 2), stop, buildAnswer(4, 4),
      buildUserMessage(5, 'let it snow', 5), buildStatusLine(6, 6),
    ]);
    expect(restarted).toEqual(expect.objectContaining({
      isFalling: true, isTakingEffect: true, changeTimes: [1_000, 3_000, 5_000],
    }));
  });

  it('takes no time from a phrase that leaves the snow as it was', () => {
    const repeated = getAgentSnowState([
      buildUserMessage(1, 'Let it snow', 1), buildAnswer(2, 2),
      buildUserMessage(3, 'Let it snow', 3), buildAnswer(4, 4),
    ]);
    expect(repeated).toEqual(expect.objectContaining({ isFalling: true, changeTimes: [1_000] }));

    const stoppedWithoutSnow = getAgentSnowState([buildUserMessage(1, 'Stop the snow', 1), buildAnswer(2, 2)]);
    expect(stoppedWithoutSnow).toEqual(expect.objectContaining({ isFalling: false, changeTimes: [] }));
  });

  it('brings no snow with "let it snow" that waits behind an answer being written', () => {
    const queued = getAgentSnowState([
      buildUserMessage(1, 'Hi', 1), buildStatusLine(2, 2), buildUserMessage(3, 'Let it snow', 3),
    ]);
    expect(queued).toEqual(expect.objectContaining({ isFalling: false, pendingPhrase: 'start', changeTimes: [] }));
  });

  it('brings no snow back after the Agent was stopped before it wrote anything on "let it snow"', () => {
    const question = buildUserMessage(1, 'Let it snow', 1);
    // The stopped answer goes from the chat, and the next question does not bring the snow back
    expect(getAgentSnowState([question]).isFalling).toBe(false);
    const next = [buildUserMessage(3, 'How are you?', 3), buildAnswer(4, 4)];
    expect(getAgentSnowState([question, ...next]))
      .toEqual(expect.objectContaining({ isFalling: false, changeTimes: [] }));
    // Neither do the operator's replies, the lines about support and the chat's failures
    const operatorReply: AgentMessage = {
      id: 2, text: 'Hello', isOutgoing: false, timestamp: 2_000, operator: { operatorId: 'operator', name: 'Ann' },
    };
    const supportLine: AgentMessage = {
      id: 3, text: '', isOutgoing: false, timestamp: 3_000, supportEvent: { code: 'support_requested' },
    };
    const failure: AgentMessage = { id: 4, text: '', isOutgoing: false, timestamp: 4_000, failureText: 'Failed' };
    expect(getAgentSnowState([question, operatorReply, supportLine, failure]).isFalling).toBe(false);
  });

  it('keeps the snow of a "let it snow" older than the messages the chat loads, until a phrase since', () => {
    const loaded = [buildUserMessage(10, 'How are you?', 10), buildAnswer(11, 11)];
    expect(getAgentSnowState(loaded, undefined, [5_000]))
      .toEqual(expect.objectContaining({ isFalling: true, isTakingEffect: false, changeTimes: [5_000] }));
    const stopped = [...loaded, buildUserMessage(12, 'Stop the snow', 12), buildAnswer(13, 13)];
    expect(getAgentSnowState(stopped, undefined, [5_000]))
      .toEqual(expect.objectContaining({ isFalling: false, changeTimes: [5_000, 12_000] }));
    const repeated = [...loaded, buildUserMessage(12, 'Let it snow', 12), buildAnswer(13, 13)];
    expect(getAgentSnowState(repeated, undefined, [5_000]))
      .toEqual(expect.objectContaining({ isFalling: true, changeTimes: [5_000] }));
    // A time from among the loaded messages is that of a "let it snow" stopped since or never started on
    expect(getAgentSnowState(loaded, undefined, [10_000]).isFalling).toBe(false);
    expect(getAgentSnowState([], undefined, [5_000]))
      .toEqual(expect.objectContaining({ isFalling: false, hasMessages: false, changeTimes: [] }));
  });

  it('takes whether the snow falls as the loaded messages begin from the times before them alone', () => {
    const loaded = [buildUserMessage(50, 'What\'s new?', 50), buildAnswer(51, 51)];
    // A "stop the snow" among the loaded messages has been edited into another question
    expect(getAgentSnowState(loaded, undefined, [1_000, 52_000]))
      .toEqual(expect.objectContaining({ isFalling: true, changeTimes: [1_000] }));
    expect(getAgentSnowState(loaded, undefined, [1_000, 20_000]))
      .toEqual(expect.objectContaining({ isFalling: false, changeTimes: [1_000, 20_000] }));
    expect(getAgentSnowState(loaded, undefined, [1_000, 20_000, 30_000]))
      .toEqual(expect.objectContaining({ isFalling: true, changeTimes: [1_000, 20_000, 30_000] }));
    // The first "let it snow" itself has been edited
    expect(getAgentSnowState(loaded, undefined, [50_000]))
      .toEqual(expect.objectContaining({ isFalling: false, changeTimes: [] }));
  });

  it('keeps each chat\'s snow times across launches, forgetting the chat changed longest ago past 100 chats', () => {
    saveAgentSnowChangeTimes('thread', [5_000, 6_000]);
    expect(relaunch().getAgentSnowChangeTimes('thread')).toEqual([5_000, 6_000]);
    saveAgentSnowChangeTimes('thread', []);
    expect(relaunch().getAgentSnowChangeTimes('thread')).toEqual([]);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({});

    // The first chat's snow began longest ago, and stopped last
    saveAgentSnowChangeTimes('thread-0', [1, 200_000]);
    for (let index = 1; index <= 100; index++) {
      saveAgentSnowChangeTimes(`thread-${index}`, [index * 1_000]);
    }
    const relaunched = relaunch();
    expect(relaunched.getAgentSnowChangeTimes('thread-0')).toEqual([1, 200_000]);
    expect(relaunched.getAgentSnowChangeTimes('thread-1')).toEqual([]);
    expect(relaunched.getAgentSnowChangeTimes('thread-2')).toEqual([2_000]);
    expect(relaunched.getAgentSnowChangeTimes('thread-100')).toEqual([100_000]);
    expect(getAgentSnowChangeTimes('thread-100')).toEqual([100_000]);
  });

  it('forgets when each chat\'s snow began and stopped on sign-out', () => {
    saveAgentSnowChangeTimes('thread', [5_000]);
    resetAgentV2LocalState();
    expect(getAgentSnowChangeTimes('thread')).toEqual([]);
    expect(relaunch().getAgentSnowChangeTimes('thread')).toEqual([]);

    // Nor do times the full storage did not keep come back with the next account's save
    const setItem = fillStorage();
    try {
      saveAgentSnowChangeTimes('unsaved', [6_000]);
    } finally {
      setItem.mockRestore();
    }
    resetAgentV2LocalState();
    saveAgentSnowChangeTimes('next', [7_000]);
    const relaunched = relaunch();
    expect(relaunched.getAgentSnowChangeTimes('next')).toEqual([7_000]);
    expect(relaunched.getAgentSnowChangeTimes('unsaved')).toEqual([]);
  });

  it('keeps when each chat\'s snow began and stopped while the storage is full, until the next launch', () => {
    const setItem = fillStorage();
    try {
      saveAgentSnowChangeTimes('first', [1_000]);
      saveAgentSnowChangeTimes('second', [2_000]);

      expect(getAgentSnowChangeTimes('first')).toEqual([1_000]);
      expect(getAgentSnowChangeTimes('second')).toEqual([2_000]);
    } finally {
      setItem.mockRestore();
    }
    expect(relaunch().getAgentSnowChangeTimes('first')).toEqual([]);
  });

  it('saves what the full storage did not keep with the next save it has room for', () => {
    const setItem = fillStorage();
    try {
      saveAgentSnowChangeTimes('first', [1_000]);
    } finally {
      setItem.mockRestore();
    }
    saveAgentSnowChangeTimes('second', [2_000]);

    const relaunched = relaunch();
    expect(relaunched.getAgentSnowChangeTimes('first')).toEqual([1_000]);
    expect(relaunched.getAgentSnowChangeTimes('second')).toEqual([2_000]);
  });

  it('reads no chat\'s snow from a record it cannot read', () => {
    localStorage.setItem(STORAGE_KEY, '{not json');
    expect(relaunch().getAgentSnowChangeTimes('thread')).toEqual([]);
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      thread: 'yesterday', single: 5_000, mixed: [5_000, 'yesterday'], empty: [], other: [7, 8],
    }));
    const relaunched = relaunch();
    ['thread', 'single', 'mixed', 'empty'].forEach((threadId) => {
      expect([threadId, relaunched.getAgentSnowChangeTimes(threadId)]).toEqual([threadId, []]);
    });
    expect(relaunched.getAgentSnowChangeTimes('other')).toEqual([7, 8]);

    localStorage.setItem(STORAGE_KEY, JSON.stringify([[7]]));
    expect(relaunch().getAgentSnowChangeTimes('0')).toEqual([]);
  });

  it('offers "Let it snow ❄️" in the app\'s language as a hint of its own', () => {
    const agentHint: AgentHint = { id: 'hint', langCode: 'ru', title: 'Hint', subtitle: '', prompt: 'Prompt' };
    const lang = Object.assign(
      (key: string) => (key === '$agent_snow_start' ? 'Пусть идёт снег' : key),
      { code: 'ru' },
    ) as unknown as LangFn;
    const snowHint = buildAgentSnowHint(lang);

    expect(snowHint).toEqual({
      id: expect.any(String), langCode: 'ru', title: 'Пусть идёт снег ❄️', subtitle: 'Пусть идёт снег ❄️',
      prompt: 'Пусть идёт снег ❄️',
    });
    expect([agentHint, snowHint].map(getIsAgentSnowHint)).toEqual([false, true]);
  });
});

function findPhrase(text: string) {
  return getAgentSnowState([buildUserMessage(1, text, 1)]).pendingPhrase;
}

function fillStorage() {
  return jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
  });
}

function relaunch() {
  let module: AgentSnowModule | undefined;
  jest.isolateModules(() => {
    module = jest.requireActual<AgentSnowModule>('./agentSnow');
  });
  return module!;
}

function buildUserMessage(id: number, text: string, second: number): AgentMessage {
  return { id, text, isOutgoing: true, timestamp: second * 1_000 };
}

// The Agent's status line, before its answer has text
function buildStatusLine(id: number, second: number): AgentMessage {
  return { id, text: '', isOutgoing: false, isTyping: true, timestamp: second * 1_000 };
}

function buildAnswer(id: number, second: number): AgentMessage {
  return { id, text: 'Done', isOutgoing: false, isComplete: true, timestamp: second * 1_000 };
}
