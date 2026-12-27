import DictationText, { diffTokens } from './dictationText';

// Long enough for any batch of characters to have come in
const LATER = 1000;

function getKeys(text: DictationText, now: number) {
  return text.view(now).parts.flatMap((part) => ('characters' in part ? part.characters : [])).map(({ key }) => key);
}

describe('DictationText', () => {
  it('shows what the recording hears where the caret is, after the text before it', () => {
    const text = new DictationText('Hello', { start: 5, end: 5 });
    text.hear('world', 0);

    expect(text.view(LATER)).toMatchObject({ text: 'Hello world', selection: { start: 11, end: 11 } });
  });

  it('keeps the characters the recording heard before, and only the new ones come in', () => {
    const text = new DictationText('', { start: 0, end: 0 });
    text.hear('How muc', 0);
    const first = getKeys(text, LATER);
    text.hear('How much did', LATER);

    expect(text.view(2 * LATER).text).toBe('How much did');
    expect(getKeys(text, 2 * LATER).slice(0, 7)).toEqual(first);
  });

  it('brings in only the letters a correction changes, the letters it shares with what was heard staying', () => {
    const text = new DictationText('', { start: 0, end: 0 });
    text.hear('Тут здесь.', 0);
    const before = getKeys(text, LATER);
    text.hear('Тут здесь, если', LATER);

    // The period goes at once, before the new letters come
    expect(text.view(LATER - 1).text).toBe('Тут здесь');
    expect(text.view(2 * LATER).text).toBe('Тут здесь, если');
    const after = getKeys(text, 2 * LATER);
    expect(after.slice(0, 9)).toEqual(before.slice(0, 9));
    expect(after.slice(9).some((key) => before.includes(key))).toBe(false);
  });

  it('keeps the letters of words heard as one word, as "May Wallet." becoming "MyWallet."', () => {
    const text = new DictationText('', { start: 0, end: 0 });
    text.hear('в May Wallet.', 0);
    const before = getKeys(text, LATER);
    text.hear('в MyWallet.', LATER);

    expect(text.view(2 * LATER).text).toBe('в MyWallet.');
    // Only "a" and the space between the words go; no letter comes in
    expect(getKeys(text, 2 * LATER)).toEqual([...before.slice(0, 3), before[4], ...before.slice(6)]);
  });

  it('dims the words recognition may still revise until it commits them, keeping their letters', () => {
    const text = new DictationText('', { start: 0, end: 0 });
    // "How much" is committed, "did I" not yet
    text.hear('How much did I', 0, 8);
    const getTentative = (now: number) => text.view(now).parts
      .flatMap((part) => ('characters' in part ? part.characters : []))
      .filter(({ isTentative }) => isTentative)
      .map(({ text: character }) => character)
      .join('');
    expect(getTentative(LATER)).toBe(' did I');
    const before = getKeys(text, LATER);

    text.hear('How much did I spend', LATER, 14);
    expect(getTentative(2 * LATER)).toBe(' spend');
    expect(getKeys(text, 2 * LATER).slice(0, 14)).toEqual(before);

    // The transcript is all committed
    text.hear('How much did I spend', 2 * LATER);
    expect(getTentative(3 * LATER)).toBe('');
  });

  it('stops dimming the words the user moves the caret away from, which recognition no longer revises', () => {
    const text = new DictationText('', { start: 0, end: 0 });
    text.hear('How much did', 0, 3);
    text.select({ start: 0, end: 0 }, LATER);

    expect(text.view(LATER).parts.flatMap((part) => ('characters' in part ? part.characters : []))
      .some(({ isTentative }) => isTentative)).toBe(false);
  });

  it('puts the words heard after the user typed where the caret went, leaving the earlier ones in place', () => {
    const text = new DictationText('', { start: 0, end: 0 });
    text.hear('How much', 0);
    text.edit('How much really', { start: 15, end: 15 }, LATER);
    text.hear('How much did I', LATER);

    expect(text.view(2 * LATER)).toMatchObject({ text: 'How much really did I', selection: { start: 21, end: 21 } });
  });

  it('puts the next words where the user moved the caret', () => {
    const text = new DictationText('Buy  now', { start: 4, end: 4 });
    text.hear('Gram', 0);
    expect(text.view(LATER).text).toBe('Buy Gram now');

    text.select({ start: 0, end: 0 }, LATER);
    text.hear('Gram please', LATER);
    expect(text.view(2 * LATER).text).toBe('please Buy Gram now');
  });

  it('lets the user put the caret anywhere in what the recording heard, inside a word too', () => {
    const text = new DictationText('Hey there', { start: 4, end: 4 });
    text.hear('How much did', 0);
    expect(text.view(LATER).text).toBe('Hey How much did there');
    const keys = getKeys(text, LATER);

    // Between "mu" and "ch", and before the space after "did"
    for (const caret of [10, 16]) {
      text.select({ start: caret, end: caret }, LATER);
      expect(text.view(LATER)).toMatchObject({
        text: 'Hey How much did there',
        selection: { start: caret, end: caret },
      });
    }
    expect(getKeys(text, LATER).slice(0, keys.length)).toEqual(keys);

    text.hear('How much did I', LATER);
    expect(text.view(2 * LATER)).toMatchObject({
      text: 'Hey How much did I there',
      selection: { start: 18, end: 18 },
    });
    // What the recording heard goes on cancelling, whichever pieces it is in
    expect(text.getTypedText()).toBe('Hey there');
  });

  it('leaves words the user edited as the user has them when recognition hears them differently', () => {
    const text = new DictationText('', { start: 0, end: 0 });
    text.hear('How mach', 0);
    text.edit('How much', { start: 8, end: 8 }, LATER);
    text.hear('How match did', LATER);

    expect(text.view(2 * LATER).text).toBe('How much did');
  });

  it('leaves only the words the user edited when cancelled, and the rest of what the recording heard goes', () => {
    const text = new DictationText('', { start: 0, end: 0 });
    text.hear('one two three', 0);
    text.edit('one too three', { start: 6, end: 6 }, LATER);

    expect(text.view(LATER).text).toBe('one too three');
    expect(text.getTypedText()).toBe('too');
  });

  it('keeps an edited word a space apart from the text the user typed around it when cancelled', () => {
    const text = new DictationText('Hello later', { start: 5, end: 5 });
    text.hear('one two three', 0);
    expect(text.view(LATER).text).toBe('Hello one two three later');

    text.edit('Hello one too three later', { start: 12, end: 12 }, LATER);
    expect(text.view(LATER).text).toBe('Hello one too three later');
    expect(text.getTypedText()).toBe('Hello too later');

    // The first word too, with no space of its own to take
    const first = new DictationText('Hi', { start: 2, end: 2 });
    first.hear('there you', 0);
    first.edit('Hi their you', { start: 8, end: 8 }, LATER);
    expect(first.getTypedText()).toBe('Hi their');
  });

  it('makes both words the user\'s where the user joins them, deleting the space between', () => {
    const text = new DictationText('', { start: 0, end: 0 });
    text.hear('my wallet please', 0);
    text.edit('mywallet please', { start: 2, end: 2 }, LATER);

    expect(text.view(LATER).text).toBe('mywallet please');
    expect(text.getTypedText()).toBe('mywallet');
  });

  it('makes a heard word the user\'s where the user types on at its end, but not a mark typed after it', () => {
    const word = new DictationText('', { start: 0, end: 0 });
    word.hear('cat', 0);
    word.edit('cats', { start: 4, end: 4 }, LATER);
    expect(word.view(LATER).text).toBe('cats');
    expect(word.getTypedText()).toBe('cats');

    const mark = new DictationText('', { start: 0, end: 0 });
    mark.hear('cat', 0);
    mark.edit('cat,', { start: 4, end: 4 }, LATER);
    expect(mark.getTypedText()).toBe(',');
  });

  it('leaves only the edited word the user\'s where the caret split what the recording heard', () => {
    const text = new DictationText('', { start: 0, end: 0 });
    text.hear('one two three', 0);
    text.select({ start: 4, end: 4 }, LATER);
    text.edit('one too three', { start: 6, end: 6 }, LATER);

    expect(text.view(LATER).text).toBe('one too three');
    expect(text.getTypedText()).toBe('too');
  });

  it('makes a whole heard word the user\'s where the user edits a part of it the caret split', () => {
    const text = new DictationText('', { start: 0, end: 0 });
    text.hear('one two', 0);
    text.select({ start: 5, end: 5 }, LATER);
    text.edit('one too', { start: 6, end: 6 }, LATER);

    expect(text.view(LATER).text).toBe('one too');
    expect(text.getTypedText()).toBe('too');
  });

  it('shows the words heard after those recognition rewrote in place of the user\'s, by few shared letters', () => {
    const text = new DictationText('', { start: 0, end: 0 });
    text.hear('one', 0);
    text.select({ start: 0, end: 0 }, LATER);
    text.hear('two three', LATER);

    expect(text.view(2 * LATER).text).toBe('three one');
  });

  it('keeps a word the user edited theirs while recognition takes it back for a while and hears it again', () => {
    const text = new DictationText('', { start: 0, end: 0 });
    text.hear('one two', 0);
    text.edit('one too', { start: 7, end: 7 }, LATER);
    text.hear('one', LATER);
    text.hear('one two three', 2 * LATER);

    expect(text.view(3 * LATER).text).toBe('one too three');
  });

  it('leaves the heard words beside those the user deletes as heard, and a mark typed between words the user\'s alone',
    () => {
      const deleted = new DictationText('', { start: 0, end: 0 });
      deleted.hear('one two six', 0);
      deleted.edit('one six', { start: 4, end: 4 }, LATER);
      expect(deleted.view(LATER).text).toBe('one six');
      expect(deleted.getTypedText()).toBe('');

      const mark = new DictationText('', { start: 0, end: 0 });
      mark.hear('one two', 0);
      mark.edit('one, two', { start: 4, end: 4 }, LATER);
      expect(mark.view(LATER).text).toBe('one, two');
      expect(mark.getTypedText()).toBe(',');
    });

  it('takes the user\'s edit where the caret shows it, also among repeated words', () => {
    // The draft is "one ", and the recording hears "one": deleting the draft's word leaves the heard one
    const text = new DictationText('one ', { start: 4, end: 4 });
    text.hear('one', 0);
    text.edit('one', { start: 0, end: 0 }, LATER);

    expect(text.view(LATER).text).toBe('one');
    expect(text.getTypedText()).toBe('');
  });

  it('keeps putting the words heard after an edit at the caret, the edited ones staying as the user has them', () => {
    const text = new DictationText('', { start: 0, end: 0 });
    text.hear('one two', 0);
    text.edit('one too', { start: 7, end: 7 }, LATER);
    text.hear('one two three', LATER);

    expect(text.view(2 * LATER).text).toBe('one too three');
    expect(text.getTypedText()).toBe('too');
  });

  it('shows the words heard after those the user moved away from, also where recognition joins or splits them', () => {
    const joined = new DictationText('', { start: 0, end: 0 });
    joined.hear('May Wallet', 0);
    joined.select({ start: 0, end: 0 }, LATER);
    joined.hear('MyWallet please', LATER);
    expect(joined.view(2 * LATER).text).toBe('please May Wallet');

    const split = new DictationText('', { start: 0, end: 0 });
    split.hear('MyWallet', 0);
    split.select({ start: 0, end: 0 }, LATER);
    split.hear('My Wallet please', LATER);
    expect(split.view(2 * LATER).text).toBe('please MyWallet');
  });

  it('shows what is heard on after the user moves the caret in a script written without spaces', () => {
    for (const [heard, heardOn, shown] of [
      ['你好', '你好世界', '世界你好'],
      ['สวัสดี', 'สวัสดีครับ', 'ครับสวัสดี'],
      ['iPhone很好', 'iPhone很好用', '用iPhone很好'],
    ]) {
      const text = new DictationText('', { start: 0, end: 0 });
      text.hear(heard, 0);
      text.select({ start: 0, end: 0 }, LATER);
      text.hear(heardOn, LATER);
      expect(text.view(2 * LATER).text).toBe(shown);
    }
  });

  it('puts no space between heard text and text in a script written without spaces', () => {
    const chinese = new DictationText('我想', { start: 2, end: 2 });
    chinese.hear('你好', 0);
    expect(chinese.view(LATER).text).toBe('我想你好');

    const english = new DictationText('Hi', { start: 2, end: 2 });
    english.hear('你好', 0);
    expect(english.view(LATER).text).toBe('Hi你好');
  });

  it('makes only the character the user edits the user\'s in a script written without spaces', () => {
    const text = new DictationText('', { start: 0, end: 0 });
    text.hear('你号世界', 0);
    text.edit('你好世界', { start: 2, end: 2 }, LATER);
    text.hear('你号世界', LATER);

    expect(text.view(2 * LATER).text).toBe('你好世界');
    expect(text.getTypedText()).toBe('好');

    const typedOn = new DictationText('', { start: 0, end: 0 });
    typedOn.hear('你好', 0);
    typedOn.edit('你好吗', { start: 3, end: 3 }, LATER);
    expect(typedOn.getTypedText()).toBe('吗');
  });

  it('takes only the dictated text away when cancelled, keeping what the user typed', () => {
    const text = new DictationText('Hi', { start: 2, end: 2 });
    text.hear('there', 0);
    text.edit('Hi there!', { start: 9, end: 9 }, LATER);

    expect(text.getTypedText()).toBe('Hi!');
  });

  it('keeps a selection the user made in place while the recording speaks on', () => {
    const text = new DictationText('', { start: 0, end: 0 });
    text.hear('one two', 0);
    text.select({ start: 0, end: 3 }, LATER);
    text.hear('one two three', LATER);

    expect(text.view(2 * LATER)).toMatchObject({ text: 'one two three', selection: { start: 0, end: 3 } });
  });
});

describe('diffTokens', () => {
  it('replaces a word heard differently by deleting it before inserting its replacement', () => {
    expect(diffTokens(['Show', ' ', 'starts', ' ', 'for'], ['Show', ' ', 'stats', ' ', 'for'])).toEqual([
      { kind: 'keep', token: 'Show' },
      { kind: 'keep', token: ' ' },
      { kind: 'delete', token: 'starts' },
      { kind: 'insert', token: 'stats' },
      { kind: 'keep', token: ' ' },
      { kind: 'keep', token: 'for' },
    ]);
  });
});
