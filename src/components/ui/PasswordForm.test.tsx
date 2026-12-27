import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';

import * as biometrics from '../../util/biometrics';
import { pause, waitFor } from '../../util/schedulers';
import { enclave } from '../../enclave';
import { EnclaveError } from '../../enclave/errors';

import PasswordForm, { triggerPasswordFormHandleBiometrics } from './PasswordForm';

const mockActions: Record<string, jest.Mock> = {};

jest.mock('../../global', () => {
  const getActions = () => new Proxy(mockActions, {
    get: (actions, name: string) => (actions[name] ??= jest.fn()),
  });

  return {
    ...jest.requireActual('../../global'),
    getActions,
    getPromiseActions: getActions,
    withGlobal: () => (Component: unknown) => Component,
  };
});
jest.mock('../../enclave', () => ({ enclave: { authorizeOrThrow: jest.fn() } }));
jest.mock('../../hooks/useLang', () => ({
  __esModule: true,
  default: () => Object.assign((key: string) => (key === 'Something went wrong.' ? 'Упс, что-то пошло не так.' : key),
    { code: 'ru', isRtl: false }),
}));
jest.mock('./AnimatedIcon', () => ({ __esModule: true, default: () => undefined }));
jest.mock('../main/modals/LogOutModal', () => ({ __esModule: true, default: () => undefined }));

// The delay before the form asks for biometrics on its own
const APPEAR_ANIMATION_DURATION_MS = 300;

