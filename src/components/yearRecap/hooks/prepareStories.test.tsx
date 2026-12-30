import '../../../../tests/initFakeTimers';
import '../../../global/actions/ui/misc';

import React, { useEffect, useRef } from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';
import { addActionHandler, getGlobal, setGlobal, withGlobal } from '../../../global';

import type { ApiYearRecap } from '../../../api/types';
import type { GlobalState } from '../../../global/types';
import type { LangFn } from '../../../hooks/useLang';
import type { StoryRehearsal } from '../../common/stories/useStoryWindow';

import { ANIMATION_LEVEL_MIN } from '../../../config';
import { INITIAL_STATE } from '../../../global/initialState';
import { addChunkLoadErrorListener } from '../../../util/chunkLoading';
import { pause } from '../../../util/schedulers';
import useYearRecapStories from './useYearRecapStories';

import { LangProvider } from '../../../hooks/useLang';

jest.mock('../../../config', () => ({ ...jest.requireActual('../../../config'), APP_COMMIT_HASH: 'running' }));

let mockIsInertSupported = true;
jest.mock('../../../util/windowEnvironment', () => ({
  ...jest.requireActual('../../../util/windowEnvironment'),
  get IS_INERT_SUPPORTED() {
    return mockIsInertSupported;
  },
}));

let mockRehearsal: StoryRehearsal | undefined;
let mockStudio: unknown;
let mockShowStories: NoneToVoidFunction | undefined;
let mockCloseStories: NoneToVoidFunction | undefined;
jest.mock('../YearRecapStories', () => ({
  __esModule: true,
  default: ({
    isOpen, rehearsal, studio, onShow, onClose,
  }: {
    isOpen: boolean;
    rehearsal?: StoryRehearsal;
    studio: unknown;
    onShow: NoneToVoidFunction;
    onClose: NoneToVoidFunction;
  }) => {
    mockRehearsal = rehearsal;
    mockStudio = studio;
    if (isOpen) {
      mockShowStories = onShow;
      mockCloseStories = onClose;
    }

    return isOpen ? 'open' : 'closed';
  },
}));

let mockLoadFailure: Error | undefined;
let mockLoadTime = 0;
const mockPause = pause;
const mockLoadFonts = jest.fn();
jest.mock('../helpers/fonts', () => ({
  loadRecapFonts: async () => {
    mockLoadFonts();
    if (mockLoadTime) await mockPause(mockLoadTime);
    if (mockLoadFailure) {
      // As Vite does
      globalThis.dispatchEvent(Object.assign(new Event('vite:preloadError'), { payload: mockLoadFailure }));
      throw mockLoadFailure;
    }

    return {};
  },
}));

// jsdom has no WebGL
const mockStudios: { isDestroyed: boolean; canDraw: boolean; warmUp: jest.Mock }[] = [];
let mockCanHoldUpPage = true;
jest.mock('../helpers/studio', () => ({
  openRecapWorkshop: jest.fn(),
  RecapStudio: class {
    canHoldUpPage = mockCanHoldUpPage;

    isDestroyed = false;

    canDraw = true;

    warmUp = jest.fn(() => Promise.resolve());

    constructor() {
      mockStudios.push(this);
    }

    destroy() {
      this.isDestroyed = true;
    }
  },
}));

const onChunkLoadError = jest.fn();
addChunkLoadErrorListener(onChunkLoadError);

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

