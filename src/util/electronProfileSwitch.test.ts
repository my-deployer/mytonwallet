import { switchAutoUpdates } from './electronProfileSwitch';

const mockShowError = jest.fn();
const mockPersistCache = jest.fn();
const mockHandOverUiCache = jest.fn(() => Promise.resolve());

jest.mock('../global', () => ({
  ...jest.requireActual('../global'),
  getActions: () => ({ showError: mockShowError }),
}));
jest.mock('../global/cache', () => ({ persistCache: () => mockPersistCache() }));
jest.mock('../global/helpers/errors', () => ({ getWalletSaveErrorMessage: () => 'Not saved' }));
jest.mock('./electronUiCache', () => ({ handOverUiCache: () => mockHandOverUiCache() }));

afterEach(() => {
  window.electron = undefined;
});

describe('switchAutoUpdates', () => {
  it('reports a UI cache that cannot be saved and does not ask the shell for the switch', async () => {
    const setIsAutoUpdateEnabled = jest.fn(() => Promise.resolve(true));
    window.electron = { setIsAutoUpdateEnabled };
    mockPersistCache.mockImplementationOnce(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });

    expect(await switchAutoUpdates(true)).toBeUndefined();

    expect(mockShowError).toHaveBeenCalledWith({ error: 'Not saved' });
    expect(mockHandOverUiCache).not.toHaveBeenCalled();
    expect(setIsAutoUpdateEnabled).not.toHaveBeenCalled();
  });
});
