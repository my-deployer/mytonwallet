/**
 * Holds every request to our backend while a storage migration that needs the secrets is pending: what such a
 * migration makes, an auth token for one, has to exist before the backend hears from the client. The hold starts
 * on init and ends with the first upgrade run after the password, whatever its outcome, so a failed run leaves
 * the migration to the next start rather than the app without a backend.
 */
let hold: { promise: Promise<void>; release: NoneToVoidFunction } | undefined;

export function holdBackendRequests() {
  if (hold) return;

  let release!: NoneToVoidFunction;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  hold = { promise, release };
}

export function releaseBackendRequests() {
  hold?.release();
  hold = undefined;
}

/** Resolves when the requests may go, or is `undefined` when nothing holds them */
export function getBackendHold() {
  return hold?.promise;
}
