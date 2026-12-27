import compareCodePoints from '../compareCodePoints';
import { unique } from '../iteratees';
import { onIdle } from '../schedulers';

export type SearchFieldKind =
  | 'identifier'
  | 'address'
  | 'domain'
  | 'symbol'
  | 'title'
  | 'alias'
  // As strong as an alias, but not a name of the document itself, such as the network of a token
  | 'label'
  | 'url'
  | 'keyword'
  | 'description';

export interface SearchField {
  kind: SearchFieldKind;
  value: string;
  /** Lets an `identifier`, `address` or `domain` field also match a query it contains, starting from this length */
  minSubstringLength?: number;
  /** Lets a `domain` field also match by its words, as ordinary text does */
  isText?: boolean;
}

export type SearchFieldValue = [value: string | undefined, kind: SearchFieldKind];

export interface SearchDocument<T> {
  /** The last tie-break compares it by code points */
  id: string;
  /** Normalized field values are cached by this array, so keep the same array between searches */
  fields: SearchField[];
  /** A long unbroken query also finds the document by its title or the start of the title */
  isFoundByLongTitle?: boolean;
  payload: T;
}

/**
 * The place of a document among equally relevant ones. Each list is compared from its start, the first difference
 * decides, and higher numbers go first. The lists of all documents of one search have the same length.
 */
export interface DocumentRank {
  /** Compared before the kind of the match */
  preferences: readonly number[];
  /** Compared after the kind of the match */
  priorities: readonly number[];
}

/** The match that a document is ranked by */
export interface SearchMatch {
  kind: MatchKind;
  fieldKind: SearchFieldKind;
}

export interface SearchHit<T, Rank = DocumentRank> {
  document: SearchDocument<T>;
  rank: Rank;
  matchKind: MatchKind;
  fieldKind: SearchFieldKind;
  group: RelevanceGroup;
  matchedTermCount: number;
  wordMatchCount: number;
  /** Every query word matches a whole word or a word prefix. Phrase and identifier matches cover every word. */
  isEveryWordMatched: boolean;
}

// Ranking weights in this file are only compared with each other, so only their order matters.
// Equal weights, such as `symbol` and `title` in `FIELD_PRIORITY`, rank as ties.
export enum MatchKind {
  Fuzzy = 100,
  Substring = 200,
  WordPrefix = 300,
  ExactWord = 400,
  PhrasePrefix = 500,
  ExactPhrase = 600,
  ExactIdentifier = 700,
}

export enum RelevanceGroup {
  Weak,
  Partial,
  Term,
  Phrase,
  ExactName,
  ExactIdentifier,
}

interface NormalizedText {
  phrases: string[];
  /** Each term lists its spellings: the original one and, for Cyrillic text, the transliterated one */
  terms: string[][];
}

interface NormalizedValue {
  text: NormalizedText;
  identifier: string;
}

interface PreparedField extends NormalizedValue {
  kind: SearchFieldKind;
  minSubstringLength?: number;
}

interface SearchQuery extends NormalizedValue {
  identifierLength: number;
  isMultiword: boolean;
  isLongIdentifier: boolean;
}

interface FieldsMatch {
  match: SearchMatch;
  matchedTermCount: number;
  wordMatchCount: number;
}

const FIELD_PRIORITY: Record<SearchFieldKind, number> = {
  identifier: 900,
  address: 850,
  domain: 800,
  symbol: 700,
  title: 700,
  alias: 500,
  label: 500,
  url: 400,
  keyword: 300,
  description: 100,
};
const EXACT_FIELD_KINDS = new Set<SearchFieldKind>(['identifier', 'address', 'domain']);
const WEAK_FIELD_KINDS = new Set<SearchFieldKind>(['keyword', 'description']);

const EMPTY_TEXT: NormalizedText = { phrases: [], terms: [] };
const EXACT_FIELDS_MATCH: FieldsMatch = {
  match: { kind: MatchKind.ExactIdentifier, fieldKind: 'identifier' }, matchedTermCount: 1, wordMatchCount: 1,
};

// The lengths count code points
const MIN_SUBSTRING_LENGTH = 2;
const MIN_FUZZY_LENGTH = 4;
const LONG_IDENTIFIER_QUERY_MIN_LENGTH = 24;
const NORMALIZED_VALUE_CACHE_MAX_SIZE = 20_000;
// A character outside the basic plane takes two UTF-16 units
const MAX_CHARACTER_UNITS = 2;
const IDLE_PREPARATION_SLICE_MS = 4;

