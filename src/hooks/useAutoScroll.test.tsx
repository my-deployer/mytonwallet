import React, { useRef } from '../lib/teact/teact';
import TeactDOM from '../lib/teact/teact-dom';

import { pause } from '../util/schedulers';
import useAutoScroll from './useAutoScroll';

const INTERVAL = 40;
const SETTLE = 200;

describe('useAutoScroll', () => {
  const originalObserver = window.IntersectionObserver;
  let root: HTMLDivElement;
  let scrollTo: jest.Mock;

  beforeEach(() => {
    window.IntersectionObserver = class {
      observe() {}

      disconnect() {}
    } as unknown as typeof IntersectionObserver;
    root = document.createElement('div');
    document.body.appendChild(root);
    scrollTo = jest.fn();
  });

  afterEach(() => {
    TeactDOM.render(undefined, root);
    root.remove();
    window.IntersectionObserver = originalObserver;
    jest.restoreAllMocks();
  });

  it('scrolls by itself', async () => {
    await renderRow();

    expect(scrollTo).toHaveBeenCalled();
  });

  it.each([
    ['a hover', 'mouseenter'],
    ['a manual scroll', 'scroll'],
  ])('goes on after it was disabled in the middle of %s', async (_, eventName) => {
    await renderRow(true);
    await renderRow();
    // The scroll events right after an automatic scroll are taken for its own
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    getRow().dispatchEvent(new Event('scrollend'));
    getRow().dispatchEvent(new Event(eventName));
    await pause(SETTLE);
    scrollTo.mockClear();
    await pause(SETTLE);
    expect(scrollTo).not.toHaveBeenCalled();

    await renderRow(true);
    await renderRow();

    expect(scrollTo).toHaveBeenCalled();
  });

  async function renderRow(isDisabled = false) {
    TeactDOM.render(<Row isDisabled={isDisabled} />, root);
    getRow().scrollTo = scrollTo;
    await pause(SETTLE);
  }

  function getRow() {
    return root.querySelector<HTMLDivElement>('.row')!;
  }
});

function Row({ isDisabled }: { isDisabled: boolean }) {
  const ref = useRef<HTMLDivElement>();
  useAutoScroll({ containerRef: ref, itemSelector: '.item', interval: INTERVAL, isDisabled });

  return (
    <div ref={ref} className="row">
      <div className="item" />
      <div className="item" />
    </div>
  );
}
