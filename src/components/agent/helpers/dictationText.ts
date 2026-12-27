import segmentGraphemes from '../../../util/segmentGraphemes';

/**
 * The text of a field the user dictates into while typing, as system dictation on the iPhone keeps it: what the
 * recording hears goes where the caret is, and the user may type, delete and move the caret meanwhile. Words the
 * recording hears differently later take the place of the earlier ones letter by letter: the letters they share stay,
 * and only the others go and come. Words recognition may still revise show dimmed until it commits them. Text the
 * user has edited or left behind by moving the caret is no longer rewritten. Until the dictation ends, the text it
 * brought stays apart from the user's, so that cancelling takes only it away.
 */

/** Characters of a batch come this far apart, closer for a long batch, whose last one comes within the cap */
export const DICTATION_CHARACTER_STEP_MS = 6;
export const DICTATION_BATCH_MAX_MS = 800;

export interface DictationCharacter {
  text: string;
  /** New for every character that comes in, also one in another's place */
  key: number;
  /** When the character comes into the field */
  dueAt: number;
  /** Recognition may still revise it, so it shows dimmed */
  isTentative?: boolean;
}

export interface DictationSelection {
  start: number;
  end: number;
}

/** The field's text: what the user typed, and runs of the characters the dictation brought, which come and go */
export type DictationTextPart = { text: string } | { characters: DictationCharacter[] };

export interface DictationTextView {
  text: string;
  parts: DictationTextPart[];
  selection: DictationSelection;
}

interface Word {
  token: string;
  characters: DictationCharacter[];
  /** Recognition may still revise the word */
  isTentative?: boolean;
  /** The parts of a word the caret split share it: an edit to either part makes the whole word the user's */
  splitId?: number;
}

interface TypedPiece {
  kind: 'typed';
  text: string;
}

interface DictatedPiece {
  kind: 'dictated';
  words: Word[];
  /** The spaces that keep the dictated text apart from the text around it, decided as its first word shows */
  leading?: string;
  trailing?: string;
}

type Piece = TypedPiece | DictatedPiece;

/** A place in the text that keeps to its piece as the text around it changes, or to the end of the live piece */
interface Locator {
  piece: Piece;
  offset: number;
  isLiveEnd?: boolean;
}

interface Layout {
  text: string;
  spans: Map<Piece, { start: number; end: number; text: string }>;
}

type TokenOperation = { kind: 'keep' | 'delete' | 'insert'; token: string };

const WORD_SEPARATOR = /\s/u;
// A dictated text needs no space before such a character after it
const CLOSING_PUNCTUATION = /[\s.,!?;:…)\]}»"']/u;
// Scripts written without spaces between words, whose characters are a word each
const UNSPACED_SCRIPT = '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}'
  + '\\p{Script=Khmer}\\p{Script=Myanmar}]';
const UNSPACED = new RegExp(UNSPACED_SCRIPT, 'u');
const UNSPACED_START = new RegExp(`^${UNSPACED_SCRIPT}`, 'u');
const UNSPACED_END = new RegExp(`${UNSPACED_SCRIPT}$`, 'u');

export default class DictationText {
  private pieces: Piece[];

  private live?: DictatedPiece;

  /** The recording's transcript as last heard, as words and the spaces between them */
  private transcript: string[] = [];

  /** How many of the transcript's tokens are no longer the live piece's: the user moved on from them */
  private frozenCount = 0;

  private selectionStart: Locator;

  private selectionEnd: Locator;

  private nextKey = 0;

