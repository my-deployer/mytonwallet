import React, { useState } from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';

import type { DictationCharacter } from '../helpers/dictationText';
import type { AgentTranscriptReveal } from './useAgentTranscriptReveal';

import { DICTATION_BATCH_MAX_MS } from '../helpers/dictationText';
import useAgentTranscriptReveal, {
  TRANSCRIPT_CHARACTER_SETTLE_MS,
  TRANSCRIPT_FADE_MS,
} from './useAgentTranscriptReveal';

let mockIsReducedMotion = false;
jest.mock('../../../hooks/useMediaQuery', () => ({ useMediaQuery: () => mockIsReducedMotion }));
jest.mock('../../../global', () => ({
  ...jest.requireActual('../../../global'),
  getGlobal: () => ({ settings: { animationLevel: 2 } }),
}));

// Fake timers run `requestAnimationFrame` every 16 ms of the fake clock that `performance.now` reads, and Teact renders
// a state change on a frame after its microtask
const FRAME_MS = 16;

let result: ReturnType<typeof useAgentTranscriptReveal>;

function Harness({ onInput }: { onInput: (value: string) => void }) {
  const [draft, setDraft] = useState('Draft ');
  result = useAgentTranscriptReveal({
    inputValue: draft,
    onInput: (value) => {
      onInput(value);
      setDraft(value);
    },
  });
  return undefined;
}

function getCharacters(reveal?: AgentTranscriptReveal): DictationCharacter[] {
  return reveal?.parts.flatMap((part) => ('characters' in part ? part.characters : [])) ?? [];
}

function getKeys(text: string) {
  return getCharacters(result.reveal).slice(0, text.length).map(({ key }) => key);
}

