import type { ApiPerpsAccountSnapshot } from '../../src/api/types';
import type { AccountState, GlobalState } from '../../src/global/types';

import { callApi } from '../../src/api';
import { INITIAL_STATE } from '../../src/global/initialState';
import { updatePerpsSnapshot } from '../../src/global/reducers/perps';

export const PERPS_ACCOUNT_ID = '0-mainnet';

export const EMPTY_PERPS_SNAPSHOT: ApiPerpsAccountSnapshot = {
  positions: [],
  totalEquity: '0',
  totalPnl: '0',
  timestamp: 1,
  unavailableDexs: [],
};

/** The current wallet has Futures, holds `snapshot` and has `accountState`, with `state` on top */
export function buildGlobalWithPerpsSnapshot(
  snapshot: ApiPerpsAccountSnapshot,
  state: Partial<GlobalState> = {},
  accountState: Partial<AccountState> = {},
) {
  return updatePerpsSnapshot({
    ...INITIAL_STATE,
    ...state,
    isFuturesEnabled: true,
    currentAccountId: PERPS_ACCOUNT_ID,
    accounts: {
      byId: {
        [PERPS_ACCOUNT_ID]: { type: 'mnemonic', byChain: { ton: { address: 'ton' }, arbitrum: { address: '0x1' } } },
      },
    } as GlobalState['accounts'],
    byAccountId: { [PERPS_ACCOUNT_ID]: accountState as AccountState },
  }, PERPS_ACCOUNT_ID, snapshot);
}

/** Every read of the positions answers `snapshot`, through the `callApi` that the test mocks */
export function mockPerpsSnapshotReads(snapshot: ApiPerpsAccountSnapshot) {
  jest.mocked(callApi).mockImplementation(((method: string) => Promise.resolve(
    method === 'perpsGetSnapshot' ? snapshot : undefined,
  )) as typeof callApi);
}

export function getPerpsSnapshotReads() {
  return jest.mocked(callApi).mock.calls.filter(([method]) => method === 'perpsGetSnapshot').length;
}
