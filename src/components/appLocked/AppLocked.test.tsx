import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';
import { getActions } from '../../global';

import { pause } from '../../util/schedulers';

import { triggerPasswordFormHandleBiometrics } from '../ui/PasswordForm';
import AppLocked from './AppLocked';

jest.mock('../../global', () => {
  const actions: Record<string, jest.Mock> = {};
  const getActions = () => new Proxy(actions, {
    get: (target, name: string) => (target[name] ??= jest.fn()),
  });

  return {
    ...jest.requireActual('../../global'),
    getActions,
    withGlobal: () => (Component: unknown) => Component,
  };
});
jest.mock('../ui/PasswordForm', () => ({ triggerPasswordFormHandleBiometrics: jest.fn() }));
const mockFormActivity: boolean[] = [];
jest.mock('./PasswordFormSlide', () => ({
  __esModule: true,
  default: ({ isActive }: { isActive: boolean }) => {
    mockFormActivity.push(isActive);
    return <button type="button">Use Password</button>;
  },
}));

describe('AppLocked', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    jest.clearAllMocks();
    mockFormActivity.length = 0;
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(() => {
    TeactDOM.render(undefined, root);
    root.remove();
    window.dispatchEvent(new Event('focus'));
  });

  it('leaves Enter and Space on a focused button to that button', async () => {
    // State props go straight to the component, as `withGlobal` is mocked
    TeactDOM.render(
      <AppLocked
        isAppLockEnabled
        autolockValue="1"
        isBiometricOnly={false}
        isBiometricAuthEnabled
        hasPassword
      />,
      root,
    );
    await pause(20);
    const button = root.querySelector('button')!;

    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
    button.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));

    expect(triggerPasswordFormHandleBiometrics).not.toHaveBeenCalled();

    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));

    expect(triggerPasswordFormHandleBiometrics).toHaveBeenCalledTimes(1);
  });

  it('asks for biometrics on a lock that fell in the background only once the user is back', async () => {
    // State props go straight to the component, as `withGlobal` is mocked
    const renderLockScreen = (isManualLockActive: boolean) => TeactDOM.render(
      <AppLocked
        isAppLockEnabled
        isManualLockActive={isManualLockActive}
        isBiometricOnly={false}
        isBiometricAuthEnabled
        hasPassword
      />,
      root,
    );

    renderLockScreen(false);
    window.dispatchEvent(new Event('blur'));
    renderLockScreen(true);
    await pause(20);

    expect(mockFormActivity.at(-1)).toBe(false);

    window.dispatchEvent(new Event('focus'));
    await pause(20);

    expect(mockFormActivity.at(-1)).toBe(true);

    window.dispatchEvent(new Event('blur'));
    await pause(20);

    expect(mockFormActivity.at(-1)).toBe(true);
  });

  it('asks for biometrics on an app that starts locked in the background only once the user is back', async () => {
    window.dispatchEvent(new Event('blur'));
    // State props go straight to the component, as `withGlobal` is mocked
    TeactDOM.render(
      <AppLocked
        isAppLockEnabled
        isManualLockActive
        isBiometricOnly={false}
        isBiometricAuthEnabled
        hasPassword
      />,
      root,
    );
    await pause(20);

    expect(mockFormActivity).not.toContain(true);

    window.dispatchEvent(new Event('focus'));
    await pause(20);

    expect(mockFormActivity.at(-1)).toBe(true);
  });

  it('keeps the lock of a restarted SDK until the password, though the migration ends without it', async () => {
    // State props go straight to the component, as `withGlobal` is mocked
    const renderLockScreen = (isManualLockActive: boolean, isAuthMigrationPending: boolean) => TeactDOM.render(
      <AppLocked
        isAppLockEnabled={false}
        isManualLockActive={isManualLockActive}
        isAuthMigrationPending={isAuthMigrationPending}
        isBiometricOnly={false}
        hasPassword
      />,
      root,
    );

    renderLockScreen(false, false);
    await pause(20);
    renderLockScreen(true, true);
    await pause(20);
    expect(getActions().setIsAppLockActive).toHaveBeenLastCalledWith({ isActive: true });

    renderLockScreen(true, false);
    await pause(20);

    expect(getActions().setIsAppLockActive).toHaveBeenLastCalledWith({ isActive: true });
  });
});
