import '../global/actions/ui/initial';

import React from '../lib/teact/teact';
import TeactDOM from '../lib/teact/teact-dom';
import { getGlobal, setGlobal } from '../global';

import type { DialogType } from '../global/types';

import { INITIAL_STATE } from '../global/initialState';
import { waitFor } from '../util/schedulers';
import { callApi } from '../api';

import Dialogs from './Dialogs';
import SettingsDeveloperOptions from './settings/SettingsDeveloperOptions';

const mockSaved: string[] = [];
const ERROR_DIALOG: DialogType = {
  message: 'Send the logs to support',
  buttons: { confirm: { action: 'exportLogs', shouldStayOpen: true }, cancel: { title: 'Close' } },
};

jest.mock('../api', () => ({ callApi: jest.fn(() => Promise.resolve([])) }));
jest.mock('../util/notificationSound', () => ({ initializeSounds: jest.fn() }));
jest.mock('../util/share', () => ({
  shareFile: (_name: string, content: string) => {
    mockSaved.push(content);
    return Promise.resolve();
  },
}));

describe('Dialogs', () => {
  let root: HTMLDivElement;
  let portals: HTMLDivElement;

  beforeEach(() => {
    root = document.createElement('div');
    portals = document.createElement('div');
    portals.id = 'portals';
    document.body.append(root, portals);
    setGlobal({
      ...INITIAL_STATE,
      currentAccountId: '0-mainnet',
      accounts: { byId: { '0-mainnet': { type: 'view', byChain: { ton: { address: 'watched-wallet' } } } } },
    });
  });

  afterEach(() => {
    TeactDOM.render(undefined, root);
    root.remove();
    portals.remove();
    setGlobal(INITIAL_STATE);
    mockSaved.length = 0;
    jest.clearAllMocks();
  });

  function getButton(title: string) {
    return [...portals.querySelectorAll('button')].find((button) => button.textContent === title);
  }

  it('discloses wallet and Telegram details before a developer export and lets the user cancel', async () => {
    TeactDOM.render(
      <>
        <SettingsDeveloperOptions
          isOpen
          onShowAllWalletVersions={jest.fn()}
          onOpenPermissions={jest.fn()}
          onClose={jest.fn()}
        />
        <Dialogs />
      </>,
      root,
    );
    const getLogsRow = () => [...portals.querySelectorAll('span')].find((span) => span.textContent === 'Download Logs');
    expect(await waitFor(() => Boolean(getLogsRow()), 10, 300)).toBe(true);
    getLogsRow()!.click();
    expect(await waitFor(() => Boolean(getButton('Download Logs')), 10, 300)).toBe(true);
    expect(portals.textContent).toContain('full addresses for all your wallets, linked domains');
    expect(portals.textContent).toContain('Telegram MFA address');
    expect(portals.textContent).toContain('Telegram ID, name and username');
    const pendingDownload = getButton('Download Logs')!;
    getButton('Cancel')!.click();
    // The focused button can still receive Enter during the closing animation.
    pendingDownload.click();
    expect(await waitFor(() => !getButton('Download Logs'), 10, 1000)).toBe(true);
    expect(mockSaved).toHaveLength(0);

    getLogsRow()!.click();
    expect(await waitFor(() => Boolean(getButton('Download Logs')), 10, 300)).toBe(true);
    getButton('Download Logs')!.click();
    expect(await waitFor(() => mockSaved.length === 1, 10, 300)).toBe(true);
    expect(JSON.parse(mockSaved[0]).accountsInfo['0-mainnet'].addressByChain).toEqual({ ton: 'watched-wallet' });
  });

  it('prefetches logs for an unlock error, omits wallet details and keeps the support contact visible', async () => {
    setGlobal({ ...getGlobal(), dialogs: [{ ...ERROR_DIALOG, isInAppLock: true }] });
    TeactDOM.render(<Dialogs />, root);
    expect(await waitFor(() => Boolean(getButton('Download Logs')), 10, 300)).toBe(true);
    expect(callApi).toHaveBeenCalledWith('getLogs');

    getButton('Download Logs')!.click();
    expect(await waitFor(() => mockSaved.length === 1, 10, 300)).toBe(true);
    expect(JSON.parse(mockSaved[0])).not.toHaveProperty('accountsInfo');
    expect(callApi).toHaveBeenCalledTimes(1);
    expect(portals.textContent).toContain('Send the logs to support');
  });
});