  /**
   * Starts a dictation into `text` at the caret, or at the selection's end. With `isInstant`, as where motion is
   * reduced, what it hears comes all at once.
   */
  constructor(text: string, selection: DictationSelection, private readonly isInstant = false) {
    const before: TypedPiece = { kind: 'typed', text: text.slice(0, selection.end) };
    const after: TypedPiece = { kind: 'typed', text: text.slice(selection.end) };
    const live: DictatedPiece = { kind: 'dictated', words: [] };
    this.live = live;
    this.pieces = [before, live, after];
    const isCaret = selection.start === selection.end;
    this.selectionStart = isCaret
      ? { piece: live, offset: 0, isLiveEnd: true }
      : { piece: before, offset: selection.start };
    this.selectionEnd = isCaret ? this.selectionStart : { piece: before, offset: selection.end };
  }

  /** The dictation brought text that is still the user's to keep or cancel */
  get hasDictatedText() {
    return this.pieces.some((piece) => piece.kind === 'dictated' && piece.words.length > 0);
  }

  /**
   * Puts the recording's whole `transcript` as heard into the field in place of what it heard before. Recognition may
   * still revise the words after its first `stableLength` characters.
   */
  hear(transcript: string, now: number, stableLength = transcript.length) {
    const tokens = tokenize(transcript);
    const boundary = findFrozenBoundary(diffTokens(this.transcript, tokens), this.frozenCount);
    // Recognition may take back the last of the user's words for a while, as "one two" heard as "one" before "one two
    // three": they stay the user's, so that they don't come in again when it hears them once more
    const frozen = this.transcript.slice(0, this.frozenCount);
    const isWithdrawn = boundary < frozen.length && tokens.slice(0, boundary).every((token, i) => token === frozen[i]);
    this.transcript = isWithdrawn ? [...frozen, ...tokens.slice(boundary)] : tokens;
    this.frozenCount = isWithdrawn ? frozen.length : boundary;
    const live = this.live;
    if (!live) return;

    let first = boundary;
    let last = tokens.length;
    while (first < last && WORD_SEPARATOR.test(tokens[first])) first++;
    while (last > first && WORD_SEPARATOR.test(tokens[last - 1])) last--;
    // The first word that starts past the committed text, and every one after it, may still change
    let offset = 0;
    let tentativeFrom = last;
    for (const [index, token] of tokens.entries()) {
      if (index >= first && offset >= stableLength) {
        tentativeFrom = index;
        break;
      }
      offset += token.length;
    }
    this.updateWords(live, tokens.slice(first, last), now);
    live.words.forEach((word, index) => {
      word.isTentative = first + index >= tentativeFrom;
    });
  }

  /** The user changed the field's text to `text`, and the selection to `selection` */
  edit(text: string, selection: DictationSelection, now: number) {
    const before = this.layout(now);
    const shortest = Math.min(before.text.length, text.length);
    // The change ends where the caret is after it, which tells repeated text apart: deleting the first "one " of
    // "one one" leaves the caret before the second
    const suffixLimit = Math.min(shortest, text.length - Math.min(Math.max(selection.end, 0), text.length));
    let suffix = 0;
    while (
      suffix < suffixLimit
      && before.text[before.text.length - 1 - suffix] === text[text.length - 1 - suffix]
    ) suffix++;
    let start = 0;
    while (start < shortest - suffix && before.text[start] === text[start]) start++;
    const end = before.text.length - suffix;
    const inserted = text.slice(start, text.length - suffix);

    // An edit inside dictated text makes the words it changes the user's, as does a word typed on at its edge
    let pieces: Piece[] = [];
    const takenSplitIds = new Set<number>();
    for (const [index, piece] of this.pieces.entries()) {
      const span = before.spans.get(piece)!;
      const isInside = start === end
        ? (start > span.start && start < span.end) || continuesWord(span, start, inserted)
        : start < span.end && end > span.start;
      if (piece.kind !== 'dictated' || !isInside) {
        pieces.push(piece);
        continue;
      }
      if (piece === this.live) this.freezeLive();
      pieces.push(...this.takeEditedWords(piece, start - span.start, end - span.start, {
        previous: inserted ? inserted.at(-1) : before.text[start - 1],
        next: inserted ? inserted[0] : before.text[end],
      }, {
        before: getTypedText(pieces),
        after: getTypedText(this.pieces.slice(index + 1)),
      }, takenSplitIds, now));
    }
    // The other part of a word the caret split goes with the part the user edited
    if (takenSplitIds.size) {
      pieces = pieces.flatMap((piece) => (
        piece.kind === 'dictated' ? takeSplitParts(piece, takenSplitIds, now) : [piece]
      ));
    }
    this.pieces = pieces;
    this.pieces = applyEdit(this.pieces, this.layout(now), start, end, inserted);
    this.select(selection, now);
  }

