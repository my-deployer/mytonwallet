import '../../../../tests/initFakeTimers';
import '../../../global/actions/ui/misc';

import React, { useEffect as mockUseEffect } from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';
import { addActionHandler, getGlobal, setGlobal } from '../../../global';

import type { ApiYearRecap } from '../../../api/types';

import { INITIAL_STATE } from '../../../global/initialState';
import { selectIsYearRecapNeeded, selectYearRecap } from '../../../global/selectors';
import useYearRecapStories from './useYearRecapStories';

let mockCloseStories: NoneToVoidFunction | undefined;
// How many times the stories were made anew, each time with a page and pictures of their own
let mockStoriesCount = 0;
jest.mock('../YearRecapStories', () => ({
  __esModule: true,
  default: ({ isOpen, onClose }: { isOpen: boolean; onClose: NoneToVoidFunction }) => {
    mockCloseStories = onClose;
    mockUseEffect(() => {
      mockStoriesCount += 1;
    }, []);

    return isOpen ? 'the stories' : 'the stories close';
  },
}));
// What the browser rejects the import of a chunk with when it cannot be fetched
let mockLoadFailure: Error | undefined;
jest.mock('../helpers/fonts', () => ({
  loadRecapFonts: () => (mockLoadFailure ? Promise.reject(mockLoadFailure) : Promise.resolve({})),
}));

// jsdom has no focus, so the app would always be away from the screen
jest.mock('../../../hooks/useBackgroundMode', () => ({
  __esModule: true,
  default: jest.fn(),
  isBackgroundModeActive: () => false,
}));

const showError = jest.fn();
addActionHandler('showError', (global, actions, payload) => {
  showError(payload);
});

const ACCOUNT_ID = '0-mainnet';
const OTHER_ACCOUNT_ID = '1-mainnet';
const RECAP: ApiYearRecap = {
  year: 2026,
  swapCount: 1,
  topSwapTokenIds: [],
  sentCount: 0,
  receivedCount: 0,
  boughtStarCount: 0,
  giftCount: 0,
};

describe('useYearRecapStories', () => {
  let root: HTMLDivElement;
  let stories: ReturnType<typeof useYearRecapStories>;

  let isHomeActive: boolean;
  let accountId: string;

  function Home() {
    stories = useYearRecapStories(accountId, isHomeActive);

    return (
      <div>
        <div ref={stories.bannerRef} />
        {stories.renderStories()}
      </div>
    );
  }

  beforeEach(async () => {
    mockLoadFailure = undefined;
    mockStoriesCount = 0;
    isHomeActive = true;
    accountId = ACCOUNT_ID;
    showError.mockClear();
    jest.setSystemTime(new Date(2026, 11, 25, 12));
    setGlobal({
      ...INITIAL_STATE,
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: { ton: { address: 'EQ-account' } } } } },
      byAccountId: { [ACCOUNT_ID]: {
        yearRecap: { recap: RECAP, baseCurrency: 'USD', addressByChain: { ton: 'EQ-account' } },
      } },
    });
    root = document.createElement('div');
    document.body.appendChild(root);
    TeactDOM.render(<Home />, root);
    await jest.advanceTimersByTimeAsync(100);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(2000);
    root.remove();
  });

  it('notes the wallet as shown as its stories open, so that it asks for its year and shows it no more', async () => {
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)).toBeDefined();

    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toBe('the stories');
    expect(getGlobal().settings.byAccountId[ACCOUNT_ID].dismissedHomeBannerIds).toEqual(['year-recap-2026']);
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)).toBeUndefined();
    expect(selectIsYearRecapNeeded(getGlobal(), ACCOUNT_ID)).toBe(false);
  });

  it('keeps the banner under the open stories and lets it go once they have closed into it', async () => {
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);
    expect(stories.shownYear).toBe(2026);

    mockCloseStories!();
    await jest.advanceTimersByTimeAsync(500);
    expect(root.textContent).toBe('the stories close');
    expect(stories.shownYear).toBe(2026);

    await jest.advanceTimersByTimeAsync(600);
    expect(root.textContent).toBe('');
    expect(stories.shownYear).toBeUndefined();
  });

  it('makes the stories of another wallet anew when they open while the ones before them close', async () => {
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);
    expect(mockStoriesCount).toBe(1);

    // A dApp asks for another wallet, whose year is counted too
    const global = getGlobal();
    setGlobal({
      ...global,
      currentAccountId: OTHER_ACCOUNT_ID,
      accounts: { byId: {
        ...global.accounts!.byId,
        [OTHER_ACCOUNT_ID]: { type: 'mnemonic', byChain: { ton: { address: 'EQ-other' } } },
      } },
      byAccountId: {
        ...global.byAccountId,
        [OTHER_ACCOUNT_ID]: {
          yearRecap: { recap: RECAP, baseCurrency: 'USD', addressByChain: { ton: 'EQ-other' } },
        },
      },
    });
    accountId = OTHER_ACCOUNT_ID;
    TeactDOM.render(<Home />, root);
    await jest.advanceTimersByTimeAsync(100);
    expect(root.textContent).toBe('the stories close');

    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toBe('the stories');
    expect(mockStoriesCount).toBe(2);
  });

  it('tells of stories that failed to load after a tap, and leaves the wallet its year to open again', async () => {
    mockLoadFailure = new Error('Failed to fetch dynamically imported module');

    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toBe('');
    expect(showError).toHaveBeenCalledWith({ error: 'Failed to Load' });
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)).toBeDefined();

    mockLoadFailure = undefined;
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toBe('the stories');
  });

  it('says nothing of stories that failed to load when they were opening with no tap', async () => {
    mockLoadFailure = new Error('Failed to fetch dynamically imported module');

    void stories.openStories(true);
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toBe('');
    expect(showError).not.toHaveBeenCalled();
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)).toBeDefined();
  });

  it('opens the stories with no tap, and notes the wallet as shown', async () => {
    void stories.openStories(true);
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toBe('the stories');
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)).toBeUndefined();
  });

  it('waits ten seconds before stories that failed to load open with no tap again', async () => {
    mockLoadFailure = new Error('Failed to fetch dynamically imported module');
    void stories.openStories(true);
    await jest.advanceTimersByTimeAsync(100);
    mockLoadFailure = undefined;

    void stories.openStories(true);
    await jest.advanceTimersByTimeAsync(9000);
    expect(root.textContent).toBe('');

    await jest.advanceTimersByTimeAsync(1000);
    void stories.openStories(true);
    await jest.advanceTimersByTimeAsync(100);
    expect(root.textContent).toBe('the stories');
  });

  it('does not open the stories with no tap when the app was locked while they loaded', async () => {
    void stories.openStories(true);
    setGlobal({ ...getGlobal(), isAppLockActive: true });
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toBe('');
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)).toBeDefined();
  });

  it('does not open the stories with no tap when another screen is in front of Home', async () => {
    isHomeActive = false;
    TeactDOM.render(<Home />, root);
    await jest.advanceTimersByTimeAsync(100);

    void stories.openStories(true);
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toBe('');
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)).toBeDefined();
  });

  it('does not open the stories with no tap when the user left Home while they loaded', async () => {
    void stories.openStories(true);
    isHomeActive = false;
    TeactDOM.render(<Home />, root);
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toBe('');
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)).toBeDefined();
  });

  it('does not open the stories of a wallet that has seen them', async () => {
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);
    mockCloseStories!();
    await jest.advanceTimersByTimeAsync(1100);

    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toBe('');
  });
});
