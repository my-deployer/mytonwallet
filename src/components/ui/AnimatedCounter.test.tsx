import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';

import { pause } from '../../util/schedulers';

import AnimatedCounter from './AnimatedCounter';

let root: HTMLDivElement;

beforeEach(() => {
  root = document.createElement('div');
  document.body.appendChild(root);
});

afterEach(() => {
  TeactDOM.render(undefined, root);
  root.remove();
});

async function renderText(text: string) {
  TeactDOM.render(<AnimatedCounter text={text} />, root);
  await pause(0);
}

it('rolls the characters that change between two values', async () => {
  await renderText('$11');
  await renderText('$12');

  // The changed character shows the old and the new digit while it rolls
  expect(root.textContent).toBe('$1212');
});

it('shows a value that replaces the dash of a value not loaded yet without the roll', async () => {
  await renderText('—');
  await renderText('$12');

  expect(root.textContent).toBe('$12');
});