const COMBINING_MARK_REGEX = /\p{Mn}/gu;
const NON_WORD_REGEX = /[^\p{L}\p{M}\p{N}]+/u;
const NON_ASCII_REGEX = /\P{ASCII}/u;
const SURROGATE_REGEX = /[\uD800-\uDFFF]/;
const WHITESPACE_REGEX = /\s+/;
const CYRILLIC_REGEX = /[а-яёєіїґў]/g;
// Tether writes the T of its tickers with the tugrik sign (`USD₮`), which is not a letter, while users type a T
const TUGRIK_SIGN_REGEX = /₮/g;

// Only Cyrillic is transliterated: JS has no ICU transliterator for other scripts
const CYRILLIC_TO_LATIN: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'e',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'kh',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'shch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
  ґ: 'g',
  є: 'ye',
  і: 'i',
  ї: 'yi',
  ў: 'u',
};

const STOP_WORDS = new Set([
  'a', 'an', 'are', 'as', 'at', 'be', 'by', 'can', 'could', 'do', 'does',
  'for', 'from', 'how', 'i', 'in', 'is', 'it', 'of', 'on', 'or', 'the',
  'to', 'was', 'were', 'what', 'when', 'where', 'which', 'who', 'why', 'with',
  'а', 'в', 'во', 'для', 'и', 'из', 'как', 'какие', 'какой', 'когда',
  'кто', 'ли', 'на', 'о', 'об', 'от', 'по', 'почему', 'с', 'со',
  'такое', 'у', 'что', 'это',
].map(normalizeIdentifier));

// Data updates, such as token price updates, replace documents but repeat their field values, so each value is
// normalized once. The values of documents gone since pile up, so each cache starts over once it is full.
const normalizedTextCache = new Map<string, NormalizedText>();
const normalizedIdentifierCache = new Map<string, string>();
const preparedFieldsCache = new WeakMap<SearchField[], PreparedField[]>();

export function searchDocuments<T, Rank extends DocumentRank>(
  documents: SearchDocument<T>[],
  query: string,
  getRank: (document: SearchDocument<T>, match: SearchMatch) => Rank,
): SearchHit<T, Rank>[] {
  const searchQuery = prepareQuery(query);
  const termCount = searchQuery.text.terms.length;
  if (!termCount) return [];

  const hits: SearchHit<T, Rank>[] = [];

  for (const document of documents) {
    const fieldsMatch = matchDocument(document, searchQuery);
    if (fieldsMatch) hits.push(buildHit(document, getRank, fieldsMatch, termCount));
  }

  return hits.sort((a, b) => compareSearchHits(b, a));
}

export function rankExactDocuments<T, Rank extends DocumentRank>(
  documents: SearchDocument<T>[],
  getRank: (document: SearchDocument<T>, match: SearchMatch) => Rank,
): SearchHit<T, Rank>[] {
  return documents
    .map((document) => buildHit(document, getRank, EXACT_FIELDS_MATCH, EXACT_FIELDS_MATCH.wordMatchCount))
    .sort((a, b) => compareSearchHits(b, a));
}

/**
 * Prepares the fields of the documents for search in idle time, a few milliseconds at a time, so a search that comes
 * later finds them prepared. Returns the function that stops it.
 */
export function prepareDocumentsWhenIdle(documents: SearchDocument<unknown>[]) {
  let index = 0;
  let isStopped = false;

  function prepareSlice() {
    if (isStopped) return;

    const endTime = performance.now() + IDLE_PREPARATION_SLICE_MS;
    while (index < documents.length && performance.now() < endTime) {
      getPreparedFields(documents[index++].fields);
    }

    if (index < documents.length) requestIdleSlice(prepareSlice);
  }

  requestIdleSlice(prepareSlice);

  return () => {
    isStopped = true;
  };
}

// Without `requestIdleCallback`, as in Safari, `onIdle` runs the callback in a microtask, and every slice would run
// in one go. A timeout lets the browser render and handle input between the slices.
function requestIdleSlice(callback: NoneToVoidFunction) {
  if (!self.requestIdleCallback) {
    setTimeout(callback);
    return;
  }

  onIdle(callback);
}

/** Returns a positive number when `a` ranks above `b` */
function compareSearchHits(a: SearchHit<unknown>, b: SearchHit<unknown>) {
  return a.group - b.group
    || a.wordMatchCount - b.wordMatchCount
    || a.matchedTermCount - b.matchedTermCount
    || compareNumbers(a.rank.preferences, b.rank.preferences)
    || a.matchKind - b.matchKind
    || compareNumbers(a.rank.priorities, b.rank.priorities)
    || FIELD_PRIORITY[a.fieldKind] - FIELD_PRIORITY[b.fieldKind]
    || compareCodePoints(b.document.id, a.document.id);
}

