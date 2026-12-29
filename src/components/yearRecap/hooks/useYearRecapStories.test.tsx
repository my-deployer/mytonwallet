import '../../../../tests/initFakeTimers';
import '../../../global/actions/ui/misc';

import type { ElementRef } from '../../../lib/teact/teact';
import React, { useEffect as mockUseEffect } from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';
import { addActionHandler, getActions, getGlobal, setGlobal } from '../../../global';

import type { ApiYearRecap } from '../../../api/types';

import { INITIAL_STATE } from '../../../global/initialState';
import { selectIsYearRecapBannerClosed, selectYearRecap } from '../../../global/selectors';
import useYearRecapStories from './useYearRecapStories';

let mockCloseStories: NoneToVoidFunction | undefined;
let mockSource: HTMLElement | undefined;
// How many times the stories were made anew, each time with a page and pictures of their own
let mockStoriesCount = 0;
jest.mock('../YearRecapStories', () => ({
  __esModule: true,
  default: ({ isOpen, sourceRef, onClose }: {
    isOpen: boolean;
    sourceRef: ElementRef<HTMLElement>;
    onClose: NoneToVoidFunction;
  }) => {
    mockCloseStories = onClose;
    mockSource = sourceRef.current;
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
  let accountId: string;
  let ownSourceRef: ElementRef<HTMLDivElement> | undefined;

  function Home() {
    stories = useYearRecapStories(accountId, ownSourceRef);

    return (
      <div>
        {selectIsYearRecapBannerClosed(getGlobal(), accountId)
          ? <div key="capsule" ref={stories.capsuleRef} className="capsule" />
          : <div key="banner" ref={stories.bannerRef} className="banner" />}
        {ownSourceRef && <div key="own" ref={ownSourceRef} className="own" />}
        {stories.renderStories()}
      </div>
    );
  }

  beforeEach(async () => {
    mockLoadFailure = undefined;
    mockStoriesCount = 0;
    accountId = ACCOUNT_ID;
    ownSourceRef = undefined;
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

  it('keeps the closing stories on the page for a second', async () => {
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);

    mockCloseStories!();
    await jest.advanceTimersByTimeAsync(500);
    expect(root.textContent).toBe('the stories close');
    expect(mockSource!.className).toBe('banner');

    await jest.advanceTimersByTimeAsync(600);
    expect(root.textContent).toBe('');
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

  it('opens the stories of a wallet that has seen them once more', async () => {
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);
    mockCloseStories!();
    await jest.advanceTimersByTimeAsync(1100);
    expect(root.textContent).toBe('');

    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toBe('the stories');
  });

  it('opens the stories out of the capsule on a wallet whose banner the user has closed before', async () => {
    void getActions().dismissHomeBanner({ accountId: ACCOUNT_ID, id: 'year-recap-banner-2026' });
    await jest.advanceTimersByTimeAsync(100);
    TeactDOM.render(<Home />, root);
    await jest.advanceTimersByTimeAsync(100);

    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toBe('the stories');
    expect(mockSource!.className).toBe('capsule');
  });

  it('opens the stories out of its own source whether the banner is closed or not', async () => {
    ownSourceRef = { current: undefined };
    TeactDOM.render(<Home />, root);
    void stories.openStories();
    void getActions().dismissHomeBanner({ accountId: ACCOUNT_ID, id: 'year-recap-banner-2026' });
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toBe('the stories');
    expect(mockSource!.className).toBe('own');
  });

  it('does not open the stories whose banner the user closes while they load', async () => {
    void stories.openStories();
    void getActions().dismissHomeBanner({ accountId: ACCOUNT_ID, id: 'year-recap-banner-2026' });
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toBe('');
  });
});
