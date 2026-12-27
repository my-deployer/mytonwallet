let swapJournalQueue = Promise.resolve();

// The Electron page and worker share a lock. Runtimes without Web Locks use the local queue.
export function withSwapJournalLock<T>(task: () => Promise<T>) {
  const locks = globalThis.navigator?.locks;
  if (locks) return locks.request('wallet:layerzeroSwaps', task);

  const result = swapJournalQueue.then(task);
  swapJournalQueue = result.then(() => undefined, () => undefined);

  return result;
}

export function encodeValues(values: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [
    key,
    // eslint-disable-next-line no-null/no-null
    value === undefined ? null : JSON.stringify(value),
  ]));
}

export function decodeText(text: string | undefined) {
  return text === undefined ? undefined : JSON.parse(text) as unknown;
}

export function decodeValues(texts: Record<string, string>): Record<string, any> {
  return Object.fromEntries(Object.entries(texts).map(([key, text]) => [key, JSON.parse(text)]));
}