  /**
   * The user moved the caret: what the recording hears next goes there, and what it heard before stays where it is.
   * While text is selected, the recording goes on where it was.
   */
  select(selection: DictationSelection, now: number) {
    const { text, spans } = this.layout(now);
    const start = Math.min(selection.start, text.length);
    const end = Math.min(selection.end, text.length);
    const isCaret = start === end;
    const liveEnd = this.live ? spans.get(this.live)!.end : undefined;
    if (this.live && (!isCaret || end === liveEnd)) {
      this.selectionStart = isCaret ? { piece: this.live, offset: 0, isLiveEnd: true } : this.locate(start, now);
      this.selectionEnd = isCaret ? this.selectionStart : this.locate(end, now);
      return;
    }

    if (this.live) {
      const previous = this.live;
      if (!previous.words.length) this.pieces = this.pieces.filter((piece) => piece !== previous);
      this.freezeLive();
    }
    const live: DictatedPiece = { kind: 'dictated', words: [] };
    this.insertAt(this.locate(end, now), live, now);
    this.live = live;
    this.selectionEnd = { piece: live, offset: 0, isLiveEnd: true };
    this.selectionStart = isCaret ? this.selectionEnd : this.locate(start, now);
  }

  /** The text without what the dictation brought, as cancelling leaves it */
  getTypedText() {
    return getTypedText(this.pieces);
  }

  /** Whether characters still come in after `now` */
  isMoving(now: number) {
    return this.pieces.some((piece) => piece.kind === 'dictated' && piece.words.some((word) => (
      word.characters.some(({ dueAt }) => dueAt > now)
    )));
  }

  /** When the last character that has come or will come settles, `settleMs` after it came */
  getSettledAt(settleMs: number) {
    let last = -Infinity;
    for (const piece of this.pieces) {
      if (piece.kind !== 'dictated') continue;
      for (const word of piece.words) {
        for (const { dueAt } of word.characters) last = Math.max(last, dueAt + settleMs);
      }
    }
    return last;
  }

  /** The field's text at `now`, with the dictated characters that show then and the selection */
  view(now: number): DictationTextView {
    const { text, spans } = this.layout(now);
    const parts: DictationTextPart[] = [];
    for (const piece of this.pieces) {
      const span = spans.get(piece)!;
      if (!span.text) continue;
      if (piece.kind === 'typed') {
        parts.push({ text: piece.text });
        continue;
      }
      if (piece.leading) parts.push({ text: piece.leading });
      parts.push({
        characters: piece.words.flatMap(({ characters, isTentative }) => characters
          .filter(({ dueAt }) => dueAt <= now)
          .map((character) => (isTentative ? { ...character, isTentative } : character))),
      });
      if (piece.trailing) parts.push({ text: piece.trailing });
    }

    return {
      text,
      parts,
      selection: { start: this.resolve(this.selectionStart, spans), end: this.resolve(this.selectionEnd, spans) },
    };
  }

