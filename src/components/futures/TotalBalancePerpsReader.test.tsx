import '../../../tests/initFakeTimers';
import '../../global/actions/api/perps';

import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';
import { setGlobal } from '../../global';

import type { ApiPerpsAccountPosition, ApiPerpsAccountSnapshot } from '../../api/types';
import type { GlobalState } from '../../global/types';
import { AppState, ContentTab } from '../../global/types';

import {
  buildGlobalWithPerpsSnapshot,
  EMPTY_PERPS_SNAPSHOT,
  getPerpsSnapshotReads,
  mockPerpsSnapshotReads,
  PERPS_ACCOUNT_ID,
} from '../../../tests/helpers/perpsSnapshotReads';
import { callApi } from '../../api';
import { PERPS_REFRESH_INTERVAL } from './helpers/perpsRefresh';

import TotalBalancePerpsReader from './TotalBalancePerpsReader';

jest.mock('../../api', () => ({ callApi: jest.fn(), callApiWithThrow: jest.fn(), onApiReady: jest.fn() }));

const OPEN_POSITIONS: ApiPerpsAccountSnapshot = {
  ...EMPTY_PERPS_SNAPSHOT,
  positions: [{ id: `${PERPS_ACCOUNT_ID}/ETH`, assetId: 'ETH' } as ApiPerpsAccountPosition],
  totalEquity: '1234567',
};

let root: HTMLDivElement;

beforeEach(() => {
  jest.mocked(callApi).mockReset();
  root = document.createElement('div');
  document.body.append(root);
});

afterEach(async () => {
  TeactDOM.render(undefined, root);
  await jest.advanceTimersByTimeAsync(1000);
  root.remove();
});

// Renders the reader for two refresh intervals over the current wallet's `snapshot`, with `state` on top
async function renderWith(
  snapshot: ApiPerpsAccountSnapshot,
  state: Partial<GlobalState>,
  activeContentTab?: ContentTab,
) {
  setGlobal(buildGlobalWithPerpsSnapshot(snapshot, { appState: AppState.Main, ...state }, { activeContentTab }));
  mockPerpsSnapshotReads(snapshot);

  TeactDOM.render(<TotalBalancePerpsReader />, root);
  await jest.advanceTimersByTimeAsync(100);
  await jest.advanceTimersByTimeAsync(2 * PERPS_REFRESH_INTERVAL);
}

describe('the positions the total balance counts', () => {
  it.each([
    { screen: 'Portfolio', state: { isPortfolioOpen: true } },
    { screen: 'Settings', state: { areSettingsOpen: true } },
  ])('stay up to date while $screen covers the wallet', async ({ state }) => {
    await renderWith(OPEN_POSITIONS, state);

    expect(getPerpsSnapshotReads()).toBe(3);
  });

  it('load once for an account without any, on a list where the overview\'s block may not exist', async () => {
    await renderWith(EMPTY_PERPS_SNAPSHOT, {}, ContentTab.Assets);

    expect(getPerpsSnapshotReads()).toBe(1);
  });

  it.each([
    { reader: 'the overview\'s positions block', state: {}, activeContentTab: ContentTab.Overview },
    { reader: 'Futures', state: { isFuturesOpen: true }, activeContentTab: undefined },
  ])('are left to $reader, which reads them itself', async ({ state, activeContentTab }) => {
    await renderWith(OPEN_POSITIONS, state, activeContentTab);

    expect(getPerpsSnapshotReads()).toBe(0);
  });

  it('are not read while a wallet is added, even with Settings left open under it in landscape', async () => {
    await renderWith(OPEN_POSITIONS, { appState: AppState.Auth, areSettingsOpen: true });

    expect(getPerpsSnapshotReads()).toBe(0);
  });
});
