import React, { useState } from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';

import { rafPromise } from '../../util/schedulers';

import InputMnemonic from './InputMnemonic';

const SCHEDULED_WORK_MS = 50;
const WORDLIST = ['kangaroo', 'keen', 'ketchup'];
const WORD = 'kangaroo';
const PREFIX = 'k';

jest.mock('../../api', () => ({
  callApi: jest.fn((name: string) => Promise.resolve(name === 'getMnemonicWordList' ? WORDLIST : undefined)),
}));
// Jest stubs stylesheets, and the arrow keys find the suggestions by their class
jest.mock('../ui/SuggestionList.module.scss', () => ({
  __esModule: true,
  default: { suggestion: 'suggestion' },
}));
jest.mock('../../hooks/useLang', () => ({
  __esModule: true,
  default: () => Object.assign((key: string) => key, { code: 'en', isRtl: false }),
}));

let root: HTMLDivElement;
let firstField: HTMLInputElement;
let secondField: HTMLInputElement;
const onEnter = jest.fn();

// Imports schedule a frame, and state updates would wait for it if fake timers started first
beforeAll(() => rafPromise());

beforeEach(async () => {
  jest.useFakeTimers();
  onEnter.mockClear();
  root = document.createElement('div');
  document.body.append(root);
  TeactDOM.render(<WordFields />, root);
  await jest.advanceTimersByTimeAsync(SCHEDULED_WORK_MS);
  [firstField, secondField] = Array.from(root.querySelectorAll('input'));
});

afterEach(async () => {
  TeactDOM.render(undefined, root);
  await jest.advanceTimersByTimeAsync(SCHEDULED_WORK_MS);
  root.remove();
  jest.useRealTimers();
});

it('moves the focus to the next field on Enter while the typed word is suggested', async () => {
  firstField.focus();
  await typeInto(firstField, WORD);
  expect(root.querySelector('[role="option"]')?.textContent).toBe(WORD);

  await pressKey(firstField, 'Enter');

  expect(document.activeElement).toBe(secondField);
  expect(firstField.value).toBe(WORD);
});

it('fills the field with the suggestion highlighted by the arrow keys on Enter', async () => {
  firstField.focus();
  await typeInto(firstField, PREFIX);
  await pressKey(firstField, 'ArrowDown');
  await pressKey(firstField, 'ArrowDown');

  await pressKey(firstField, 'Enter');

  expect(firstField.value).toBe('keen');
  expect(document.activeElement).toBe(secondField);
});

it('stays in the field on the Enter that confirms an input method\'s text', async () => {
  firstField.focus();
  await typeInto(firstField, WORD);

  await pressKey(firstField, 'Enter', { isComposing: true });

  expect(document.activeElement).toBe(firstField);
});

it('calls `onEnter` on Enter in the last field', async () => {
  secondField.focus();

  await pressKey(secondField, 'Enter');

  expect(onEnter).toHaveBeenCalledTimes(1);
});

function WordFields() {
  const [words, setWords] = useState<Record<number, string>>({});

  function handleInput(value: string, index: number) {
    setWords((current) => ({ ...current, [index]: value }));
  }

  return (
    <div>
      <InputMnemonic id="word-0" nextId="word-1" value={words[0]} inputArg={0} onInput={handleInput} />
      <InputMnemonic id="word-1" value={words[1]} inputArg={1} onInput={handleInput} onEnter={onEnter} />
    </div>
  );
}

async function typeInto(input: HTMLInputElement, text: string) {
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await jest.advanceTimersByTimeAsync(SCHEDULED_WORK_MS);
}

async function pressKey(input: HTMLInputElement, key: string, init?: KeyboardEventInit) {
  input.dispatchEvent(new KeyboardEvent('keydown', {
    key, bubbles: true, cancelable: true, ...init,
  }));
  await jest.advanceTimersByTimeAsync(SCHEDULED_WORK_MS);
}
