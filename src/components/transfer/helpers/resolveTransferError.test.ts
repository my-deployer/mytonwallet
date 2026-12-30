import { ApiCommonError, ApiTransactionDraftError } from '../../../api/types';

import { resolveTransferError } from './resolveTransferError';

const NO_ERRORS = {
  isMultisig: false,
  isAddressValid: true,
  hasAddressFormatError: false,
  isAmountGreaterThanBalance: false,
  hasInsufficientFeeError: false,
};

describe('resolveTransferError', () => {
  it('returns nothing when the transfer can be sent', () => {
    expect(resolveTransferError(NO_ERRORS)).toBeUndefined();
  });

  it('shows the multisig restriction before any other reason', () => {
    expect(resolveTransferError({
      ...NO_ERRORS,
      isMultisig: true,
      isAddressValid: false,
      hasAddressFormatError: true,
      isAmountGreaterThanBalance: true,
    })).toBe('multisig');
  });

  it('shows the address error even when the amount exceeds the balance', () => {
    expect(resolveTransferError({
      ...NO_ERRORS,
      isAddressValid: false,
      hasAddressFormatError: true,
      isAmountGreaterThanBalance: true,
    })).toBe('invalidAddress');
  });

  it('tells an unresolved domain apart from other address errors of the draft check', () => {
    expect(resolveTransferError({
      ...NO_ERRORS,
      toAddressError: ApiCommonError.DomainNotResolved,
      isAmountGreaterThanBalance: true,
    })).toBe('domainNotFound');
    expect(resolveTransferError({ ...NO_ERRORS, toAddressError: ApiTransactionDraftError.InvalidToAddress }))
      .toBe('invalidAddress');
  });

  it('prefers the address format error to the draft check result', () => {
    expect(resolveTransferError({
      ...NO_ERRORS,
      isAddressValid: false,
      hasAddressFormatError: true,
      toAddressError: ApiCommonError.DomainNotResolved,
    })).toBe('invalidAddress');
  });

  it('drops the format error of the previous chain once the form is on the chain of the address', () => {
    expect(resolveTransferError({ ...NO_ERRORS, hasAddressFormatError: true })).toBeUndefined();
    expect(resolveTransferError({
      ...NO_ERRORS,
      hasAddressFormatError: true,
      toAddressError: ApiCommonError.DomainNotResolved,
    })).toBe('domainNotFound');
  });

  it('does not mark an address that the field has not reported yet', () => {
    expect(resolveTransferError({ ...NO_ERRORS, isAddressValid: false })).toBeUndefined();
  });

  it('shows the balance shortage before the fee shortage', () => {
    expect(resolveTransferError({ ...NO_ERRORS, isAmountGreaterThanBalance: true, hasInsufficientFeeError: true }))
      .toBe('insufficientBalance');
    expect(resolveTransferError({ ...NO_ERRORS, hasInsufficientFeeError: true })).toBe('insufficientFee');
  });
});