function compareNumbers(a: readonly number[], b: readonly number[]) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }

  return 0;
}

/** Leaves out the empty values and those that a field at least as strong already holds, also among `knownFields` */
export function buildSearchFields(values: SearchFieldValue[], knownFields: SearchField[] = []) {
  const fields: SearchField[] = [];
  for (const [value, kind] of values) {
    if (!value) continue;

    const isRepeated = [knownFields, fields].some((list) => list.some((field) => getIsRepeated(field, value, kind)));
    if (!isRepeated) fields.push({ kind, value });
  }

  return fields;
}

function getIsRepeated(field: SearchField, value: string, kind: SearchFieldKind) {
  return field.value === value
    && EXACT_FIELD_KINDS.has(field.kind) === EXACT_FIELD_KINDS.has(kind)
    && FIELD_PRIORITY[field.kind] >= FIELD_PRIORITY[kind];
}

function prepareQuery(query: string): SearchQuery {
  const identifier = normalizeIdentifier(query);

  return {
    text: normalizeText(query),
    identifier,
    identifierLength: getLength(identifier),
    isMultiword: getIsMultiwordQuery(query),
    isLongIdentifier: getIsLongIdentifierQuery(query),
  };
}

/** Whether the query holds several words separated by whitespace, which makes stop words weaker */
export function getIsMultiwordQuery(query: string) {
  return query.split(WHITESPACE_REGEX).filter(getHasWords).length > 1;
}

/** Whether the text holds a letter or a digit, which a search by words needs */
export function getHasWords(text: string) {
  return normalizeText(text).terms.length > 0;
}

/** Whether the texts are the same words in any of their spellings */
export function getAreSameTexts(a: string, b: string) {
  const { phrases } = getNormalizedText(b);

  return getNormalizedText(a).phrases.some((phrase) => phrases.includes(phrase));
}

/** Long unbroken input is an address or another identifier, so word fragments must not match it */
export function getIsLongIdentifierQuery(query: string) {
  const trimmedQuery = query.trim();

  return !WHITESPACE_REGEX.test(trimmedQuery) && getLength(trimmedQuery) >= LONG_IDENTIFIER_QUERY_MIN_LENGTH;
}

function getPreparedFields(fields: SearchField[]) {
  let preparedFields = preparedFieldsCache.get(fields);
  if (!preparedFields) {
    preparedFields = prepareFields(fields);
    preparedFieldsCache.set(fields, preparedFields);
  }

  return preparedFields;
}

function prepareFields(fields: SearchField[]) {
  const preparedFields: PreparedField[] = [];
  for (const { kind, value, minSubstringLength, isText } of fields) {
    const trimmedValue = value.trim();
    if (!trimmedValue) continue;

    const isExact = EXACT_FIELD_KINDS.has(kind);
    preparedFields.push({
      kind,
      minSubstringLength,
      identifier: isExact ? getNormalizedIdentifier(trimmedValue) : '',
      text: isExact && !isText ? EMPTY_TEXT : getNormalizedText(trimmedValue),
    });
  }

  return preparedFields;
}

function buildHit<T, Rank extends DocumentRank>(
  document: SearchDocument<T>,
  getRank: (document: SearchDocument<T>, match: SearchMatch) => Rank,
  { match, matchedTermCount, wordMatchCount }: FieldsMatch,
  termCount: number,
): SearchHit<T, Rank> {
  return {
    document,
    rank: getRank(document, match),
    matchKind: match.kind,
    fieldKind: match.fieldKind,
    group: getRelevanceGroup(match),
    matchedTermCount,
    wordMatchCount,
    isEveryWordMatched: wordMatchCount === termCount,
  };
}