  // Puts `inserted` at `offset` in `piece`'s text, which may be anywhere, inside a word too. A dictated piece splits
  // there, and the spaces that kept it apart from the text around it become its characters, which the halves share.
  private insertAt({ piece, offset }: Locator, inserted: DictatedPiece, now: number) {
    this.pieces = this.pieces.flatMap((current): Piece[] => {
      if (current !== piece) return [current];
      if (current.kind === 'typed') {
        return [
          { kind: 'typed', text: current.text.slice(0, offset) },
          inserted,
          { kind: 'typed', text: current.text.slice(offset) },
        ];
      }

      const shown = getShownCharacters(current, now);
      if (!shown.length || offset <= 0) return [inserted, current];
      const toCharacters = (separator = '') => segmentGraphemes(separator).map((text) => ({
        text, key: this.nextKey++, dueAt: -Infinity,
      }));
      const characters = [
        ...toCharacters(current.leading),
        ...current.words.flatMap((word) => word.characters),
        ...toCharacters(current.trailing),
      ];
      // The split goes after the characters that show up to `offset`, with any still to come among them
      let length = 0;
      let index = characters.findIndex((character) => {
        if (length >= offset) return true;
        if (character.dueAt <= now) length += character.text.length;
        return false;
      });
      if (index < 0) index = characters.length;
      if (index >= characters.length) return [current, inserted];
      const splitIds = new Map(current.words.flatMap((word) => (
        word.characters.map(({ key }): [number, number | undefined] => [key, word.splitId])
      )));
      const before = groupWords(characters.slice(0, index), splitIds);
      const after = groupWords(characters.slice(index), splitIds);
      // A word the caret splits stays one word, which an edit to either part takes whole
      const head = before.at(-1);
      const tail = after[0];
      if (head && tail && !isSpace(head.token) && !isSpace(tail.token) && !isUnspaced(head.token)
        && !isUnspaced(tail.token)) {
        const splitId = head.splitId ?? tail.splitId ?? this.nextKey++;
        head.splitId = splitId;
        tail.splitId = splitId;
      }
      return [
        { kind: 'dictated', words: before, leading: '', trailing: '' },
        inserted,
        { kind: 'dictated', words: after, leading: '', trailing: '' },
      ];
    });
  }

  // The words of a dictated piece that an edit from `start` to `end` in its text changes become the user's, as do
  // those it reaches at their end or start where it joins them with the `edge` characters around it once made, or
  // carries them on; the rest stays the dictation's, to go if it is cancelled. The space before those words goes with
  // them where the user's text before would otherwise run into them, and the space after them where the user's text
  // after would.
  private takeEditedWords(
    piece: DictatedPiece,
    start: number,
    end: number,
    edge: { previous?: string; next?: string },
    kept: { before: string; after: string },
    takenSplitIds: Set<number>,
    now: number,
  ): Piece[] {
    const toSeparator = (separator = ''): Word[] => (separator ? [{
      token: separator,
      characters: segmentGraphemes(separator).map((text) => ({ text, key: this.nextKey++, dueAt: -Infinity })),
    }] : []);
    const words = [...toSeparator(piece.leading), ...piece.words, ...toSeparator(piece.trailing)];
    let offset = 0;
    const shownWords = words.map(({ characters }) => {
      const text = characters.filter(({ dueAt }) => dueAt <= now).map((character) => character.text).join('');
      const range = { start: offset, end: offset + text.length, text };
      offset += text.length;
      return range;
    });
    const isTouched = (word: { start: number; end: number; text: string }) => {
      if (!word.text) return false;
      const isOverlapped = start === end
        ? word.start < start && start < word.end
        : word.start < end && word.end > start;
      if (isOverlapped || isSpace(word.text)) return isOverlapped;
      if (isUnspaced(word.text)) return false;
      return (word.end === start && isWordCharacter(edge.next) && !isUnspaced(edge.next))
        || (word.start === end && isWordCharacter(edge.previous) && !isUnspacedEnd(edge.previous));
    };
    const toDictated = (part: Word[]): Piece[] => (part.some(({ characters }) => characters.length)
      ? [{ kind: 'dictated', words: part, leading: '', trailing: '' }]
      : []);
    let first = shownWords.findIndex(isTouched);
    if (first < 0) {
      // A space or a mark typed between heard words changes none of them: it goes between them as the user's
      const index = shownWords.filter((word) => word.text && word.end <= start).length;
      return [...toDictated(words.slice(0, index)), { kind: 'typed', text: '' }, ...toDictated(words.slice(index))];
    }
    let last = first;
    shownWords.forEach((word, index) => {
      if (isTouched(word)) last = index;
    });
    if (first > 0 && isSpace(shownWords[first - 1].text) && /\S$/u.test(kept.before)) first--;
    const following = kept.after[0];
    if (last < words.length - 1 && isSpace(shownWords[last + 1].text) && following
      && !CLOSING_PUNCTUATION.test(following)) {
      last++;
    }

    for (const { splitId } of words.slice(first, last + 1)) {
      if (splitId !== undefined) takenSplitIds.add(splitId);
    }
    return [
      ...toDictated(words.slice(0, first)),
      { kind: 'typed', text: shownWords.slice(first, last + 1).map(({ text }) => text).join('') },
      ...toDictated(words.slice(last + 1)),
    ];
  }

