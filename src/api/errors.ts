import {
  type ApiAnyDisplayError,
  ApiAuthError,
  ApiCommonError,
  ApiHardwareError,
  ApiSwapError,
  ApiTokenImportError,
  ApiTransactionDraftError,
  ApiTransactionError,
  EvmSmartAccountError,
} from './types';

const DISPLAY_ERRORS = new Set<string>([
  ...Object.values(ApiCommonError),
  ...Object.values(ApiAuthError),
  ...Object.values(ApiTransactionDraftError),
  ...Object.values(ApiTransactionError),
  ...Object.values(ApiHardwareError),
  ...Object.values(ApiTokenImportError),
  ...Object.values(ApiSwapError),
  ...Object.values(EvmSmartAccountError),
]);

/** Only known API error codes, never free-form messages from a provider. */
export function isApiDisplayError(error: string): error is ApiAnyDisplayError {
  return DISPLAY_ERRORS.has(error);
}

export class ApiBaseError extends Error {
  constructor(message?: string, public displayError?: ApiAnyDisplayError) {
    super(message);
    this.name = this.constructor.name;
  }
}

export class ApiUserRejectsError extends ApiBaseError {
  constructor(message: string = 'Canceled by the user') {
    super(message);
  }
}

export class ApiServerError extends ApiBaseError {
  constructor(message: string, public statusCode?: number, public code?: string, public attempts?: number) {
    super(message, ApiCommonError.ServerError);
  }
}

const FETCH_NETWORK_ERRORS = new Set([
  'Failed to fetch', // Chromium
  'NetworkError when attempting to fetch resource.', // Firefox (console shows "TypeError: …")
  'Load failed', // Safari
]);

export function isFetchNetworkError(err: unknown): boolean {
  return err instanceof TypeError && FETCH_NETWORK_ERRORS.has(err.message);
}

export class AbortOperationError extends ApiBaseError {
  constructor(message: string = 'Abort operation') {
    super(message);
  }
}

export class NotImplemented extends ApiBaseError {
  constructor(message: string = 'Not implemented') {
    super(message);
  }
}

export function maybeApiErrors(fn: AnyAsyncFunction) {
  return async (...args: any) => {
    try {
      return await fn(...args);
    } catch (err) {
      return handleServerError(err);
    }
  };
}

/** The error of a send that failed before anything it signed could reach the network */
export function getPreSendError(err: unknown): ApiAnyDisplayError {
  return err instanceof ApiBaseError && err.displayError ? err.displayError : ApiCommonError.Unexpected;
}

/**
 * Turns a failure of a server into the error to show, and rethrows anything else. A refusal of the circuit breaker is
 * such a failure too, although it is deliberately not an `ApiServerError`.
 */
export function handleServerError(err: any): { error: ApiAnyDisplayError } {
  if (err instanceof ApiBaseError && err.displayError === ApiCommonError.ServerError) {
    return { error: err.displayError };
  }
  throw err;
}
