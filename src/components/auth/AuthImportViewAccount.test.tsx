import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';

import { pause } from '../../util/schedulers';

import AuthImportViewAccount from './AuthImportViewAccount';

const DOMAIN = 'definitelynotaregistereddomain.ton';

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
  default: () => Object.assign((key: string) => key, { code: 'en', isRtl: false }),
}));
jest.mock('../ui/AnimatedIconWithPreview', () => ({ __esModule: true, default: () => undefined }));

describe('AuthImportViewAccount', () => {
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

  it('imports a typed domain when Return is pressed right after typing', async () => {
    TeactDOM.render(<AuthImportViewAccount isActive onCancel={jest.fn()} />, root);
    await pause(20);

    const input = root.querySelector<HTMLInputElement>('input')!;
    input.value = DOMAIN;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    root.querySelector('form')!.requestSubmit();
    await pause(20);

    expect(mockActions.importViewAccount).toHaveBeenCalledWith({ addressByChain: { ton: DOMAIN } });
    expect(root.querySelector('button[type="submit"]')!.textContent).toBe('Continue');
  });
});
