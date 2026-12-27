type LockCallback = (lock?: object) => unknown;
type LockRequest = (name: string, options: LockOptions | LockCallback, run?: LockCallback) => unknown;

/**
 * Installs a `navigator.locks` that grants every requested lock at once, in both forms of `request`.
 * Returns the function that puts back the original.
 */
export function mockWebLocks() {
  return installWebLocks((_name, options, run) => (run ?? options as LockCallback)({}));
}

export function mockExclusiveWebLocks() {
  const queues = new Map<string, Promise<unknown>>();

  return installWebLocks((name, options, run) => {
    const callback = run ?? options as LockCallback;
    const held = queues.get(name);
    if (held && run && (options as LockOptions).ifAvailable) {
      return Promise.resolve().then(() => callback());
    }

    const result = Promise.resolve(held).then(() => callback({}));
    const settled = result.catch(() => undefined).then(() => {
      if (queues.get(name) === settled) queues.delete(name);
    });
    queues.set(name, settled);

    return result;
  });
}

function installWebLocks(request: LockRequest) {
  const previous = Object.getOwnPropertyDescriptor(navigator, 'locks');
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } });

  return () => {
    if (previous) Object.defineProperty(navigator, 'locks', previous);
    else Reflect.deleteProperty(navigator, 'locks');
  };
}
