import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';

import type { AgentHint } from '../../global/types';

import { pause } from '../../util/schedulers';

import AgentHints from './AgentHints';

describe('AgentHints', () => {
  const HINTS = [1, 2, 3, 4, 5].map((index): AgentHint => ({
    id: `hint-${index}`, langCode: 'en', title: `Hint ${index}`, subtitle: '', prompt: `Prompt ${index}`,
  }));
  const SNOW_HINT: AgentHint = {
    id: 'snow', langCode: 'en', title: 'Let it snow ❄️', subtitle: 'Let it snow ❄️', prompt: 'Let it snow ❄️',
  };
  const SUPPORT_LABEL = 'Contact support';
  let root: HTMLDivElement;

  beforeEach(() => {
    root = document.createElement('div');
    document.body.appendChild(root);
    window.ResizeObserver = class {
      observe() {}

      disconnect() {}
    } as unknown as typeof ResizeObserver;
    window.IntersectionObserver = class {
      observe() {}

      disconnect() {}
    } as unknown as typeof IntersectionObserver;
  });

  afterEach(() => {
    TeactDOM.render(undefined, root);
    root.remove();
  });

  it.each([
    ['without Contact Support, after four hints', false, ['Hint 1', 'Hint 2', 'Hint 3', 'Hint 4', SNOW_HINT.title]],
    ['with Contact Support, after three hints', true, ['Hint 1', 'Hint 2', 'Hint 3', SNOW_HINT.title, SUPPORT_LABEL]],
  ])('ends its five places with the trailing hint, before Contact Support: %s', async (_, hasSupport, labels) => {
    renderHints({ hints: HINTS, hasSupport });
    await pause(0);

    expect(getLabels()).toEqual(labels);
  });

  it('shows the trailing hint only once the hints have loaded', async () => {
    renderHints({ hints: [], hasSupport: true });
    await pause(0);
    expect(getLabels()).toEqual([SUPPORT_LABEL]);

    renderHints({ hints: HINTS.slice(0, 2), hasSupport: true });
    await pause(0);
    expect(getLabels()).toEqual(['Hint 1', 'Hint 2', SNOW_HINT.title, SUPPORT_LABEL]);
  });

  it('gives the tapped trailing hint to the hint handler', async () => {
    const onHintClick = jest.fn();
    renderHints({ hints: HINTS, onHintClick });
    await pause(0);

    const buttons = Array.from(root.querySelectorAll('button'));
    buttons.find((button) => button.textContent === SNOW_HINT.title)!.click();

    expect(onHintClick).toHaveBeenCalledWith(SNOW_HINT, expect.any(HTMLButtonElement));
  });

  function renderHints({ hints, hasSupport = false, onHintClick = jest.fn() }: {
    hints: AgentHint[];
    hasSupport?: boolean;
    onHintClick?: (hint: AgentHint, button: HTMLElement) => void;
  }) {
    TeactDOM.render(
      <AgentHints
        isOpen
        hints={hints}
        trailingHint={SNOW_HINT}
        onHintClick={onHintClick}
        onSupportClick={hasSupport ? jest.fn() : undefined}
      />,
      root,
    );
  }

  function getLabels() {
    return Array.from(root.querySelectorAll('button'), (button) => button.textContent);
  }
});
