import '../../../../tests/initFakeTimers';
import '../../../global/actions/api/perps';

import React from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';
import { setGlobal } from '../../../global';

import type { ApiPerpsAccountPosition, ApiPerpsAccountSnapshot } from '../../../api/types';

import { updatePerpsMarket } from '../../../global/reducers/perps';
import { buildPerpsMarketFixture } from '../../../../tests/helpers/perpsMarket';
import {
  buildGlobalWithPerpsSnapshot,
  EMPTY_PERPS_SNAPSHOT,
  getPerpsSnapshotReads,
  mockPerpsSnapshotReads,
  PERPS_ACCOUNT_ID,
} from '../../../../tests/helpers/perpsSnapshotReads';
import { callApi } from '../../../api';
import { PERPS_REFRESH_INTERVAL } from '../helpers/perpsRefresh';

import WalletPositions from './WalletPositions';

jest.mock('../../../api', () => ({ callApi: jest.fn(), callApiWithThrow: jest.fn(), onApiReady: jest.fn() }));

// A position whose market the loaded catalogue lacks: the block leaves it out, and the total balance counts it
const UNLISTED_POSITION = { id: `${PERPS_ACCOUNT_ID}/xyz:GOLD`, assetId: 'xyz:GOLD' } as ApiPerpsAccountPosition;

let root: HTMLDivElement;

beforeAll(() => {
  Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: Promise.resolve() } });
});

afterAll(() => {
  Reflect.deleteProperty(document, 'fonts');
});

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

// The Wallet's overview shows, so the block reads the current account's positions, and each read answers `snapshot`
async function renderWithSnapshot(snapshot: ApiPerpsAccountSnapshot) {
  setGlobal(updatePerpsMarket(buildGlobalWithPerpsSnapshot(snapshot), buildPerpsMarketFixture()));
  mockPerpsSnapshotReads(snapshot);

  TeactDOM.render(<WalletPositions />, root);
  await jest.advanceTimersByTimeAsync(100);
}

describe('the positions block of the Wallet\'s overview', () => {
  it('loads the positions once for an account without any', async () => {
    await renderWithSnapshot(EMPTY_PERPS_SNAPSHOT);
    await jest.advanceTimersByTimeAsync(2 * PERPS_REFRESH_INTERVAL);

    expect(getPerpsSnapshotReads()).toBe(1);
  });

  it('keeps reading them while some books are missing, which may hold positions the total balance leaves out',
    async () => {
      await renderWithSnapshot({ ...EMPTY_PERPS_SNAPSHOT, unavailableDexs: ['xyz'] });
      await jest.advanceTimersByTimeAsync(2 * PERPS_REFRESH_INTERVAL);

      expect(getPerpsSnapshotReads()).toBe(3);
    });

  it('keeps reading a position it does not list, as the total balance counts it', async () => {
    await renderWithSnapshot({ ...EMPTY_PERPS_SNAPSHOT, positions: [UNLISTED_POSITION], totalEquity: '100' });
    await jest.advanceTimersByTimeAsync(2 * PERPS_REFRESH_INTERVAL);

    expect(root.textContent).toBe('');
    expect(getPerpsSnapshotReads()).toBe(3);
  });
});
