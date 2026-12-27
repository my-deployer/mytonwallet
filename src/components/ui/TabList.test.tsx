import '../../../tests/initFakeTimers';

import React, { useState } from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';

import TabList from './TabList';

const TABS = [
  { id: 'one', title: 'First' },
  { id: 'two', title: 'Second' },
  { id: 'three', title: 'Third' },
];

describe('reorderable TabList keyboard navigation', () => {
  let root: HTMLDivElement;
  let onReorder: jest.Mock;

  function Tabs() {
    const [selectedId, setSelectedId] = useState('one');

    return (
      <TabList
        tabs={TABS}
        activeTab={TABS.findIndex((tab) => tab.id === selectedId)}
        onSwitchTab={setSelectedId}
        onReorder={onReorder}
      />
    );
  }

  beforeEach(async () => {
    onReorder = jest.fn();
    root = document.createElement('div');
    document.body.appendChild(root);
    TeactDOM.render(<Tabs />, root);
    await jest.advanceTimersByTimeAsync(100);
    root.querySelector<HTMLElement>('[role="tab"]')!.focus();
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    root.remove();
  });

  async function press(key: string, shiftKey = false) {
    const event = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(event);
    await jest.advanceTimersByTimeAsync(100);

    expect(document.activeElement).toBe(root.querySelector('[role="tab"][aria-selected="true"]'));
    expect(root.querySelectorAll('[role="tab"][tabindex="0"]')).toHaveLength(1);

    return event;
  }

  it('selects and focuses adjacent tabs without a global hotkey', async () => {
    const event = await press('ArrowRight');
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement?.textContent).toBe('Second');

    await press('ArrowLeft');
    expect(document.activeElement?.textContent).toBe('First');
  });

  it('keeps Shift at the edge and reorders by id within the list', async () => {
    const event = await press('ArrowLeft', true);
    expect(event.defaultPrevented).toBe(false);
    expect(onReorder).not.toHaveBeenCalled();

    await press('ArrowRight', true);
    expect(onReorder).toHaveBeenCalledWith('one', 'two');
  });

  it('keeps focus and selection at both edges', async () => {
    await press('ArrowLeft');
    expect(document.activeElement?.textContent).toBe('First');

    await press('ArrowRight');
    await press('ArrowRight');
    expect(document.activeElement?.textContent).toBe('Third');

    await press('ArrowRight');
    expect(document.activeElement?.textContent).toBe('Third');
  });
});

describe('TabList with a fixed order', () => {
  let root: HTMLDivElement;

  function Tabs({ isKeyboardNavigable }: { isKeyboardNavigable?: boolean }) {
    const [selectedId, setSelectedId] = useState('one');

    return (
      <TabList
        tabs={TABS}
        activeTab={TABS.findIndex((tab) => tab.id === selectedId)}
        isKeyboardNavigable={isKeyboardNavigable}
        onSwitchTab={setSelectedId}
      />
    );
  }

  beforeEach(() => {
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    root.remove();
  });

  async function press(key: string, shiftKey = false) {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true }));
    await jest.advanceTimersByTimeAsync(100);
  }

  it('switches with the arrows and names the selected tab once it takes the keyboard', async () => {
    TeactDOM.render(<Tabs isKeyboardNavigable />, root);
    await jest.advanceTimersByTimeAsync(100);
    expect(root.querySelector('[role="tablist"]')).not.toBeNull();
    expect(root.querySelectorAll('[role="tab"]')).toHaveLength(TABS.length);
    expect(root.querySelector('[aria-keyshortcuts]')).toBeNull();

    root.querySelector<HTMLElement>('[role="tab"][tabindex="0"]')!.focus();
    await press('ArrowRight');
    const selected = root.querySelector('[role="tab"][aria-selected="true"]');
    expect(selected?.textContent).toBe('Second');
    expect(document.activeElement).toBe(selected);

    // There is nothing to reorder
    await press('ArrowRight', true);
    expect(root.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Second');
  });
});
