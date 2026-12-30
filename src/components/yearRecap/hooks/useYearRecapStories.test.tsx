import '../../../../tests/initFakeTimers';
import '../../../global/actions/ui/misc';

import type { ElementRef } from '../../../lib/teact/teact';
import React, { useEffect as mockUseEffect } from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';
import { addActionHandler, getActions, getGlobal, setGlobal, withGlobal } from '../../../global';

import type { ApiYearRecap } from '../../../api/types';
import type { GlobalState } from '../../../global/types';

import { ANIMATION_LEVEL_MIN } from '../../../config';
import { INITIAL_STATE } from '../../../global/initialState';
import { selectIsYearRecapBannerClosed, selectYearRecap } from '../../../global/selectors';
import { pause } from '../../../util/schedulers';
import useYearRecapStories from './useYearRecapStories';

import Modal from '../../ui/Modal';

let mockCloseStories: NoneToVoidFunction | undefined;
let mockSourceCopy: HTMLElement | undefined;
let mockShowStories: NoneToVoidFunction | undefined;
let mockSource: HTMLElement | undefined;
// How many times the stories were made anew, each time with a page and pictures of their own
let mockStoriesCount = 0;
let mockFonts: AnyLiteral | undefined;
// The chunk itself, which the browser asks for again after it could not be fetched
let mockHasNoChunk = false;
jest.mock('../YearRecapStories', () => {
  if (mockHasNoChunk) throw new Error('Failed to fetch dynamically imported module');

  return {
    __esModule: true,
    default: ({
      isOpen, fonts, sourceRef, sourceCopy, onShow, onClose,
    }: {
      isOpen: boolean;
      fonts: AnyLiteral;
      sourceRef: ElementRef<HTMLElement>;
      sourceCopy?: HTMLElement;
      onShow: NoneToVoidFunction;
      onClose: NoneToVoidFunction;
    }) => {
      mockCloseStories = onClose;
      mockSourceCopy = sourceCopy;
      mockShowStories = onShow;
      mockFonts = fonts;
      mockSource = sourceRef.current;
      mockUseEffect(() => {
        mockStoriesCount += 1;
      }, []);

      return isOpen ? 'the stories' : 'the stories close';
    },
  };
});
// What the browser rejects the import of a chunk with when it cannot be fetched
let mockLoadFailure: Error | undefined;
let mockLoadTime = 0;
const mockPause = pause;
jest.mock('../helpers/fonts', () => ({
  loadRecapFonts: async () => {
    if (mockLoadFailure) throw mockLoadFailure;
    if (mockLoadTime) await mockPause(mockLoadTime);

    return {};
  },
}));

