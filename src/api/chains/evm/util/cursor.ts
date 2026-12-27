import type { ZerionTransactionsResponse } from '../types';

/** Extracts the cursor from the next link, as the link itself points past the proxy to a third-party host */
export function getZerionNextPageCursor({ next }: ZerionTransactionsResponse['links']) {
  if (!next) return undefined;

  try {
    return new URL(next).searchParams.get('page[after]') ?? undefined;
  } catch {
    return undefined;
  }
}