describe('prepareStories', () => {
  let root: HTMLDivElement;
  let stories: ReturnType<typeof useYearRecapStories>;
  let accountId: string;
  let isBannerShown: boolean;
  let isCardShown: boolean;
  let servedCommit: string;
  let langCode: string;

  interface HomeProps {
    preparedAccountId: string;
    isShown: boolean;
  }

  const Home = withGlobal<HomeProps>(selectAnimationLevel)(({
    preparedAccountId, isShown, animationLevel,
  }: HomeProps & ReturnType<typeof selectAnimationLevel>) => {
    stories = useYearRecapStories(preparedAccountId, animationLevel);
    const { prepareStories } = stories;
    useEffect(() => (
      isShown ? prepareStories() : undefined
    ), [preparedAccountId, isShown, prepareStories]);

    return (
      <div>
        <div ref={stories.bannerRef} className="banner" />
        {stories.renderStories()}
        {isCardShown && <Explore />}
      </div>
    );
  });

  const Explore = withGlobal(selectAnimationLevel)(({ animationLevel }: ReturnType<typeof selectAnimationLevel>) => {
    const cardRef = useRef<HTMLDivElement>();
    const { prepareStories, renderStories } = useYearRecapStories(accountId, animationLevel, cardRef);
    useEffect(() => prepareStories(), [prepareStories]);

    return <div ref={cardRef} className="card">{renderStories()}</div>;
  });

  beforeEach(async () => {
    mockRehearsal = undefined;
    mockLoadFailure = undefined;
    mockLoadTime = 0;
    mockCanHoldUpPage = true;
    mockIsInertSupported = true;
    mockStudios.length = 0;
    mockLoadFonts.mockClear();
    showError.mockClear();
    onChunkLoadError.mockClear();
    accountId = ACCOUNT_ID;
    isBannerShown = true;
    isCardShown = false;
    servedCommit = 'running';
    langCode = 'en';
    global.fetch = jest.fn(() => Promise.resolve({
      text: () => Promise.resolve(`commit=${servedCommit}\n`),
    } as Response));
    jest.setSystemTime(new Date(2026, 11, 25, 12));
    const account = { type: 'mnemonic' as const, byChain: { ton: { address: 'EQ-account' } } };
    const yearRecap = { recap: RECAP, baseCurrency: 'USD' as const, addressByChain: { ton: 'EQ-account' } };
    setGlobal({
      ...INITIAL_STATE,
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: account, [OTHER_ACCOUNT_ID]: account } },
      byAccountId: { [ACCOUNT_ID]: { yearRecap }, [OTHER_ACCOUNT_ID]: { yearRecap } },
    });
    root = document.createElement('div');
    document.body.appendChild(root);
    // jsdom has neither
    Object.assign(document, {
      elementFromPoint: (x: number) => root.querySelector(x ? '.card' : '.banner'), getAnimations: () => [],
    });
    render();
    await jest.advanceTimersByTimeAsync(20);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(2000);
    root.remove();
  });

  // It comes first, since the page remembers that the stories have got ready
  it('opens the stories at once, with nothing to show in between', async () => {
    await getReady();
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(40);

    expect(root.textContent).toBe('open');
    expect(mockStudio).toBe(mockStudios[0]);
    expect(mockStudios).toHaveLength(1);
    expect(stories.isLongOpening).toBe(false);
  });

  it('opens what has got ready for a double tap too', async () => {
    await getReady();
    void stories.openStories();
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(1000);

    expect(root.textContent).toBe('open');
    expect(mockStudios.map(({ isDestroyed }) => isDestroyed)).toEqual([false]);
  });

  it('has the device get ready beside the fonts for a user who does not wait', async () => {
    mockLoadTime = 1000;
    await jest.advanceTimersByTimeAsync(800);
    expect(mockStudios[0].warmUp).not.toHaveBeenCalled();
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(20);

    expect(mockStudios).toHaveLength(1);
    expect(mockStudios[0].warmUp).toHaveBeenCalledWith();
  });

  it('has the device get ready at once for a user who opens the stories while the page still moves', async () => {
    global.fetch = jest.fn(async () => {
      await pause(200);
      window.dispatchEvent(new Event('scroll'));

      return { text: () => Promise.resolve('commit=running\n') } as Response;
    });
    await jest.advanceTimersByTimeAsync(900);
    expect(mockLoadFonts).toHaveBeenCalledTimes(1);
    expect(mockStudios).toHaveLength(0);
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(20);

    expect(mockStudios).toHaveLength(1);
    expect(mockStudios[0].warmUp).toHaveBeenCalledWith();
  });

  it('leaves the page alone until it is at rest', async () => {
    for (let i = 0; i < 20; i++) {
      window.dispatchEvent(new Event('scroll'));
      await jest.advanceTimersByTimeAsync(100);
    }
    expect(mockLoadFonts).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1000);
    expect(mockLoadFonts).toHaveBeenCalledTimes(1);
    expect(stories.isOpening).toBe(false);
  });

  it('has the window get ready, and keeps the stories for as long as they are not opened', async () => {
    await jest.advanceTimersByTimeAsync(1000);
    expect(root.textContent).toBe('closed');
    expect(mockRehearsal).toBeDefined();

    mockRehearsal!.onEnd();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(mockRehearsal).toBeUndefined();
    expect(root.textContent).toBe('closed');
    expect(mockStudios[0].isDestroyed).toBe(false);
  });

  it('lets the work go on without a rest once the user opens the stories', async () => {
    await jest.advanceTimersByTimeAsync(1000);
    window.dispatchEvent(new Event('scroll'));
    const onRest = jest.fn();
    void mockRehearsal!.waitForRest()?.then(onRest);
    await jest.advanceTimersByTimeAsync(20);
    expect(onRest).not.toHaveBeenCalled();

    void stories.openStories();
    await jest.advanceTimersByTimeAsync(40);
    expect(onRest).toHaveBeenCalled();
    expect(root.textContent).toBe('open');
    expect(mockRehearsal).toBeUndefined();
    expect(mockStudios).toHaveLength(1);
  });

  it('goes on with what is loading when the user opens the stories meanwhile', async () => {
    mockLoadTime = 1000;
    await jest.advanceTimersByTimeAsync(1000);
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);
    expect(stories.isOpening).toBe(true);

    await jest.advanceTimersByTimeAsync(1000);
    expect(root.textContent).toBe('open');
    expect(mockStudios).toHaveLength(1);
    expect(mockStudios[0].isDestroyed).toBe(false);
  });

  it('keeps a failure to itself, and loads the stories again after a tap', async () => {
    mockLoadFailure = new Error('Failed to fetch dynamically imported module');
    await jest.advanceTimersByTimeAsync(1000);
    expect(mockLoadFonts).toHaveBeenCalledTimes(1);
    expect(showError).not.toHaveBeenCalled();
    expect(onChunkLoadError).not.toHaveBeenCalled();

    void stories.openStories();
    await jest.advanceTimersByTimeAsync(200);
    expect(showError).toHaveBeenCalledTimes(1);
    expect(onChunkLoadError).toHaveBeenCalled();

    mockLoadFailure = undefined;
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(200);
    expect(root.textContent).toBe('open');
  });

  it.each([
    ['before the page is at rest', 100],
    ['while they load', 1000],
    ['once they have loaded', 3000],
  ])('is done with the stories when nothing can open them any more, %s', async (_, delay) => {
    mockLoadTime = 1000;
    await jest.advanceTimersByTimeAsync(delay);
    isBannerShown = false;
    render();
    await jest.advanceTimersByTimeAsync(3000);

    expect(root.textContent).toBe('');
    expect(mockStudios.every(({ isDestroyed }) => isDestroyed)).toBe(true);
    expect(mockStudios).toHaveLength(delay > 500 ? 1 : 0);
  });

  it('is done with the stories when nothing can open them any more before the page has rendered them', async () => {
    const stopPreparing = stories.prepareStories();
    while (!mockStudios.length) await jest.advanceTimersByTimeAsync(1);
    stopPreparing();
    await jest.advanceTimersByTimeAsync(1000);

    expect(mockStudios.map(({ isDestroyed }) => isDestroyed)).toEqual([true]);
  });

  it('loads the stories anew when the device has taken away what they are drawn with', async () => {
    await getReady();
    mockStudios[0].canDraw = false;
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toBe('open');
    expect(mockStudios.map(({ isDestroyed }) => isDestroyed)).toEqual([true, false]);
  });

  it('loads nothing before a tap when the host does not serve this build', async () => {
    servedCommit = 'newer';
    await jest.advanceTimersByTimeAsync(3000);
    expect(mockLoadFonts).not.toHaveBeenCalled();

    void stories.openStories();
    await jest.advanceTimersByTimeAsync(200);
    expect(root.textContent).toBe('open');
  });

  it('takes the window off a page that is not at rest for long, and back on once it is', async () => {
    await jest.advanceTimersByTimeAsync(1000);
    window.dispatchEvent(new Event('scroll'));
    void mockRehearsal!.waitForRest();
    for (let i = 0; i < 20; i++) {
      window.dispatchEvent(new Event('scroll'));
      await jest.advanceTimersByTimeAsync(100);
    }
    expect(mockRehearsal).toBeUndefined();
    expect(mockStudios[0].isDestroyed).toBe(false);

    await jest.advanceTimersByTimeAsync(1000);
    expect(mockRehearsal).toBeDefined();
    expect(mockStudios).toHaveLength(1);
  });

  it('keeps one set of stories ready on a page with two places to open them from', async () => {
    await getReady();
    await showCard();
    await jest.advanceTimersByTimeAsync(300);
    expect(mockStudios.map(({ isDestroyed }) => isDestroyed)).toEqual([false]);

    await getReady();
    await jest.advanceTimersByTimeAsync(5000);
    expect(mockStudios.map(({ isDestroyed }) => isDestroyed)).toEqual([true, false]);

    isCardShown = false;
    render();
    await getReady();
    expect(mockStudios.map(({ isDestroyed }) => isDestroyed)).toEqual([true, true, false]);
  });

  it('is done with the set of the other place once the stories are on the screen', async () => {
    await getReady();
    await showCard();
    await getReady();
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(200);
    expect(mockStudios.map(({ isDestroyed }) => isDestroyed)).toEqual([true, false, false]);

    mockShowStories!();
    await jest.advanceTimersByTimeAsync(3000);
    expect(root.textContent).toBe('open');
    expect(mockStudios.map(({ isDestroyed }) => isDestroyed)).toEqual([true, true, false]);
  });

  it('leaves the open stories alone when their banner leaves the page and comes back', async () => {
    await getReady();
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);
    for (const isShown of [false, true]) {
      isBannerShown = isShown;
      render();
      await jest.advanceTimersByTimeAsync(3000);
    }

    expect(root.textContent).toBe('open');
    expect(mockStudios.map(({ isDestroyed }) => isDestroyed)).toEqual([false]);
  });

  it('gets the stories of another wallet ready anew', async () => {
    await getReady();
    accountId = OTHER_ACCOUNT_ID;
    setGlobal({ ...getGlobal(), currentAccountId: OTHER_ACCOUNT_ID });
    render();
    await getReady();
    expect(mockStudios).toHaveLength(2);
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);

    expect(root.textContent).toBe('open');
    expect(mockStudios.map(({ isDestroyed }) => isDestroyed)).toEqual([true, false]);
  });

  it('gets the stories of another wallet ready when the last ones were about to open', async () => {
    mockLoadTime = 1000;
    await jest.advanceTimersByTimeAsync(20);
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(300);
    accountId = OTHER_ACCOUNT_ID;
    setGlobal({ ...getGlobal(), currentAccountId: OTHER_ACCOUNT_ID });
    render();
    await jest.advanceTimersByTimeAsync(4000);

    expect(root.textContent).toBe('closed');
    expect(mockStudios.map(({ isDestroyed }) => isDestroyed)).toEqual([true, false]);
  });

  it('gets the stories ready anew when the user turns the motion off', async () => {
    await jest.advanceTimersByTimeAsync(1000);
    const global = getGlobal();
    setGlobal({ ...global, settings: { ...global.settings, animationLevel: ANIMATION_LEVEL_MIN } });
    await jest.advanceTimersByTimeAsync(2000);

    expect(mockRehearsal).toBeUndefined();
    expect(mockStudios.map(({ isDestroyed }) => isDestroyed)).toEqual([true, false]);
    expect(mockStudios[1].warmUp).toHaveBeenCalled();
  });

  it('gets the stories ready anew when the user switches the language', async () => {
    await getReady();
    langCode = 'ru';
    render();
    await getReady();
    expect(mockStudios.map(({ isDestroyed }) => isDestroyed)).toEqual([true, false]);

    void stories.openStories();
    await jest.advanceTimersByTimeAsync(40);
    expect(root.textContent).toBe('open');
    expect(mockStudio).toBe(mockStudios[1]);
  });

  it('gets the stories ready again after they have closed', async () => {
    await getReady();
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(100);
    mockShowStories!();
    mockCloseStories!();
    await jest.advanceTimersByTimeAsync(1100);
    expect(root.textContent).toBe('');
    expect(mockStudios[0].isDestroyed).toBe(true);

    await getReady();
    void stories.openStories();
    await jest.advanceTimersByTimeAsync(40);
    expect(root.textContent).toBe('open');
    expect(mockStudio).toBe(mockStudios[1]);
    expect(mockStudios).toHaveLength(2);
  });

  it.each([
    ['the browser shows the page apart from the stories', () => {
      mockCanHoldUpPage = false;
    }],
    ['the focus would get into the unseen window', () => {
      mockIsInertSupported = false;
    }],
    ['nothing flies', () => {
      const global = getGlobal();
      setGlobal({ ...global, settings: { ...global.settings, animationLevel: ANIMATION_LEVEL_MIN } });
    }],
  ])('gets only the pages ready where %s', async (_, set) => {
    set();
    await jest.advanceTimersByTimeAsync(1000);

    expect(root.textContent).toBe('closed');
    expect(mockRehearsal).toBeUndefined();
    expect(mockStudios[0].warmUp).toHaveBeenCalled();
  });

  function render() {
    const lang = Object.assign((key: string) => key, { code: langCode }) as LangFn;
    TeactDOM.render(
      <LangProvider value={{ lang }}><Home preparedAccountId={accountId} isShown={isBannerShown} /></LangProvider>,
      root,
    );
  }

  async function showCard() {
    isCardShown = true;
    render();
    await jest.advanceTimersByTimeAsync(20);
    jest.spyOn(root.querySelector('.card')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 0, 10, 10));
  }

  async function getReady() {
    await jest.advanceTimersByTimeAsync(1000);
    mockRehearsal!.onEnd();
    await jest.advanceTimersByTimeAsync(100);
  }
});
