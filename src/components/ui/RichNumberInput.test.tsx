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

  async function render(props: {
    value: string;
    prefix?: string;
    suffix?: string;
    onChange?: (value?: string) => void;
  }) {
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

  describe('gives the form the number it shows', () => {
    it.each([
      ['1,000.50', '1000.50'],
      ['1.000,50', '1000.50'],
      ['1,000,000', '1000000'],
      ['1.000.000', '1000000'],
      ['12,345,678.9', '12345678.9'],
      ['1 000,50', '1000.50'],
      ['٣٬٠٠٠٫٥', '3000.5'],
    ])('for a pasted %s', async (pasted, expected) => {
      const onChange = jest.fn();
      const input = await render({ value: '5', onChange });
      input.focus();

      type(input, pasted);

      expect(onChange.mock.calls).toEqual([[expected]]);
      expect(input.textContent).toBe(expected);
    });

    it.each(['1.2.3', '1,00.50', '1,000.50.25', '1.000,'])('for a pasted %s that is no number', async (pasted) => {
      const onChange = jest.fn();
      const input = await render({ value: '5', onChange });
      input.focus();

      type(input, pasted);

      expect(onChange).not.toHaveBeenCalled();
      expect(input.textContent).toBe('5');
    });

    // The new separator would make the number a thousand times bigger, or ten
    it.each([
      ['1.5', '1.5.'],
      ['1.5', '1.5,'],
      ['1.23', '1.2.3'],
      ['1.23', '1.2,3'],
      ['1.234567', '1.234.567'],
      ['1.2345', '1.234,5'],
    ])('for %s when a second separator makes it %s', async (value, typed) => {
      const onChange = jest.fn();
      const input = await render({ value, onChange });
      input.focus();
      const text = input.textContent;

      type(input, typed);

      expect(onChange).not.toHaveBeenCalled();
      expect(input.textContent).toBe(text);
    });

    it('for a lone point typed over an amount', async () => {
      const onChange = jest.fn();
      const input = await render({ value: '5', onChange });
      input.focus();

      type(input, '.');
      expect(onChange).toHaveBeenLastCalledWith('');

      await render({ value: '', onChange });
      expect(input.textContent).toBe('.');

      type(input, '.5');
      expect(onChange).toHaveBeenLastCalledWith('.5');
    });

    it.each([
      ['USDC.e', '1', '1.5', '1.5'],
      ['1INCH', '1', '12', '12'],
      ['XAUt0', '1', '12', '12'],
    ])('for a token named %s', async (suffix, value, typed, expected) => {
      const onChange = jest.fn();
      const input = await render({ value, suffix, onChange });
      input.focus();
      expect(input.textContent).toBe(`${value}\u2009${suffix}`);

      type(input, `${typed}\u2009${suffix}`);

      expect(onChange.mock.calls).toEqual([[expected]]);
      expect(input.textContent).toBe(`${expected}\u2009${suffix}`);
    });

    it('for a digit typed after the token and a Backspace in its name', async () => {
      const onChange = jest.fn();
      const input = await render({ value: '1', suffix: '1INCH', onChange });
      input.focus();

      type(input, '1\u20091INC');
      expect(onChange).not.toHaveBeenCalled();
      expect(input.textContent).toBe('1\u20091INCH');

      type(input, '1\u20091INCH2');
      expect(onChange.mock.calls).toEqual([['12']]);
    });
  });
});
