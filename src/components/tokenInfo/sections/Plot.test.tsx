import type { VirtualElement } from '../../../lib/teact/teact';
import React from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';

import type { ApiHistoryList } from '../../../api/types';
import type { PlotAnnotations, PlotMarker } from './Plot';

import { pause } from '../../../util/schedulers';

import Plot from './Plot';

const PRICES: ApiHistoryList = [[1704067200, 200], [1704153600, 250], [1704240000, 300]];
const HOUR = 3600;
const HOURLY_PRICES: ApiHistoryList = Array.from({ length: 101 }, (_, index) => [
  PRICES[0][0] + index * HOUR, 200 + index,
]);

const originalResizeObserver = globalThis.ResizeObserver;

// The plot draws nothing until it knows its width
beforeAll(() => {
  globalThis.ResizeObserver = class {
    constructor(private callback: ResizeObserverCallback) {}

    observe() {
      this.callback([{ contentRect: { width: 300 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
    }

    unobserve() {}

    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterAll(() => {
  globalThis.ResizeObserver = originalResizeObserver;
});

async function renderPlot<T>(plot: VirtualElement, inspect: (root: HTMLElement) => T) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  try {
    TeactDOM.render(plot, root);
    await pause(50);

    return inspect(root);
  } finally {
    TeactDOM.render(undefined, root);
    root.remove();
  }
}

function renderSeriesOpacities(backfillCount: number) {
  return renderPlot(
    <Plot prices={PRICES} backfillCount={backfillCount} selectedIndex={-1} onSelectIndex={() => {}} />,
    (root) => {
      const paths = Array.from(root.querySelectorAll('path'));
      expect(paths.length).toBeGreaterThan(0);

      return paths.map((path) => path.closest('[opacity]')?.getAttribute('opacity') ?? '1');
    },
  );
}

it('draws a token-only series at full opacity', async () => {
  expect(new Set(await renderSeriesOpacities(0))).toEqual(new Set(['1']));
});

it('dims only the stock part of a series that has token prices', async () => {
  expect(new Set(await renderSeriesOpacities(1))).toEqual(new Set(['0.4', '1']));
});

it('dims the whole series when the token has no prices of its own', async () => {
  expect(new Set(await renderSeriesOpacities(PRICES.length))).toEqual(new Set(['0.4']));
});

function renderAnnotations(
  annotations: PlotAnnotations, inspect: (root: HTMLElement) => void, prices = PRICES,
) {
  return renderPlot(
    <Plot prices={prices} selectedIndex={-1} annotations={annotations} onSelectIndex={() => {}} />,
    inspect,
  );
}

function renderMarkerDetails(selectedIndex: number, markers: PlotMarker[]) {
  return renderPlot(
    <Plot
      prices={HOURLY_PRICES}
      selectedIndex={selectedIndex}
      annotations={{ markers, levels: [] }}
      renderMarkerDetails={(keys) => <span data-keys={keys.join(',')} />}
      onSelectIndex={() => {}}
    />,
    (root) => {
      const details = root.querySelector('[data-keys]');

      return {
        keys: details?.getAttribute('data-keys'),
        text: root.textContent,
        bubbleStyle: details?.parentElement!.getAttribute('style'),
      };
    },
  );
}

function makeTrade(key: string, hour: number, tone: PlotMarker['tone'] = 'positive'): PlotMarker {
  return { key, time: HOURLY_PRICES[hour][0], price: 250, tone };
}

/** The dots and the clusters, in the order of time. An hour takes 2.92 px. */
function getMarks(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>('[style^="left"]'), ({ style, textContent }) => (
    { left: parseFloat(style.left), top: parseFloat(style.top), count: textContent }
  ));
}

it('gathers trades that would overlap into a cluster with their number, at the place of the middle one', async () => {
  await renderAnnotations({
    markers: [
      makeTrade('alone', 20), makeTrade('first', 49), makeTrade('second', 50), makeTrade('third', 53, 'negative'),
    ],
    levels: [],
  }, (root) => {
    expect(getMarks(root).map(({ left, count }) => [Math.round(left), count])).toEqual([[62, ''], [150, '3']]);
  }, HOURLY_PRICES);
});

it('describes the three newest trades of a cluster from any point next to it, and counts the rest', async () => {
  const trades = [
    makeTrade('first', 48), makeTrade('second', 49), makeTrade('third', 50), makeTrade('fourth', 50),
    makeTrade('fifth', 51), makeTrade('away', 90),
  ];
  const before = await renderMarkerDetails(46, trades);
  const after = await renderMarkerDetails(53, trades);

  expect(before.keys).toBe('fifth,fourth,third');
  expect(before.text).toContain('+2');
  expect(after).toEqual(before);
});

it('describes all four trades of a cluster rather than counting the last one', async () => {
  const trades = [
    makeTrade('first', 48), makeTrade('second', 49), makeTrade('third', 50), makeTrade('fourth', 51),
  ];
  const { keys, text } = await renderMarkerDetails(50, trades);

  expect(keys).toBe('fourth,third,second,first');
  expect(text).not.toContain('+');
});

it('describes no trades away from the selection or without one', async () => {
  const trades = [makeTrade('at', 50)];

  expect((await renderMarkerDetails(70, trades)).keys).toBeUndefined();
  expect((await renderMarkerDetails(-1, trades)).keys).toBeUndefined();
});

it('gives the bubble only the room beside its mark, so it never covers it', async () => {
  // The mark stands at 150 px of 300, and the bubble 16 px away from it
  const { bubbleStyle } = await renderMarkerDetails(50, [makeTrade('at', 50)]);

  expect(bubbleStyle).toContain('left: 166px');
  expect(bubbleStyle).toContain('max-width: 134px');
});

it('hides the dot of the selection behind a trade on the line, and not beside a trade far off it', async () => {
  const linePrice = HOURLY_PRICES[50][1];
  const hasDot = (price: number) => renderPlot(
    <Plot
      prices={HOURLY_PRICES}
      selectedIndex={50}
      annotations={{ markers: [{ ...makeTrade('at', 50), price }], levels: [] }}
      renderMarkerDetails={() => undefined}
      onSelectIndex={() => {}}
    />,
    (root) => Boolean(root.querySelector('circle')),
  );

  expect(await hasDot(linePrice)).toBe(false);
  expect(await hasDot(linePrice + 100)).toBe(true);
});

it('keeps the bubble of a trade in place while the selection moves over the points next to it', async () => {
  const trades = [makeTrade('at', 50)];
  const before = await renderMarkerDetails(49, trades);
  const after = await renderMarkerDetails(52, trades);

  expect(before.keys).toBe('at');
  expect(after.keys).toBe('at');
  expect(after.bubbleStyle).toBe(before.bubbleStyle);
});

it('stands an event without a price on the smoothed line and a trade at its own price', async () => {
  const peak: ApiHistoryList = [[1704067200, 200], [1704153600, 300], [1704240000, 200]];
  const time = 1704153600;

  await renderAnnotations({ markers: [{ key: 'event', time, tone: 'positive' }], levels: [] }, (root) => {
    // The samples are drawn at 90, 4 and 90 px, and the line rounds the peak: (90 + 4 * 4 + 90) / 6
    expect(getMarks(root)[0].top).toBeCloseTo(32.7, 1);
  }, peak);
  await renderAnnotations({ markers: [{ key: 'trade', time, price: 300, tone: 'positive' }], levels: [] }, (root) => {
    expect(getMarks(root)[0].top).toBe(4);
  }, peak);
});

it('stands an event newer than the last price at the end of the line', async () => {
  await renderAnnotations({
    markers: [{ key: 'event', time: PRICES[2][0] + HOUR, tone: 'positive' }],
    levels: [],
  }, (root) => {
    expect(getMarks(root)).toEqual([{ left: 296, top: 4, count: '' }]);
  });
});

it('marks the events of the period and leaves out an earlier one', async () => {
  await renderAnnotations({
    markers: [
      { key: 'inside', time: 1704153600, price: 250, tone: 'positive' },
      { key: 'earlier', time: 1703980800, price: 210, tone: 'negative' },
    ],
    levels: [],
  }, (root) => {
    expect(getMarks(root)).toEqual([{ left: 150, top: 47, count: '' }]);
  });
});

it('stretches the plotted range to the price of an event, so a line at that price is not pinned', async () => {
  await renderAnnotations({
    markers: [{ key: 'event', time: 1704153600, price: 400, tone: 'positive' }],
    levels: [{ key: 'level', price: 400, label: 'Level' }],
  }, (root) => {
    expect(getMarks(root)).toHaveLength(1);
    expect(root.querySelector('.icon-chevron-down')).toBeNull();
    expect(root.querySelectorAll('line')).toHaveLength(1);
  });
});

it('pins the prices beyond the plotted range to its edges with a chevron and hides their lines', async () => {
  await renderAnnotations({
    markers: [],
    levels: [
      { key: 'above', price: 400, label: 'Above' },
      { key: 'inside', price: 250, label: 'Inside' },
      { key: 'below', price: 100, label: 'Below' },
    ],
  }, (root) => {
    const pinnedLabels = Array.from(
      root.querySelectorAll('.icon-chevron-down'),
      (chevron) => chevron.parentElement!.textContent,
    );

    expect(pinnedLabels.sort()).toEqual(['Above', 'Below']);
    expect(root.textContent).toContain('Inside');
    expect(root.querySelectorAll('line')).toHaveLength(1);
  });
});

it('pins a price above a flat series to the top edge', async () => {
  await renderAnnotations({
    markers: [],
    levels: [
      { key: 'above', price: 120, label: 'Above' },
      { key: 'flat', price: 100, label: 'Flat' },
    ],
  }, (root) => {
    const labelTops = Object.fromEntries(Array.from(
      root.querySelectorAll<HTMLElement>('[style*="top"]'),
      (label) => [label.textContent, parseFloat(label.style.top)],
    ));

    expect(labelTops.Above).toBeLessThan(labelTops.Flat);
  }, [[1704067200, 100]]);
});