describe('useAgentTranscriptReveal', () => {
  let root: HTMLDivElement;
  let onInput: jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers();
    root = document.createElement('div');
    document.body.appendChild(root);
    onInput = jest.fn();
    TeactDOM.render(<Harness onInput={onInput} />, root);
  });

  afterEach(() => {
    TeactDOM.render(undefined, root);
    // Frames still waiting would otherwise hold Teact's next ones back for the following test
    jest.runOnlyPendingTimers();
    root.remove();
    mockIsReducedMotion = false;
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  async function advance(ms: number) {
    jest.advanceTimersByTime(ms);
    // The last frame's state renders on a frame after it
    for (let i = 0; i < 2; i++) {
      await Promise.resolve();
      jest.advanceTimersByTime(FRAME_MS);
    }
  }

  it('puts a transcript into the draft at once and shows its characters after the draft one at a time', async () => {
    result.revealTranscript(' Hi,  you ');
    expect(onInput.mock.calls).toEqual([['Draft Hi,  you']]);

    const values: string[] = [];
    while (values.at(-1) !== 'Draft Hi,  you' && values.length < 10) {
      await advance(0);
      values.push(result.value);
    }
    expect(values[0]).toMatch(/^Draft H/);
    expect(values[0].length).toBeLessThan('Draft Hi,  you'.length);
    // Each frame shows what is due, never taking a character back
    values.slice(1).forEach((value, index) => {
      expect(value.startsWith(values[index])).toBe(true);
    });
    expect(result.value).toBe('Draft Hi,  you');
    expect(result.reveal).toMatchObject({ parts: [{ text: 'Draft ' }, {}], isLive: false, isReduced: false });

    await advance(TRANSCRIPT_CHARACTER_SETTLE_MS);
    expect(result.reveal).toBeUndefined();
    expect(result.value).toBe('Draft Hi,  you');
    expect(onInput).toHaveBeenCalledTimes(1);
  });

  it('brings the characters of a long transcript closer together, to take no longer than a batch may', async () => {
    const text = Array.from({ length: 80 }, (_, index) => `word${index}`).join(' ');
    result.revealTranscript(text);

    await advance(DICTATION_BATCH_MAX_MS / 2);
    expect(result.value).not.toBe(`Draft ${text}`);
    await advance(DICTATION_BATCH_MAX_MS / 2);
    expect(result.value).toBe(`Draft ${text}`);
  });

  it('shows the recording\'s text as it is heard, a correction bringing in only the letters it changes',
    async () => {
      result.startDictation();
      result.showLiveTranscript('How muc');
      await advance(DICTATION_BATCH_MAX_MS);
      expect(result.value).toBe('Draft How muc');
      expect(result.reveal).toMatchObject({ parts: [{ text: 'Draft ' }, {}], isLive: true });
      const firstKeys = getKeys('How muc');

      // A word heard further keeps the characters it showed
      result.showLiveTranscript('How much did');
      await advance(DICTATION_BATCH_MAX_MS);
      expect(result.value).toBe('Draft How much did');
      expect(getKeys('How muc')).toEqual(firstKeys);
      const keys = getKeys('How much did');

      // The letters a correction no longer has go at once, the ones it shares stay, and the new ones come in
      result.showLiveTranscript('How many');
      await advance(0);
      expect(result.value.startsWith('Draft How m')).toBe(true);
      expect(result.value).not.toContain('did');
      await advance(DICTATION_BATCH_MAX_MS);
      expect(result.value).toBe('Draft How many');
      expect(getKeys('How m')).toEqual(keys.slice(0, 5));
      expect(getKeys('How many').slice(5).some((key) => keys.includes(key))).toBe(false);

      // The recording's text stays until its transcript comes
      await advance(TRANSCRIPT_CHARACTER_SETTLE_MS);
      expect(result.reveal?.isLive).toBe(true);
      expect(onInput).not.toHaveBeenCalled();
    });

  it('puts the transcript of the recording\'s text into the draft, showing only what recognition changed', async () => {
    result.startDictation();
    result.showLiveTranscript('one two');
    await advance(DICTATION_BATCH_MAX_MS);
    const heardKeys = getKeys('one two');

    result.revealTranscript('one two three');
    expect(onInput.mock.calls).toEqual([['Draft one two three']]);
    await advance(4 * FRAME_MS);
    expect(result.value).toBe('Draft one two three');
    expect(getKeys('one two')).toEqual(heardKeys);
    // The field shows no recognition for text it showed as it was heard
    expect(result.reveal!.isLive).toBe(true);

    await advance(TRANSCRIPT_CHARACTER_SETTLE_MS);
    expect(result.reveal).toBeUndefined();
    expect(result.value).toBe('Draft one two three');
  });

  it('shows the draft again when the recording ends without a transcript', async () => {
    result.startDictation();
    result.showLiveTranscript('one two');
    await advance(DICTATION_BATCH_MAX_MS);

    result.dropTranscript();
    await advance(0);
    expect(result.value).toBe('Draft ');
    expect(result.reveal).toBeUndefined();
    expect(onInput).not.toHaveBeenCalled();
  });

  it('puts what it hears at the caret and keeps what the user types meanwhile, which alone stays on cancelling',
    async () => {
      result.startDictation({ start: 0, end: 0 });
      result.showLiveTranscript('Hello');
      await advance(DICTATION_BATCH_MAX_MS);
      expect(result.value).toBe('Hello Draft ');
      expect(result.selection).toEqual({ start: 6, end: 6 });

      // The user types at the end, and the recording goes on there
      expect(result.edit('Hello Draft x', { start: 13, end: 13 })).toBe(true);
      result.showLiveTranscript('Hello there');
      await advance(DICTATION_BATCH_MAX_MS);
      expect(result.value).toBe('Hello Draft x there');
      expect(result.selection).toEqual({ start: 19, end: 19 });

      result.dropTranscript();
      expect(onInput.mock.calls).toEqual([['Draft x']]);
      await advance(0);
      expect(result.value).toBe('Draft x');
      expect(result.reveal).toBeUndefined();
    });

  it('puts the transcript into the draft with what the user typed while recording', async () => {
    result.startDictation();
    result.showLiveTranscript('one');
    await advance(DICTATION_BATCH_MAX_MS);
    result.edit('Draft one!', { start: 10, end: 10 });

    result.revealTranscript('one two');
    expect(onInput.mock.calls.at(-1)).toEqual(['Draft one! two']);
  });

  it('takes what the user types into the text the field shows, while the heard characters still come in', async () => {
    result.startDictation();
    result.showLiveTranscript('abcdefghijklmnopqrstuvwxyz');
    await advance(0);
    const shown = result.value;
    expect(shown.length).toBeGreaterThan('Draft '.length);
    expect(shown.length).toBeLessThan('Draft abcdefghijklmnopqrstuvwxyz'.length);

    // More characters are due by the time the user types, which the field doesn't show yet
    jest.advanceTimersByTime(10);
    result.edit(`DraftX${shown.slice(5)}`, { start: 6, end: 6 });
    await advance(DICTATION_BATCH_MAX_MS);
    expect(result.value).toBe('DraftX abcdefghijklmnopqrstuvwxyz');
    expect(onInput.mock.calls.at(-1)).toEqual(['DraftX ']);
  });

  it('keeps hearing at the end of the heard text where the field shows the caret, while characters still come in',
    async () => {
      result.startDictation();
      result.showLiveTranscript('abcdefghijklmnopqrstuvwxyz');
      await advance(0);
      const shownSelection = result.selection!;
      expect(shownSelection.end).toBe(result.value.length);

      // The field reports its caret once more characters are due, as it does after it is moved to the shown text's end
      jest.advanceTimersByTime(10);
      result.select(shownSelection);
      result.showLiveTranscript('abcdefghijklmnopqrstuvwxyz and more');
      await advance(DICTATION_BATCH_MAX_MS);
      expect(result.value).toBe('Draft abcdefghijklmnopqrstuvwxyz and more');
    });

  it('puts what the user types while recording into the draft at once, without what the recording heard', async () => {
    result.startDictation();
    result.showLiveTranscript('one two');
    await advance(DICTATION_BATCH_MAX_MS);
    expect(onInput).not.toHaveBeenCalled();

    // The user corrects a word and types after the recording's text: the draft has both, should the field go now
    result.edit('Draft one too!', { start: 14, end: 14 });
    await advance(0);
    expect(result.value).toBe('Draft one too!');
    expect(onInput.mock.calls).toEqual([['Draft too!']]);
  });

  it('shows the rest at once when the user types or sends while the characters come in', async () => {
    result.revealTranscript('one two three');

    expect(result.finishReveal()).toBe(true);
    await advance(0);
    expect(result.value).toBe('Draft one two three');
    expect(result.reveal).toBeUndefined();
    // Once every character is in, typing and sending go on as usual
    expect(result.finishReveal()).toBe(false);
    expect(result.edit('Draft one two three!', { start: 20, end: 20 })).toBe(false);
    expect(onInput).toHaveBeenCalledTimes(1);
  });

  it('shows the whole transcript at once, fading in, where motion is reduced', async () => {
    mockIsReducedMotion = true;
    TeactDOM.render(<Harness onInput={onInput} />, root);

    result.revealTranscript('one two three');
    await advance(0);
    expect(result.value).toBe('Draft one two three');
    expect(result.reveal?.isReduced).toBe(true);
    expect(result.finishReveal()).toBe(false);

    await advance(TRANSCRIPT_FADE_MS);
    expect(result.reveal).toBeUndefined();
  });
});
