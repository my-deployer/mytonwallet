import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';

import { pause } from '../../util/schedulers';

import AuthCreatePassword from './AuthCreatePassword';

const mockActions: Record<string, jest.Mock> = {};

jest.mock('../../global', () => {
  const getActions = () => new Proxy(mockActions, {
    get: (actions, name: string) => (actions[name] ??= jest.fn()),
  });

  return {
    ...jest.requireActual('../../global'),
    getActions,
    withGlobal: () => (Component: unknown) => Component,
  };
});
jest.mock('../../hooks/useLang', () => ({
  __esModule: true,
  default: () => Object.assign(
    (key: string) => (key === '$wallet_storage_full' ? 'Недостаточно места для данных кошелька.' : key),
    { code: 'ru', isRtl: false },
  ),
}));
jest.mock('../ui/AnimatedIconWithPreview', () => ({ __esModule: true, default: () => undefined }));

describe('AuthCreatePassword', () => {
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

  it('shows why the password was not saved until the password is edited', async () => {
    TeactDOM.render(<AuthCreatePassword isActive method="createAccount" error="$wallet_storage_full" />, root);
    await pause(20);

    expect(root.textContent).toContain('Недостаточно места для данных кошелька.');

    const input = root.querySelector<HTMLInputElement>('#first-password')!;
    input.value = 'a';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await pause(20);

    expect(mockActions.cleanAuthError).toHaveBeenCalled();
  });
});