function matchDocument(
  { fields, isFoundByLongTitle }: SearchDocument<unknown>,
  query: SearchQuery,
): FieldsMatch | undefined {
  const preparedFields = getPreparedFields(fields);
  const identifierMatch = findIdentifierMatch(preparedFields, query);
  if (identifierMatch) return buildWholeQueryMatch(identifierMatch, query);

  if (query.isLongIdentifier) {
    const titleMatch = isFoundByLongTitle
      ? findWholeQueryMatch(preparedFields.filter(({ kind }) => kind === 'title'), query)
      : undefined;

    return titleMatch && buildWholeQueryMatch(titleMatch, query);
  }

  const wholeQueryMatch = findWholeQueryMatch(preparedFields, query);
  if (wholeQueryMatch && getRelevanceGroup(wholeQueryMatch) >= RelevanceGroup.Phrase) {
    return buildWholeQueryMatch(wholeQueryMatch, query);
  }

  const termMatches: SearchMatch[] = [];
  let wordMatchCount = 0;
  let hasMeaningfulMatch = false;
  for (const term of query.text.terms) {
    const isStopWord = getIsStopWord(term, query);
    const termMatch = findTermMatch(term, preparedFields, isStopWord);
    if (!termMatch) continue;

    termMatches.push(termMatch.match);
    if (termMatch.hasWordMatch) wordMatchCount += 1;
    hasMeaningfulMatch ||= !isStopWord;
  }

  const strongestMatch = hasMeaningfulMatch ? termMatches.reduce(pickBetterCandidate) : undefined;
  // Keyword phrases and identifier fragments must not mask stronger word matches in names
  if (wholeQueryMatch && (!strongestMatch || compareCandidates(strongestMatch, wholeQueryMatch) < 0)) {
    return buildWholeQueryMatch(wholeQueryMatch, query);
  }
  if (!strongestMatch) return undefined;

  return { match: strongestMatch, matchedTermCount: termMatches.length, wordMatchCount };
}

function buildWholeQueryMatch(match: SearchMatch, query: SearchQuery): FieldsMatch {
  const termCount = query.text.terms.length;

  return {
    match,
    matchedTermCount: termCount,
    wordMatchCount: match.kind >= MatchKind.WordPrefix ? termCount : 0,
  };
}

function findIdentifierMatch(fields: PreparedField[], query: SearchQuery) {
  let best: SearchMatch | undefined;

  for (const { kind, identifier } of fields) {
    if (identifier && identifier === query.identifier) {
      best = pickBetterCandidate(best, { kind: MatchKind.ExactIdentifier, fieldKind: kind });
    }
  }

  return best;
}

function findWholeQueryMatch(fields: PreparedField[], query: SearchQuery) {
  let best: SearchMatch | undefined;
  for (const field of fields) {
    if (getIsIdentifierFragment(field, query)) {
      best = pickBetterCandidate(best, { kind: MatchKind.Substring, fieldKind: field.kind });
    }

    for (const queryPhrase of query.text.phrases) {
      for (const fieldPhrase of field.text.phrases) {
        if (!fieldPhrase.startsWith(queryPhrase)) continue;

        const kind = fieldPhrase === queryPhrase ? MatchKind.ExactPhrase : MatchKind.PhrasePrefix;
        best = pickBetterCandidate(best, { kind, fieldKind: field.kind });
      }
    }
  }

  return best;
}

function getIsIdentifierFragment({ identifier, minSubstringLength }: PreparedField, query: SearchQuery) {
  return minSubstringLength !== undefined
    && query.identifierLength >= minSubstringLength
    && identifier.includes(query.identifier);
}

function findTermMatch(term: string[], fields: PreparedField[], isExactWordRequired: boolean) {
  let best: SearchMatch | undefined;
  let hasWordMatch = false;
  for (const field of fields) {
    for (const querySpelling of term) {
      for (const fieldTerm of field.text.terms) {
        for (const fieldSpelling of fieldTerm) {
          const kind = getMatchKind(querySpelling, fieldSpelling, isExactWordRequired);
          if (!kind) continue;

          hasWordMatch ||= kind >= MatchKind.WordPrefix;
          best = pickBetterCandidate(best, { kind, fieldKind: field.kind });
        }
      }
    }
  }

  return best && { match: best, hasWordMatch };
}

function getMatchKind(query: string, candidate: string, isExactWordRequired: boolean) {
  if (candidate === query) return MatchKind.ExactWord;
  if (isExactWordRequired) return undefined;
  if (candidate.startsWith(query)) return MatchKind.WordPrefix;
  if (candidate.includes(query) && getLength(query) >= MIN_SUBSTRING_LENGTH) return MatchKind.Substring;

  return getIsOneEditAway(query, candidate) ? MatchKind.Fuzzy : undefined;
}

function getIsStopWord(term: string[], query: SearchQuery) {
  return query.isMultiword && STOP_WORDS.has(term[0]);
}

function pickBetterCandidate(best: SearchMatch | undefined, candidate: SearchMatch) {
  return !best || compareCandidates(candidate, best) > 0 ? candidate : best;
}

