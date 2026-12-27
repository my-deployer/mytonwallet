import type { SearchResult } from '../../components/search/types';

type ResultKind = SearchResult['kind'];

const SEPARATOR = ':';

export function buildResultKey(kind: ResultKind, id: string) {
  return `${kind}${SEPARATOR}${id}`;
}

export function parseResultKey(key: string) {
  const index = key.indexOf(SEPARATOR);

  return { kind: key.slice(0, index) as ResultKind, id: key.slice(index + SEPARATOR.length) };
}
