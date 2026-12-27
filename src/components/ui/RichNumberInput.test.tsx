import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';

import { pause } from '../../util/schedulers';

import RichNumberInput from './RichNumberInput';

describe('RichNumberInput', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    root = document.createElement('div');
    document.body.append(root);
  });

  afterEach(() => {
    TeactDOM.render(undefined, root);
    root.remove();
  });

  async function render(props: { value: string; prefix?: string; suffix?: string }) {
    TeactDOM.render(<RichNumberInput id="amount" decimals={2} {...props} />, root);
    await pause(0);

    return root.querySelector<HTMLDivElement>('#amount')!;
  }

  function type(input: HTMLDivElement, text: string) {
    input.textContent = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('keeps a number being typed while its value is the same number', async () => {
    const input = await render({ value: '' });
    input.focus();

    type(input, '1.');
    await render({ value: '1' });

    expect(input.textContent).toBe('1.');
  });

  it('shows a value in another unit while the field keeps the focus, though its text starts the same', async () => {
    const input = await render({ value: '20', suffix: ' TOK' });
    input.focus();

    await render({ value: '2', prefix: '$' });

    expect(input.textContent).toBe('$2');
  });
});
