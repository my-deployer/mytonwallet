import type { LangFn } from './langProvider';

// The blocks of Hebrew, Arabic and the scripts between them, with the presentation forms of both
const RTL_LETTER_REGEX = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

/**
 * Keeps an amount or a ticker in its own order inside a line. In a left-to-right language, only text with right-to-left
 * letters gets the marks.
 */
export function isolateLtr(lang: LangFn, text: string) {
  return lang.isRtl || RTL_LETTER_REGEX.test(text) ? `\u2066${text}\u2069` : text;
}

/** Joins the stops of a path, such as the tokens of a swap, to read from left to right in every language */
export function formatLtrPath(lang: LangFn, stops: string[]) {
  return isolateLtr(lang, stops.map((stop) => isolateLtr(lang, stop)).join(' → '));
}

/**
 * Keeps the two symbols of a translated "from → to" in this order. In a right-to-left language, one isolate spans both
 * symbols and what the translation puts between them, so it opens in the first one and closes in the second.
 */
export function isolateLtrPair(lang: LangFn, from: string, to: string) {
  const pair = { from: isolateLtr(lang, from), to: isolateLtr(lang, to) };
  return lang.isRtl ? { from: `\u2066${pair.from}`, to: `${pair.to}\u2069` } : pair;
}

export function isAscii(str: string) {
  for (let i = 0; i < str.length; i++) {
    if (str.charCodeAt(i) > 127) {
      return false;
    }
  }
  return true;
}

export function insertSubstring(str: string, start: number, newSubStr: string) {
  if (start < 0) {
    start = str.length - start;
  }
  return str.slice(0, start) + newSubStr + str.slice(start);
}

export function hexToString(hex: string): string {
  let result = '';
  for (let i = 0; i < hex.length; i += 2) {
    result += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  }

  return result;
}
