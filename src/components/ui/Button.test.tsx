import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';

import { waitForCondition } from '../../../tests/util/async';

import Button from './Button';

jest.mock('./Button.module.scss', () => ({
  loadingInit: 'loading-init',
  loadingStart: 'loading-start',
  loadingDots: 'loading-dots',
}));

describe('Button', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(() => {
    TeactDOM.render(undefined, root);
    root.remove();
  });

  it.each([false, undefined])('keeps the fading dots inside once `isLoading` turns %s', async (isLoading) => {
    TeactDOM.render(<Button isLoading>Continue</Button>, root);
    const button = root.querySelector('button')!;
    await waitForCondition(() => hasDots(button));

    TeactDOM.render(<Button isLoading={isLoading}>Continue</Button>, root);
    await waitForCondition(() => !button.classList.contains('loading-start'));
    expect(hasDots(button)).toBe(true);
    // The class that positions the button, which the dots fill
    expect(button.classList.contains('loading-init')).toBe(true);

    await waitForCondition(() => !hasDots(button));
  });
});

function hasDots(button: HTMLButtonElement) {
  return Boolean(button.querySelector('.loading-dots'));
}