  // The words the user moved on from are no longer revised
  private freezeLive() {
    this.live?.words.forEach((word) => {
      word.isTentative = false;
    });
    this.live = undefined;
    this.frozenCount = this.transcript.length;
  }

  // Words the transcript keeps keep their characters. Where it hears words differently, the letters the old and new
  // words share stay, the other old ones go at once, and the new ones come in one after another, so a correction shows
  // only in the letters it changes: "muc" becoming "much" or "здесь." becoming "здесь," brings in one letter.
  private updateWords(piece: DictatedPiece, heard: string[], now: number) {
    type Block = { kept: Word } | { removed: DictationCharacter[]; inserted: string[][]; matches: number[] };
    const blocks: Block[] = [];
    let removed: DictationCharacter[] = [];
    let inserted: string[][] = [];
    let addedCount = 0;
    const closeBlock = () => {
      if (inserted.length) {
        const matches = matchCharacters(removed.map(({ text }) => text), inserted.flat());
        addedCount += matches.filter((match) => match < 0).length;
        blocks.push({ removed, inserted, matches });
      }
      removed = [];
      inserted = [];
    };
    let oldIndex = 0;
    for (const { kind, token } of diffTokens(piece.words.map((word) => word.token), heard)) {
      if (kind === 'keep') {
        closeBlock();
        blocks.push({ kept: piece.words[oldIndex++] });
      } else if (kind === 'delete') {
        removed.push(...piece.words[oldIndex++].characters);
      } else {
        inserted.push(segmentGraphemes(token));
      }
    }
    closeBlock();

    const step = this.isInstant ? 0 : addedCount > 1
      ? Math.min(DICTATION_CHARACTER_STEP_MS, DICTATION_BATCH_MAX_MS / (addedCount - 1))
      : DICTATION_CHARACTER_STEP_MS;
    let nextDueAt = now;
    piece.words = blocks.flatMap((block) => {
      if ('kept' in block) return [block.kept];
      let index = 0;
      return block.inserted.map((texts) => ({
        token: texts.join(''),
        characters: texts.map((text) => {
          const match = block.matches[index++];
          if (match >= 0) return block.removed[match];
          const character = { text, key: this.nextKey++, dueAt: nextDueAt };
          nextDueAt += step;
          return character;
        }),
      }));
    });
  }