// jsdom has no WebGL
const mockWarmUp = jest.fn(() => Promise.resolve());
const mockDestroyStudio = jest.fn();
jest.mock('../helpers/studio', () => ({
  openRecapWorkshop: jest.fn(),
  RecapStudio: class {
    warmUp = () => mockWarmUp();

    destroy = () => mockDestroyStudio();
  },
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

function selectAnimationLevel(global: GlobalState) {
  return { animationLevel: global.settings.animationLevel };
}

describe('useYearRecapStories', () => {
  let root: HTMLDivElement;
  let stories: ReturnType<typeof useYearRecapStories>;
  let accountId: string;
  let ownSourceRef: ElementRef<HTMLDivElement> | undefined;

  const Home = withGlobal(selectAnimationLevel)(({ animationLevel }: ReturnType<typeof selectAnimationLevel>) => {
    stories = useYearRecapStories(accountId, animationLevel, ownSourceRef);

    return (
      <div>
        {selectIsYearRecapBannerClosed(getGlobal(), accountId)
          ? <div key="capsule" ref={stories.capsuleRef} className="capsule" />
          : <div key="banner" ref={stories.bannerRef} className="banner" />}
        {ownSourceRef && <div key="own" ref={ownSourceRef} className="own" />}
        {stories.renderStories()}
      </div>
    );
  });

  beforeEach(async () => {
    mockLoadFailure = undefined;
    mockLoadTime = 0;
    mockStoriesCount = 0;
    accountId = ACCOUNT_ID;
    ownSourceRef = undefined;
    showError.mockClear();
    mockWarmUp.mockClear();
    mockDestroyStudio.mockClear();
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

  // This one and the next come first, since the page remembers that the stories have opened
  it('stops showing that the stories open when they fail to load again at once', async () => {
    mockHasNoChunk = true;
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);
    expect(showError).toHaveBeenCalledTimes(1);

    // The loader still keeps the failure
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(1000);
    expect(showError).toHaveBeenCalledTimes(2);
    expect(stories.isOpening).toBe(false);
    expect(stories.isLongOpening).toBe(false);

    mockHasNoChunk = false;
    await jest.advanceTimersByTimeAsync(5000);
  });

  it('shows at once that the stories open for the first time, before the device has work to do', async () => {
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(40);
    expect(stories.isLongOpening).toBe(true);
    expect(mockWarmUp).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(60);
    expect(mockWarmUp).toHaveBeenCalledTimes(1);
    mockShowStories!();
    await jest.advanceTimersByTimeAsync(100);
    expect(stories.isLongOpening).toBe(false);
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

  it('keeps what the pages are drawn with until the closed stories leave the page', async () => {
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);
    mockCloseStories!();
    await jest.advanceTimersByTimeAsync(700);
    expect(mockDestroyStudio).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(400);
    expect(mockDestroyStudio).toHaveBeenCalledTimes(1);
  });

  it('makes the device ready once for a double tap', async () => {
    void stories.openStories();
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toBe('the stories');
    expect(mockWarmUp).toHaveBeenCalledTimes(1);
  });

  it('leaves it to the window to wait for the device', async () => {
    mockWarmUp.mockImplementationOnce(() => new Promise(() => {}));
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);

    expect(mockWarmUp).toHaveBeenCalledTimes(1);
    expect(root.textContent).toBe('the stories');
  });

  it.each([
    ['at once', 0],
    ['for long', 400],
  ])('shows a long opening once, a while after the tap and to its end, when it loads %s', async (_, loadTime) => {
    await openForTheFirstTime();
    mockLoadTime = loadTime;
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(200);
    expect(stories.isOpening).toBe(true);
    expect(stories.isLongOpening).toBe(false);

    await jest.advanceTimersByTimeAsync(100);
    for (let time = 0; time < 700; time += 20) {
      await jest.advanceTimersByTimeAsync(20);
      expect(stories.isOpening).toBe(true);
      expect(stories.isLongOpening).toBe(true);
    }
    expect(root.textContent).toBe('the stories');

    mockShowStories!();
    await jest.advanceTimersByTimeAsync(1000);
    expect(stories.isOpening).toBe(false);
    expect(stories.isLongOpening).toBe(false);
  });

  it.each([
    ['they close', () => mockCloseStories!()],
    ['the wallet changes', () => {
      accountId = OTHER_ACCOUNT_ID;
      TeactDOM.render(<Home />, root);
    }],
  ])('ends the opening of stories that have not come on the screen once %s', async (_, end) => {
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(400);
    expect(stories.isLongOpening).toBe(true);

    end();
    await jest.advanceTimersByTimeAsync(100);
    expect(stories.isOpening).toBe(false);
    expect(stories.isLongOpening).toBe(false);
  });

  it('shows nothing of a quick opening', async () => {
    await openForTheFirstTime();
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(200);
    mockShowStories!();

    await jest.advanceTimersByTimeAsync(1000);
    expect(stories.isLongOpening).toBe(false);
  });

  it('gives the window the source as it was at the tap', async () => {
    mockLoadTime = 400;
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(300);
    stories.bannerRef.current!.classList.add('loading');
    await jest.advanceTimersByTimeAsync(200);

    expect(mockSource!.className).toBe('banner loading');
    expect(mockSourceCopy!.className).toBe('banner');
  });

  it('opens the stories only once the device is ready to draw them when nothing flies', async () => {
    const global = getGlobal();
    setGlobal({ ...global, settings: { ...global.settings, animationLevel: ANIMATION_LEVEL_MIN } });
    await jest.advanceTimersByTimeAsync(100);
    let finishWarmUp!: NoneToVoidFunction;
    const warmingUp = new Promise<void>((resolve) => {
      finishWarmUp = resolve;
    });
    mockWarmUp.mockReturnValueOnce(warmingUp).mockReturnValueOnce(warmingUp);
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(500);
    expect(stories.isOpening).toBe(true);
    expect(root.textContent).toBe('');

    finishWarmUp();
    await jest.advanceTimersByTimeAsync(100);
    expect(root.textContent).toBe('the stories');
  });

  it('opens the stories that have not left the page yet with the same fonts, which they are drawn with', async () => {
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);
    const fonts = mockFonts;
    mockCloseStories!();
    await jest.advanceTimersByTimeAsync(700);

    void stories.openStories();
    await jest.advanceTimersByTimeAsync(2000);

    expect(root.textContent).toBe('the stories');
    expect(mockStoriesCount).toBe(1);
    expect(mockFonts).toBe(fonts);
  });

  it('opens the stories at any moment around the one when the closed ones leave the page', async () => {
    for (let delay = 960; delay <= 1060; delay += 4) {
      void stories.openStories();
      await jest.advanceTimersByTimeAsync(100);
      mockCloseStories!();
      await jest.advanceTimersByTimeAsync(delay);

      void stories.openStories();
      await jest.advanceTimersByTimeAsync(100);
      expect([delay, root.textContent]).toEqual([delay, 'the stories']);

      mockCloseStories!();
      await jest.advanceTimersByTimeAsync(2000);
    }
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
    // What the stories of the first wallet were drawn with goes with them
    expect(mockWarmUp).toHaveBeenCalledTimes(2);
    expect(mockDestroyStudio).toHaveBeenCalledTimes(1);
  });

  it('tells of stories that failed to load after a tap, and leaves the wallet its year to open again', async () => {
    mockLoadFailure = new Error('Failed to fetch dynamically imported module');

    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toBe('');
    expect(showError).toHaveBeenCalledWith({ error: 'Failed to Load' });
    expect(selectYearRecap(getGlobal(), ACCOUNT_ID)).toBeDefined();
    expect(mockDestroyStudio).toHaveBeenCalledTimes(1);
    expect(stories.isOpening).toBe(false);

    mockLoadFailure = undefined;
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toBe('the stories');
  });

  it('ends the opening when the stories fail with an error of their own', async () => {
    mockLoadFailure = new Error('A fault of the module');

    const opening = stories.openStories().catch((err) => err);
    await jest.advanceTimersByTimeAsync(1000);

    expect(await opening).toBe(mockLoadFailure);
    expect(stories.isOpening).toBe(false);
    expect(stories.isLongOpening).toBe(false);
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
    // Its picture may still be loading at the tap, and it shows nothing of the opening
    expect(mockSourceCopy).toBeUndefined();
  });

  it('does not open the stories under a dialog that the user opens while they load', async () => {
    void stories.openStories();
    const modalRoot = document.createElement('div');
    document.body.append(modalRoot, Object.assign(document.createElement('div'), { id: 'portals' }));
    TeactDOM.render(<Modal isOpen onClose={jest.fn()}>Receive</Modal>, modalRoot);
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toBe('');
    expect(mockDestroyStudio).toHaveBeenCalledTimes(1);
    expect(stories.isOpening).toBe(false);
    TeactDOM.render(undefined, modalRoot);
    await jest.advanceTimersByTimeAsync(1000);
  });

  it('does not open the stories whose banner the user closes while they load', async () => {
    void stories.openStories();
    void getActions().dismissHomeBanner({ accountId: ACCOUNT_ID, id: 'year-recap-banner-2026' });
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toBe('');
    expect(mockDestroyStudio).toHaveBeenCalledTimes(1);
    expect(stories.isOpening).toBe(false);
  });

  /** Opens and closes the stories, which the page remembers */
  async function openForTheFirstTime() {
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);
    mockShowStories!();
    mockCloseStories!();
    await jest.advanceTimersByTimeAsync(2000);
  }
});