describe('PasswordForm', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    jest.clearAllMocks();
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(() => {
    TeactDOM.render(undefined, root);
    root.remove();
  });

  it('makes room for the PIN pad on short screens and keeps the sticker when auto-confirm skips it', async () => {
    const pinPad = jest.spyOn(biometrics, 'getDoesUsePinPad').mockReturnValue(true);
    const smallScreen = { ...window.matchMedia(''), matches: true };
    const session = { enclaveSessionValidUntil: Date.now() + 60_000 };

    try {
      await jest.mocked(window.matchMedia).withImplementation(() => smallScreen, async () => {
        TeactDOM.render(<PasswordForm isActive hasSticker {...session} onAuthorize={jest.fn()} />, root);
        expect(root.querySelector('[data-preview-url]')).not.toBeNull();

        TeactDOM.render(<PasswordForm isActive hasSticker onAuthorize={jest.fn()} />, root);
        expect(await waitFor(() => root.textContent!.includes('Confirm Action'), 10, 100)).toBe(true);
        expect(root.querySelector('[data-preview-url]')).toBeNull();
      });
    } finally {
      pinPad.mockRestore();
    }
  });

  it('keeps the swap password layout while sending even if the password starts auto-confirm', async () => {
    const session = { enclaveSessionValidUntil: Date.now() + 60_000 };
    const onAuthorize = jest.fn();
    const renderForm = (props: { isLoading?: boolean; enclaveSessionValidUntil?: number }) => TeactDOM.render(
      <PasswordForm isActive operationType="swap" hasSticker {...props} onAuthorize={onAuthorize} />,
      root,
    );

    renderForm({});
    renderForm({ ...session, isLoading: true });
    await pause(100);

    expect(root.querySelector('input')?.disabled).toBe(true);
    expect(root.querySelector('[data-preview-url]')).not.toBeNull();

    renderForm(session);
    expect(await waitFor(() => !root.querySelector('input'), 10, 100)).toBe(true);
  });

  it('keeps the sticker when auto-confirm expires during submission and the password field returns', async () => {
    const session = { enclaveSessionValidUntil: Date.now() + 150 };
    const renderForm = (isLoading: boolean) => TeactDOM.render(
      <PasswordForm isActive hasSticker isLoading={isLoading} {...session} onAuthorize={jest.fn()} />,
      root,
    );

    renderForm(true);
    await pause(250);

    expect(root.querySelector('[data-preview-url]')).not.toBeNull();
    expect(root.querySelector('input')).toBeNull();

    renderForm(false);
    expect(root.querySelector('input')).not.toBeNull();
    expect(root.querySelector('[data-preview-url]')).not.toBeNull();
  });

  it('keeps the user on the form until the password check ends', async () => {
    const resolveCheck = deferAuthorize();
    const onCancel = jest.fn();
    const onAuthorize = jest.fn();

    TeactDOM.render(
      <PasswordForm isActive cancelLabel="Back" submitLabel="Confirm" onCancel={onCancel} onAuthorize={onAuthorize} />,
      root,
    );
    await pause(20);
    await submitPassword(root, 'Confirm');
    clickButton(root, 'Back');

    expect(onCancel).not.toHaveBeenCalled();

    resolveCheck({ token: 'token' });
    await pause(20);
    clickButton(root, 'Back');

    expect(onAuthorize).toHaveBeenCalledWith('token');
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('keeps the typed password and a loading confirm button once the action is sent, until an error', async () => {
    jest.mocked(enclave.authorizeOrThrow).mockResolvedValueOnce({ token: 'token', validUntil: undefined });
    const renderForm = (props: { isLoading?: boolean; error?: string }) => TeactDOM.render(
      <PasswordForm isActive cancelLabel="Back" submitLabel="Confirm" onAuthorize={jest.fn()} {...props} />,
      root,
    );

    renderForm({});
    await pause(20);
    await submitPassword(root, 'Confirm');
    renderForm({ isLoading: true });
    await pause(20);
    // The action has started and its transition takes the screen as it stands
    renderForm({ isLoading: false });
    await pause(20);

    const input = root.querySelector('input')!;
    expect(input.value).toBe('password');
    expect(input.disabled).toBe(true);
    expect(getButton(root, 'Confirm').disabled).toBe(true);

    renderForm({ error: 'Failed' });
    // The error brings the form back in an effect, which renders the form once more
    await pause(100);

    expect(root.querySelector('input')!.disabled).toBe(false);
    expect(getButton(root, 'Confirm').disabled).toBe(false);
  });

  it('takes the password again once the action tells its error in a dialog', async () => {
    jest.mocked(enclave.authorizeOrThrow).mockResolvedValue({ token: 'token', validUntil: undefined });
    const onAuthorize = jest.fn();
    const renderForm = (props: { isLoading?: boolean; hasDialog?: boolean }) => TeactDOM.render(
      <PasswordForm isActive cancelLabel="Back" submitLabel="Confirm" onAuthorize={onAuthorize} {...props} />,
      root,
    );

    renderForm({});
    await pause(20);
    await submitPassword(root, 'Confirm');
    renderForm({ isLoading: true });
    await pause(20);
    renderForm({ hasDialog: true });
    await pause(100);

    expect(root.querySelector('input')!.disabled).toBe(false);

    clickButton(root, 'Confirm');
    await pause(20);

    expect(onAuthorize).toHaveBeenCalledTimes(2);
  });

  it('releases the session of a check that ends after the form has closed', async () => {
    const resolveCheck = deferAuthorize();
    const onAuthorize = jest.fn();

    TeactDOM.render(<PasswordForm isActive submitLabel="Confirm" onAuthorize={onAuthorize} />, root);
    await pause(20);
    await submitPassword(root, 'Confirm');

    TeactDOM.render(<PasswordForm isActive={false} submitLabel="Confirm" onAuthorize={onAuthorize} />, root);
    await pause(20);
    resolveCheck({ token: 'token' });
    await pause(20);

    expect(onAuthorize).not.toHaveBeenCalled();
    expect(mockActions.releaseEnclaveSession).toHaveBeenCalledWith({ enclaveToken: 'token' });
  });

  it('releases the session of a check that ends after the form is removed', async () => {
    const resolveCheck = deferAuthorize();
    const onAuthorize = jest.fn();

    TeactDOM.render(<PasswordForm isActive submitLabel="Confirm" onAuthorize={onAuthorize} />, root);
    await pause(20);
    await submitPassword(root, 'Confirm');

    TeactDOM.render(undefined, root);
    await pause(20);
    resolveCheck({ token: 'token' });
    await pause(20);

    expect(onAuthorize).not.toHaveBeenCalled();
    expect(mockActions.releaseEnclaveSession).toHaveBeenCalledWith({ enclaveToken: 'token' });
  });

  it('lets the user leave the form when the password check fails', async () => {
    jest.mocked(enclave.authorizeOrThrow).mockRejectedValueOnce(new Error('Check failed'));
    const onCancel = jest.fn();
    const onError = jest.fn();

    TeactDOM.render(
      <PasswordForm
        isActive
        cancelLabel="Back"
        submitLabel="Confirm"
        onCancel={onCancel}
        onAuthorize={jest.fn()}
        onError={onError}
      />,
      root,
    );
    await pause(20);
    await submitPassword(root, 'Confirm');
    clickButton(root, 'Back');

    expect(onError).toHaveBeenCalledWith('Something went wrong.');
    expect(root.textContent).toContain('Упс, что-то пошло не так.');
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it.each([
    [new DOMException('Internal error.', 'UnknownError'), 'Упс, что-то пошло не так.'],
    [new DOMException('Internal error opening backing store', 'UnknownError'), 'Упс, что-то пошло не так.'],
    [new Error('IO error: No space left on device'), '$storage_low_space'],
    [new Error('Encountered full disk while opening backing store for indexedDB.open.'), '$storage_low_space'],
    [new Error('ENOSPC: no space left on device'), '$storage_low_space'],
    [new DOMException(
      'Connection is closing because of: IO error: 000003.log: FILE_ERROR_NO_SPACE (ChromeMethodBFE: 3)',
      'UnknownError',
    ), '$storage_low_space'],
    [new DOMException('Quota exceeded', 'QuotaExceededError'), '$wallet_storage_full'],
    [new DOMException('Encountered full disk', 'QuotaExceededError'), '$storage_low_space'],
  ] as const)('explains a storage failure during unlock: %s', async (error, expected) => {
    jest.mocked(enclave.authorizeOrThrow).mockRejectedValueOnce(error);
    TeactDOM.render(
      <PasswordForm isActive operationType="unlock" submitLabel="Confirm" onAuthorize={jest.fn()} />,
      root,
    );
    await pause(20);
    await submitPassword(root, 'Confirm');

    expect(root.textContent).toContain(expected);
  });

  it('turns biometrics back on after a migration that ends after the form has closed', async () => {
    let finishBiometricsSetup!: NoneToVoidFunction;
    mockActions.enableBiometrics = jest.fn(() => new Promise<void>((resolve) => {
      finishBiometricsSetup = resolve;
    }));
    const onAuthorize = jest.fn();
    // State props go straight to the form, as `withGlobal` is mocked
    const migrationProps = { shouldMigrate: true, hasLegacyBiometrics: true };
    const renderForm = (isActive: boolean) => TeactDOM.render(
      <PasswordForm isActive={isActive} submitLabel="Confirm" onAuthorize={onAuthorize} {...migrationProps} />,
      root,
    );

    renderForm(true);
    await pause(20);
    await submitPassword(root, 'Confirm');

    renderForm(false);
    await pause(20);
    void mockActions.migrateLegacyAuth.mock.calls[0][0].onSuccess('token');

    expect(mockActions.enableBiometrics).toHaveBeenCalledTimes(1);
    expect(mockActions.releaseEnclaveSession).not.toHaveBeenCalled();

    finishBiometricsSetup();
    await pause(0);

    expect(mockActions.releaseEnclaveSession).toHaveBeenCalledWith({ enclaveToken: 'token' });
    expect(onAuthorize).not.toHaveBeenCalled();
  });

  it('leaves biometrics off after a migration on the form that turns them off', async () => {
    mockActions.enableBiometrics = jest.fn(() => Promise.resolve());
    const onAuthorize = jest.fn();
    // State props go straight to the form, as `withGlobal` is mocked
    const migrationProps = { shouldMigrate: true, hasLegacyBiometrics: true };
    TeactDOM.render(
      <PasswordForm
        isActive
        submitLabel="Confirm"
        operationType="turnOffBiometrics"
        onAuthorize={onAuthorize}
        {...migrationProps}
      />,
      root,
    );
    await pause(20);
    await submitPassword(root, 'Confirm');
    await mockActions.migrateLegacyAuth.mock.calls[0][0].onSuccess('token');

    expect(mockActions.enableBiometrics).not.toHaveBeenCalled();
    expect(onAuthorize).toHaveBeenCalledWith('token');
  });

  it('drops a failure of a check that ends after the form has closed', async () => {
    const resolveCheck = deferAuthorize();
    const onError = jest.fn();

    TeactDOM.render(<PasswordForm isActive submitLabel="Confirm" onAuthorize={jest.fn()} onError={onError} />, root);
    await pause(20);
    await submitPassword(root, 'Confirm');

    TeactDOM.render(
      <PasswordForm isActive={false} submitLabel="Confirm" onAuthorize={jest.fn()} onError={onError} />,
      root,
    );
    await pause(20);
    resolveCheck(new EnclaveError('wrong_passcode', 'Wrong passcode'));
    await pause(20);

    expect(onError).not.toHaveBeenCalledWith('Wrong password, please try again.');
    expect(root.textContent).not.toContain('Wrong password');
  });

  it('keeps a newer check running when an older one ends', async () => {
    const resolveOlderCheck = deferAuthorize();
    const resolveNewerCheck = deferAuthorize();
    const onCancel = jest.fn();
    const onAuthorize = jest.fn();
    const renderForm = (isActive: boolean) => TeactDOM.render(
      <PasswordForm
        isActive={isActive}
        cancelLabel="Back"
        submitLabel="Confirm"
        onCancel={onCancel}
        onAuthorize={onAuthorize}
      />,
      root,
    );

    renderForm(true);
    await pause(20);
    await submitPassword(root, 'Confirm');

    renderForm(false);
    await pause(20);
    renderForm(true);
    await pause(20);
    await submitPassword(root, 'Confirm');

    resolveOlderCheck({ token: 'older' });
    await pause(20);
    clickButton(root, 'Back');

    expect(onCancel).not.toHaveBeenCalled();
    expect(mockActions.releaseEnclaveSession).toHaveBeenCalledWith({ enclaveToken: 'older' });

    resolveNewerCheck({ token: 'newer' });
    await pause(20);

    expect(onAuthorize).toHaveBeenCalledTimes(1);
    expect(onAuthorize).toHaveBeenCalledWith('newer');
  });

  it('authorizes on a form that stays inactive, like the manually locked app', async () => {
    jest.mocked(enclave.authorizeOrThrow).mockResolvedValue({ token: 'token', validUntil: undefined });
    const onAuthorize = jest.fn();

    TeactDOM.render(<PasswordForm isActive={false} submitLabel="Unlock" onAuthorize={onAuthorize} />, root);
    await pause(20);
    await submitPassword(root, 'Unlock');

    expect(onAuthorize).toHaveBeenCalledWith('token');
  });

  it('leaves the lock screen biometrics signal to the unlock form', async () => {
    jest.mocked(enclave.authorizeOrThrow).mockResolvedValue({ token: 'token', validUntil: undefined });
    // State props go straight to the form, as `withGlobal` is mocked
    const biometricsProps = { isBiometricAuthEnabled: true };
    const renderForm = (operationType: 'transfer' | 'unlock') => TeactDOM.render(
      <PasswordForm isActive={false} operationType={operationType} onAuthorize={jest.fn()} {...biometricsProps} />,
      root,
    );

    renderForm('transfer');
    await pause(20);
    triggerPasswordFormHandleBiometrics();
    await pause(20);

    expect(enclave.authorizeOrThrow).not.toHaveBeenCalled();

    TeactDOM.render(undefined, root);
    renderForm('unlock');
    await pause(20);
    triggerPasswordFormHandleBiometrics();
    await pause(20);

    expect(enclave.authorizeOrThrow).toHaveBeenCalledTimes(1);
  });

  it('lets the user type the passcode kept next to biometrics instead', async () => {
    jest.mocked(enclave.authorizeOrThrow).mockResolvedValue({ token: 'token', validUntil: undefined });
    const onAuthorize = jest.fn();
    // State props go straight to the form, as `withGlobal` is mocked
    const biometricsProps = { isBiometricAuthEnabled: true, hasPasscodeNextToBiometrics: true };

    TeactDOM.render(
      <PasswordForm isActive submitLabel="Confirm" onAuthorize={onAuthorize} {...biometricsProps} />,
      root,
    );
    await pause(20);

    expect(root.querySelector('input')).toBeNull();

    findButton(root, 'Use Password')!.click();
    await pause(APPEAR_ANIMATION_DURATION_MS + 50);

    expect(enclave.authorizeOrThrow).not.toHaveBeenCalled();

    await submitPassword(root, 'Confirm');

    expect(enclave.authorizeOrThrow).toHaveBeenCalledTimes(1);
    expect(jest.mocked(enclave.authorizeOrThrow).mock.calls[0]).toEqual(
      expect.arrayContaining(['passcode', 'password']),
    );
    expect(onAuthorize).toHaveBeenCalledWith('token');
  });

  it('ignores the lock screen biometrics signal once the user has switched to the password', async () => {
    // State props go straight to the form, as `withGlobal` is mocked
    const biometricsProps = { isBiometricAuthEnabled: true, hasPasscodeNextToBiometrics: true };

    TeactDOM.render(
      <PasswordForm isActive={false} operationType="unlock" onAuthorize={jest.fn()} {...biometricsProps} />,
      root,
    );
    await pause(20);
    findButton(root, 'Use Password')!.click();
    await pause(20);
    triggerPasswordFormHandleBiometrics();
    await pause(20);

    expect(enclave.authorizeOrThrow).not.toHaveBeenCalled();
  });

  it('drops a biometric check that ends after the user has switched to the password', async () => {
    const resolveBiometrics = deferAuthorize();
    const onAuthorize = jest.fn();
    // State props go straight to the form, as `withGlobal` is mocked
    const biometricsProps = { isBiometricAuthEnabled: true, hasPasscodeNextToBiometrics: true };

    TeactDOM.render(
      <PasswordForm isActive submitLabel="Confirm" onAuthorize={onAuthorize} {...biometricsProps} />,
      root,
    );
    await pause(APPEAR_ANIMATION_DURATION_MS + 50);
    expect(enclave.authorizeOrThrow).toHaveBeenCalledTimes(1);

    findButton(root, 'Use Password')!.click();
    await pause(20);
    resolveBiometrics({ token: 'biometric-token' });
    await pause(20);

    expect(onAuthorize).not.toHaveBeenCalled();
    expect(mockActions.releaseEnclaveSession).toHaveBeenCalledWith({ enclaveToken: 'biometric-token' });

    jest.mocked(enclave.authorizeOrThrow).mockResolvedValueOnce({ token: 'passcode-token', validUntil: undefined });
    await submitPassword(root, 'Confirm');

    expect(onAuthorize).toHaveBeenCalledWith('passcode-token');
  });

  it('offers no passcode where biometrics are the only way to confirm', async () => {
    // State props go straight to the form, as `withGlobal` is mocked
    const biometricsProps = { isBiometricAuthEnabled: true, hasPasscodeNextToBiometrics: false };

    TeactDOM.render(<PasswordForm isActive onAuthorize={jest.fn()} {...biometricsProps} />, root);
    await pause(20);

    expect(findButton(root, 'Use Password')).toBeUndefined();
  });
});

function findButton(root: HTMLElement, label: string) {
  return Array.from(root.querySelectorAll<HTMLElement>('button'))
    .find((element) => element.textContent === label);
}

// Makes the next `enclave.authorizeOrThrow` call wait until the returned callback answers it
function deferAuthorize() {
  let settleCheck: (outcome: { token: string } | Error) => void;
  jest.mocked(enclave.authorizeOrThrow).mockReturnValueOnce(new Promise((resolve, reject) => {
    settleCheck = (outcome) => (
      outcome instanceof Error ? reject(outcome) : resolve({ validUntil: undefined, ...outcome })
    );
  }));

  return (outcome: { token: string } | Error) => settleCheck(outcome);
}

async function submitPassword(root: HTMLElement, submitLabel: string) {
  const input = root.querySelector('input')!;
  input.value = 'password';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await pause(20);

  clickButton(root, submitLabel);
  await pause(20);
}

function clickButton(root: HTMLElement, label: string) {
  getButton(root, label).click();
}

function getButton(root: HTMLElement, label: string) {
  return Array.from(root.querySelectorAll('button')).find((button) => button.textContent === label)!;
}