  private layout(now: number): Layout {
    const spans: Layout['spans'] = new Map();
    let text = '';
    for (const [index, piece] of this.pieces.entries()) {
      if (piece.kind === 'typed') {
        spans.set(piece, { start: text.length, end: text.length + piece.text.length, text: piece.text });
        text += piece.text;
        continue;
      }
      const shown = getShownCharacters(piece, now).map((character) => character.text).join('');
      if (!shown) {
        spans.set(piece, { start: text.length, end: text.length, text: '' });
        continue;
      }
      if (piece.leading === undefined) {
        const previous = text.at(-1);
        const next = getTextAfter(this.pieces, index, now)[0];
        // No space keeps it apart from text in a script written without spaces
        piece.leading = previous && !WORD_SEPARATOR.test(previous) && !isUnspaced(previous) && !isUnspaced(shown)
          ? ' '
          : '';
        piece.trailing = next && !CLOSING_PUNCTUATION.test(next) && !isUnspaced(next) && !isUnspacedEnd(shown)
          ? ' '
          : '';
      }
      const pieceText = `${piece.leading}${shown}${piece.trailing}`;
      spans.set(piece, { start: text.length, end: text.length + pieceText.length, text: pieceText });
      text += pieceText;
    }
    return { text, spans };
  }

  private locate(position: number, now: number): Locator {
    const { spans } = this.layout(now);
    let fallback: Locator | undefined;
    for (const piece of this.pieces) {
      const span = spans.get(piece)!;
      if (position < span.start || position > span.end) continue;
      // A place between two pieces belongs to the typed one, where typing goes
      if (piece.kind === 'typed') return { piece, offset: position - span.start };
      fallback ??= { piece, offset: position - span.start };
    }
    return fallback ?? { piece: this.pieces.at(-1)!, offset: spans.get(this.pieces.at(-1)!)!.text.length };
  }

  private resolve(locator: Locator, spans: Layout['spans']) {
    const span = spans.get(locator.piece);
    if (!span) return spans.get(this.pieces.at(-1)!)!.end;
    // The caret at the end of the piece the recording speaks into stays at its end
    if (locator.isLiveEnd) return span.end;
    return span.start + Math.min(locator.offset, span.text.length);
  }
}

// Letters or digits typed right at the end of dictated text that ends in one, as "s" after "cat", or at its start,
// carry on its word rather than start one. In a script written without spaces each character is a word of its own.
function continuesWord(span: { start: number; end: number; text: string }, position: number, inserted: string) {
  return (position === span.end && joinsWord(span.text.at(-1), inserted[0]))
    || (position === span.start && joinsWord(inserted.at(-1), span.text[0]));
}

function joinsWord(previous?: string, next?: string) {
  return isWordCharacter(previous) && isWordCharacter(next) && !isUnspacedEnd(previous) && !isUnspaced(next);
}

// Whether `text` starts with a character of a script written without spaces
function isUnspaced(text?: string) {
  return Boolean(text && UNSPACED_START.test(text));
}

// Whether `text` ends with a character of a script written without spaces, or with a mark of one
function isUnspacedEnd(text?: string) {
  return Boolean(text && UNSPACED_END.test(text));
}

function isWordCharacter(character?: string) {
  return Boolean(character && /[\p{L}\p{N}\p{M}]/u.test(character));
}

function getTypedText(pieces: Piece[]) {
  return pieces.map((piece) => (piece.kind === 'typed' ? piece.text : '')).join('');
}

function isSpace(text: string) {
  return /^\s+$/u.test(text);
}

function getShownCharacters(piece: DictatedPiece, now: number) {
  return piece.words.flatMap(({ characters }) => characters).filter(({ dueAt }) => dueAt <= now);
}

function getTextAfter(pieces: Piece[], index: number, now: number) {
  for (const piece of pieces.slice(index + 1)) {
    if (piece.kind === 'typed') {
      if (piece.text) return piece.text;
      continue;
    }
    const shown = getShownCharacters(piece, now);
    if (shown.length) return `${piece.leading ?? ''}${shown[0].text}`;
  }
  return '';
}

