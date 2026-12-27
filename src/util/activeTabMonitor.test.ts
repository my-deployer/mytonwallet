// The key is shared with the versions people still have open: a tab that checks another key never sees that such a
// version took over, and both write the wallet state
const STORAGE_KEY = 'mtw-active-tab';

describe('activeTabMonitor', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.resetModules();
    localStorage.clear();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('takes over from a tab of another version that started earlier', async () => {
    localStorage.setItem(STORAGE_KEY, 'earlier-tab');

    await import('./activeTabMonitor');

    expect(localStorage.getItem(STORAGE_KEY)).not.toBe('earlier-tab');
  });

  it('tells at once that a later tab has taken over', async () => {
    const { getIsTabReplaced } = await import('./activeTabMonitor');
    expect(getIsTabReplaced()).toBe(false);

    localStorage.setItem(STORAGE_KEY, 'later-tab');
    expect(getIsTabReplaced()).toBe(true);
  });

  it('steps down for a tab of another version that starts later', async () => {
    const { setActiveTabChangeListener } = await import('./activeTabMonitor');
    const onChange = jest.fn();
    setActiveTabChangeListener(onChange);

    jest.advanceTimersByTime(4000);
    expect(onChange).not.toHaveBeenCalled();

    localStorage.setItem(STORAGE_KEY, 'later-tab');
    jest.advanceTimersByTime(4000);
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
