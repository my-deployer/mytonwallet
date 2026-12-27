import '../../global/actions/ui/initial';

import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';
import { getGlobal, setGlobal } from '../../global';

import { setPhase } from '../../lib/fasterdom/fasterdom';
import { INITIAL_STATE } from '../../global/initialState';
import { waitFor } from '../../util/schedulers';
import { callApi } from '../../api';

import { AgentV2Classic } from './AgentV2Classic';

const THREAD_ID = '11111111-1111-4111-8111-111111111111';
const TIME = '2026-08-07T10:00:00.000Z';
const THREAD = {
  id: THREAD_ID, createdAt: TIME, updatedAt: TIME, lastActivityAt: TIME, revision: 1, messageCount: 1,
  support: { state: 'operator' },
} as const;
const REQUEST = {
  id: '22222222-2222-4222-8222-222222222222', threadId: THREAD_ID, role: 'event', createdAt: TIME,
  status: 'complete', code: 'logs_requested', author: { operatorId: 'test', name: 'Support' },
} as const;

jest.mock('../../util/notificationSound', () => ({ initializeSounds: jest.fn() }));

jest.mock('../../api', () => {
  const request = jest.fn();
  return { callApi: request, callApiWithThrow: request };
});

it.each(['lock', 'removal'])('requires consent and discards pending support logs after wallet %s', async (change) => {
  const root = document.createElement('div');
  const portals = document.createElement('div');
  portals.id = 'portals';
  document.body.append(root, portals);
  setGlobal({
    ...INITIAL_STATE,
    currentAccountId: '0-mainnet',
    accounts: {
      byId: {
        '0-mainnet': { type: 'view', byChain: { ton: { address: 'test-wallet' } } },
        '1-mainnet': { type: 'view', byChain: { ton: { address: 'other-wallet' } } },
      },
    },
  });
  const revoke = jest.fn();
  Object.assign(URL, { createObjectURL: () => 'blob:logs', revokeObjectURL: revoke });
  let releaseLogs: (() => void) | undefined;
  jest.mocked(callApi).mockClear().mockImplementation((...args) => {
    switch (args[0]) {
      case 'getAgentV2Consent': return Promise.resolve(true);
      case 'getAgentV2SupportAttachmentsStatus': return Promise.resolve('available');
      case 'getAgentV2Messages': return Promise.resolve({ ok: true, value: { thread: THREAD, messages: [REQUEST] } });
      case 'getLogs': return new Promise<[]>((resolve) => {
        releaseLogs = () => resolve([]);
      });
      default: return Promise.resolve(undefined);
    }
  });
  const findButton = (element: HTMLElement, title: string) => [...element.querySelectorAll('button')]
    .find((button) => button.textContent === title);
  const openRequest = () => findButton(root, 'Share logs')!.click();
  try {
    setPhase('mutate');
    TeactDOM.render(
      <AgentV2Classic
        isActive
        isSupportSafetyNoticeShown
        hasConsent
        animationLevel={0}
        target={{ kind: 'thread', threadId: THREAD_ID }}
      />,
      root,
    );
    expect(await waitFor(() => Boolean(findButton(root, 'Share logs')), 10, 100)).toBe(true);
    openRequest();
    expect(await waitFor(() => Boolean(findButton(portals, 'Cancel')), 10, 50)).toBe(true);
    expect(portals.textContent).toContain('Telegram ID, name and username');
    const pendingShare = findButton(portals, 'Share logs')!;
    findButton(portals, 'Cancel')!.click();
    pendingShare.click();
    expect(await waitFor(() => !findButton(portals, 'Cancel'), 10, 150)).toBe(true);
    expect(callApi).not.toHaveBeenCalledWith('getLogs');

    openRequest();
    expect(await waitFor(() => Boolean(findButton(portals, 'Share logs')), 10, 50)).toBe(true);
    findButton(portals, 'Share logs')!.click();
    expect(await waitFor(() => Boolean(releaseLogs), 10, 30)).toBe(true);
    const current = getGlobal();
    setGlobal(change === 'lock'
      ? { ...current, isAppLockActive: true }
      : { ...current, accounts: { byId: { '0-mainnet': current.accounts!.byId['0-mainnet'] } } });
    releaseLogs!();
    expect(await waitFor(() => revoke.mock.calls.length === 1, 10, 100)).toBe(true);
    expect(callApi).not.toHaveBeenCalledWith('uploadAgentV2SupportAttachment', expect.anything());
  } finally {
    TeactDOM.render(undefined, root);
    setPhase('measure');
    root.remove();
    portals.remove();
    setGlobal(INITIAL_STATE);
  }
});