// Replaces the text from `start` to `end` with `inserted`, in typed pieces only: the edit has made the dictated words
// it reaches typed, and an edit at the edge of dictated text goes into the typed text beside it
function applyEdit(pieces: Piece[], { spans }: Layout, start: number, end: number, inserted: string) {
  const result: Piece[] = [];
  let isInserted = false;
  for (const piece of pieces) {
    const span = spans.get(piece)!;
    if (piece.kind === 'dictated') {
      if (!isInserted && start === span.start && span.start === span.end && result.at(-1)?.kind !== 'typed') {
        result.push({ kind: 'typed', text: inserted });
        isInserted = true;
      }
      result.push(piece);
      continue;
    }
    const from = Math.max(start, span.start) - span.start;
    const to = Math.min(end, span.end) - span.start;
    const isTouched = start <= span.end && end >= span.start;
    let text = piece.text;
    if (isTouched) {
      text = text.slice(0, Math.max(0, from)) + (isInserted ? '' : inserted) + text.slice(Math.max(0, to, from));
      isInserted = true;
    }
    const last = result.at(-1);
    if (last?.kind === 'typed') {
      last.text += text;
    } else {
      result.push({ kind: 'typed', text });
    }
  }
  return result;
}

// A piece's characters as its words and the spaces between them, as `tokenize` has them, which an edit takes one by
// one, each word keeping the `splitIds` of its characters' word. The recording no longer rewrites a piece the user
// has split.
function groupWords(characters: DictationCharacter[], splitIds: Map<number, number | undefined>): Word[] {
  const words: Word[] = [];
  for (const character of characters) {
    const last = words.at(-1);
    if (last && isSpace(last.token) === isSpace(character.text) && !isUnspaced(last.token)
      && !isUnspaced(character.text)) {
      last.token += character.text;
      last.characters.push(character);
    } else {
      words.push({ token: character.text, characters: [character], splitId: splitIds.get(character.key) });
    }
  }
  return words;
}

// The parts of a dictated piece that belong to a word the user edited another part of, with `splitIds`, become the
// user's typed text, and the rest stays the dictation's
function takeSplitParts(piece: DictatedPiece, splitIds: Set<number>, now: number): Piece[] {
  if (!piece.words.some(({ splitId }) => splitId !== undefined && splitIds.has(splitId))) return [piece];
  const result: Piece[] = [];
  for (const [index, word] of piece.words.entries()) {
    const last = result.at(-1);
    if (word.splitId !== undefined && splitIds.has(word.splitId)) {
      const text = word.characters.filter(({ dueAt }) => dueAt <= now).map((character) => character.text).join('');
      if (last?.kind === 'typed') last.text += text;
      else result.push({ kind: 'typed', text });
    } else if (last?.kind === 'dictated') {
      last.words.push(word);
    } else {
      result.push({
        kind: 'dictated', words: [word], leading: index ? '' : piece.leading, trailing: '',
      });
    }
  }
  const last = result.at(-1);
  if (last?.kind === 'dictated') last.trailing = piece.trailing;
  return result;
}

// The longest common subsequence of two runs of letters, as the index in `before` of each letter of `after` that
// stays, or -1 for one that comes in
function matchCharacters(before: string[], after: string[]) {
  const matches = after.map(() => -1);
  if (!before.length) return matches;
  const lengths = Array.from({ length: before.length + 1 }, () => new Array<number>(after.length + 1).fill(0));
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      lengths[i][j] = before[i] === after[j]
        ? lengths[i + 1][j + 1] + 1
        : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      matches[j++] = i++;
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return matches;
}

// Words and the spaces between them. A character of a script written without spaces is a word of its own, so that
// what recognition hears on after the user's words in such a script still comes in
function tokenize(text: string) {
  return (text.match(/\S+|\s+/gu) ?? []).flatMap((token) => (UNSPACED.test(token) ? splitUnspaced(token) : [token]));
}

