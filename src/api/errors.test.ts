import { ApiCommonError } from './types';

import { CircuitOpenError } from '../util/circuitBreaker';
import { ApiServerError, ApiUserRejectsError, handleServerError } from './errors';

describe('handleServerError', () => {
  it.each([
    ['an answer of a server', new ApiServerError('HTTP Error 500', 500)],
    ['a request that got no answer', new ApiServerError('Load failed')],
    ['a refusal of the circuit breaker', new CircuitOpenError('https://toncenter.mytonwallet.org')],
  ])('returns the server error to show for %s', (_, err) => {
    expect(handleServerError(err)).toEqual({ error: ApiCommonError.ServerError });
  });

  it.each([
    ['a rejection by the user', new ApiUserRejectsError()],
    ['an error of the wallet itself', new TypeError('Cannot read properties of undefined')],
  ])('rethrows %s', (_, err) => {
    expect(() => handleServerError(err)).toThrow(err);
  });
});