function compareCandidates(a: SearchMatch, b: SearchMatch) {
  return getRelevanceGroup(a) - getRelevanceGroup(b)
    || a.kind - b.kind
    || FIELD_PRIORITY[a.fieldKind] - FIELD_PRIORITY[b.fieldKind];
}

function getRelevanceGroup({ kind, fieldKind }: SearchMatch) {
  if (kind === MatchKind.ExactIdentifier) return RelevanceGroup.ExactIdentifier;
  if (WEAK_FIELD_KINDS.has(fieldKind)) return RelevanceGroup.Weak;

  switch (kind) {
    case MatchKind.ExactPhrase:
      return RelevanceGroup.ExactName;
    case MatchKind.PhrasePrefix:
      return RelevanceGroup.Phrase;
    case MatchKind.ExactWord:
    case MatchKind.WordPrefix:
      return RelevanceGroup.Term;
    default:
      return RelevanceGroup.Partial;
  }
}

/** One edit is a substitution, an insertion or a deletion of a character */
function getIsOneEditAway(left: string, right: string) {
  if (left.length < MIN_FUZZY_LENGTH || right.length < MIN_FUZZY_LENGTH) return false;
  if (Math.abs(left.length - right.length) > MAX_CHARACTER_UNITS) return false;

  return SURROGATE_REGEX.test(left) || SURROGATE_REGEX.test(right)
    ? getIsOneItemAway(Array.from(left), Array.from(right))
    : getIsOneItemAway(left, right);
}

function getIsOneItemAway(left: ArrayLike<string>, right: ArrayLike<string>) {
  const minLength = Math.min(left.length, right.length);
  const maxLength = Math.max(left.length, right.length);
  if (minLength < MIN_FUZZY_LENGTH || maxLength - minLength > 1) return false;

  let start = 0;
  while (start < minLength && left[start] === right[start]) start++;

  let end = 0;
  while (end < minLength - start && left[left.length - 1 - end] === right[right.length - 1 - end]) end++;

  return maxLength - start - end <= 1;
}

function getLength(value: string) {
  return SURROGATE_REGEX.test(value) ? Array.from(value).length : value.length;
}

function getNormalizedText(value: string) {
  let text = normalizedTextCache.get(value);
  if (!text) {
    text = normalizeText(value);
    if (normalizedTextCache.size >= NORMALIZED_VALUE_CACHE_MAX_SIZE) normalizedTextCache.clear();
    normalizedTextCache.set(value, text);
  }

  return text;
}

function getNormalizedIdentifier(value: string) {
  let identifier = normalizedIdentifierCache.get(value);
  if (identifier === undefined) {
    identifier = normalizeIdentifier(value);
    if (normalizedIdentifierCache.size >= NORMALIZED_VALUE_CACHE_MAX_SIZE) normalizedIdentifierCache.clear();
    normalizedIdentifierCache.set(value, identifier);
  }

  return identifier;
}

function normalizeText(value: string): NormalizedText {
  const text = NON_ASCII_REGEX.test(value)
    ? value.normalize('NFKC').replace(TUGRIK_SIGN_REGEX, 't').toLowerCase()
    : value.toLowerCase();

  const terms: string[][] = [];

  for (const word of text.split(NON_WORD_REGEX)) {
    const spellings = buildSpellings(word);
    if (spellings.length) terms.push(spellings);
  }

  if (!terms.length) return EMPTY_TEXT;

  const phrase = terms.map(([original]) => original).join(' ');
  const latinPhrase = terms.map(([original, latin = original]) => latin).join(' ');

  return { phrases: latinPhrase === phrase ? [phrase] : [phrase, latinPhrase], terms };
}

// The word comes with its diacritics, as `й` and `и` are transliterated differently and are one letter without them
function buildSpellings(word: string) {
  if (!NON_ASCII_REGEX.test(word)) return word ? [word] : [];

  const original = normalizeSearchText(word);
  const latin = normalizeSearchText(word.replace(CYRILLIC_REGEX, (char) => CYRILLIC_TO_LATIN[char]));

  return unique([original, latin].filter(Boolean));
}

function normalizeIdentifier(value: string) {
  return normalizeSearchText(value).trim();
}

/**
 * Lowercases the text and removes diacritics and character width differences. The tugrik sign becomes a T, and
 * everything else is kept.
 */
export function normalizeSearchText(value: string) {
  return value
    .normalize('NFKD')
    .replace(COMBINING_MARK_REGEX, '')
    .normalize('NFC')
    .replace(TUGRIK_SIGN_REGEX, 't')
    .toLowerCase();
}