function splitUnspaced(token: string) {
  const words: string[] = [];
  for (const character of segmentGraphemes(token)) {
    const last = words.at(-1);
    if (last !== undefined && !isUnspaced(last) && !isUnspaced(character)) {
      words[words.length - 1] = last + character;
    } else {
      words.push(character);
    }
  }
  return words;
}

// Where the live text starts in the `after` tokens, given the operations from the `before` tokens: the tokens before
// `frozenCount` in `before` are the user's, and what recognition hears in their place stays as the user has it
function findFrozenBoundary(operations: TokenOperation[], frozenCount: number) {
  let oldIndex = 0;
  let newIndex = 0;
  let index = 0;
  while (index < operations.length) {
    if (operations[index].kind === 'keep') {
      if (oldIndex >= frozenCount) break;
      oldIndex++;
      newIndex++;
      index++;
      continue;
    }
    if (oldIndex >= frozenCount) break;

    // The words recognition took back and those it heard in their place, with the spaces it kept among them, as a
    // space kept between "May" and "Wallet" heard as "MyWallet please"
    const removed: string[] = [];
    const heard: string[] = [];
    while (index < operations.length && (operations[index].kind !== 'keep' || isSpace(operations[index].token))) {
      const { kind, token } = operations[index++];
      if (kind !== 'insert') removed.push(token);
      if (kind !== 'delete') heard.push(token);
    }
    const frozenRemovedCount = frozenCount - oldIndex;
    oldIndex += removed.length;
    if (oldIndex < frozenCount) {
      newIndex += heard.length;
      continue;
    }
    return newIndex + countUsersTokens(removed.slice(0, frozenRemovedCount), removed.slice(frozenRemovedCount), heard);
  }
  return newIndex;
}

// How many of the `heard` tokens are the user's, heard in place of the user's `usersTokens` and of `liveTokens` after
// them: those up to the last word that keeps at least half its letters from the user's tokens and none from a live
// one, so that "MyWallet" heard for the user's "May Wallet" is theirs, and "please" after it is not. Where the first
// word keeps fewer, as "two three" heard for the user's "one", the heard tokens take the place of the user's one for
// one, unless that word keeps a live one's letters.
function countUsersTokens(usersTokens: string[], liveTokens: string[], heard: string[]) {
  const usersLetters = usersTokens.flatMap((token) => segmentGraphemes(token));
  const heardLetters = heard.map((token) => segmentGraphemes(token));
  const matches = matchCharacters(
    [...usersLetters, ...liveTokens.flatMap((token) => segmentGraphemes(token))],
    heardLetters.flat(),
  );
  let count = 0;
  let offset = 0;
  for (const [index, letters] of heardLetters.entries()) {
    const kept = matches.slice(offset, offset + letters.length).filter((match) => match >= 0);
    offset += letters.length;
    if (isSpace(heard[index])) continue;
    const usersKept = kept.filter((match) => match < usersLetters.length).length;
    const keepsLive = usersKept < kept.length;
    if (!usersKept || usersKept * 2 < letters.length || keepsLive) {
      if (!count && !keepsLive) return Math.min(usersTokens.length, heard.length);
      break;
    }
    count = index + 1;
  }
  return count;
}

/** The longest common subsequence of two token lists, as the operations that turn `before` into `after` */
export function diffTokens(before: string[], after: string[]): TokenOperation[] {
  const lengths = Array.from({ length: before.length + 1 }, () => new Array<number>(after.length + 1).fill(0));
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      lengths[i][j] = before[i] === after[j]
        ? lengths[i + 1][j + 1] + 1
        : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }

  const operations: TokenOperation[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      operations.push({ kind: 'keep', token: before[i++] });
      j++;
    } else if (j >= after.length || (i < before.length && lengths[i + 1][j] >= lengths[i][j + 1])) {
      // A word heard differently goes before the one that takes its place
      operations.push({ kind: 'delete', token: before[i++] });
    } else {
      operations.push({ kind: 'insert', token: after[j++] });
    }
  }
  return operations;
}
