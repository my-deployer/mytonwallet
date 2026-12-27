import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';

import type { AgentInputBarDictation, AgentInputBarSupport } from './AgentInputBar';
import type { DictationCharacter, DictationSelection } from './helpers/dictationText';
import type { AgentTranscriptReveal } from './hooks/useAgentTranscriptReveal';

import { animateCapsuleEdges } from '../../util/layoutChangeAnimation';
import { pause } from '../../util/schedulers';
import { waitForCondition } from '../../../tests/util/async';
import * as getCanAnimateModule from './helpers/getCanAnimate';

import { useRequestedHomeToolbarLook } from '../../hooks/useHomeToolbarLook';

import AgentInputBar from './AgentInputBar';

jest.mock('../ui/Input', () => ({ __esModule: true, default: () => undefined }));
jest.mock('../../util/layoutChangeAnimation', () => ({
  animateCapsuleEdges: jest.fn(),
  animateShift: jest.fn(),
}));
// jsdom draws no WebGL
jest.mock('./AgentVoiceRibbon', () => ({ __esModule: true, default: () => undefined }));
// The field's glow, drawn with WebGL too, shows here as a mark while it is on
jest.mock('./AgentFieldGlow', () => {
  const { createElement } = jest.requireActual('../../lib/teact/teact');
  return {
    __esModule: true,
    default: ({ isActive }: { isActive: boolean }) => (
      isActive ? createElement('span', { className: 'fieldGlow' }) : undefined
    ),
  };
});
// Class names are their own keys, so that what the button holds shows in them
jest.mock('./AgentInputBar.module.scss', () => new Proxy({}, {
  get: (target, key) => {
    if (key === '__esModule') return false;
    if (key === Symbol.toPrimitive) return () => 'test-file-stub';
    return key;
  },
}));
jest.mock('../../hooks/useLang', () => ({
  __esModule: true,
  default: () => (key: string, values?: number | string) => {
    if (key === '$agent_time_hours') return `${String(values)} h`;
    if (key === '$agent_time_minutes') return `${String(values)} min`;
    if (key === '$agent_time_seconds') return `${String(values)} sec`;
    return key;
  },
}));

describe('AgentInputBar dictation', () => {
  let root: HTMLDivElement;
  // The recording circle's layer
  let portals: HTMLDivElement;

  beforeEach(() => {
    root = document.createElement('div');
    portals = document.createElement('div');
    portals.id = 'portals';
    document.body.append(root, portals);
  });

  afterEach(() => {
    TeactDOM.render(undefined, root);
    root.remove();
    portals.remove();
    jest.restoreAllMocks();
  });

  function renderBar(
    dictation: AgentInputBarDictation | undefined,
    inputValue = '',
    stop?: { canStop: boolean; onStop: NoneToVoidFunction },
    {
      isDisabled, support, hasSearchCircle, isSendAlwaysShown, transcriptReveal, selection, onSelect, inputRef,
    }: {
      isDisabled?: boolean;
      support?: AgentInputBarSupport;
      hasSearchCircle?: boolean;
      isSendAlwaysShown?: boolean;
      transcriptReveal?: AgentTranscriptReveal;
      selection?: DictationSelection;
      onSelect?: (selection: DictationSelection) => void;
      inputRef?: { current: HTMLTextAreaElement };
    } = {},
  ) {
    TeactDOM.render(
      <AgentInputBar
        inputValue={inputValue}
        transcriptReveal={transcriptReveal}
        selection={selection}
        onSelect={onSelect}
        inputRef={inputRef}
        isDisabled={isDisabled}
        support={support}
        hasSearchCircle={hasSearchCircle}
        isSendAlwaysShown={isSendAlwaysShown}
        dictation={dictation}
        canStop={stop?.canStop}
        onStop={stop?.onStop}
        onInput={jest.fn()}
        onKeyDown={jest.fn()}
        onSend={jest.fn()}
      />,
      root,
    );
    return pause(20);
  }

  // The hint follows a pointer move a frame later, which a loaded machine can delay
  async function waitForText(text: string) {
    for (let i = 0; i < 50 && !root.textContent!.includes(text); i++) {
      await pause(20);
    }
    expect(root.textContent).toContain(text);
  }

  function getButton(label: string) {
    return root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  }

  // Lays out the elements with these classes along the window, from `left` to `right`, 44 px tall
  function mockLayout(spans: Record<string, { left: number; right: number }>) {
    jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const className = Object.keys(spans).find((name) => this.classList.contains(name));
      const { left, right } = className ? spans[className] : { left: 0, right: 0 };
      return {
        left, right, top: 0, bottom: 44, width: right - left, height: 44, x: left, y: 0, toJSON: () => undefined,
      };
    });
  }

  function dispatchPointer(type: string, clientX: number, target: EventTarget = window, pointerId = 1) {
    const event = new MouseEvent(type, {
      bubbles: true, cancelable: true, clientX, clientY: 20, button: 0,
    });
    target.dispatchEvent(Object.assign(event, { pointerId, isPrimary: pointerId === 1 }));
  }

  function getCircleAnchorX() {
    return portals.querySelector<HTMLElement>('[style*="--anchor-x"]')!.style.getPropertyValue('--anchor-x');
  }

  it('keeps the microphone in the field, beside the send button once there is a draft', async () => {
    const dictation = buildDictation({ phase: 'idle' });
    await renderBar(dictation);

    const microphone = getButton('$agent_dictation_start');
    expect(microphone.classList.contains('not-open')).toBe(false);
    expect(microphone.classList.contains('pillMicrophoneButtonShifted')).toBe(false);
    expect(getButton('Send').classList.contains('not-open')).toBe(true);
    microphone.click();
    expect(dictation.start).toHaveBeenCalled();

    await renderBar(dictation, 'Hi');
    expect(microphone.classList.contains('not-open')).toBe(false);
    expect(microphone.classList.contains('pillMicrophoneButtonShifted')).toBe(true);
    expect(getButton('Send').classList.contains('not-open')).toBe(false);
  });

  it('puts Stop in the send button\'s place while an answer is being written, beside the microphone', async () => {
    const dictation = buildDictation({ phase: 'idle' });
    const onStop = jest.fn();
    await renderBar(dictation, '', { canStop: true, onStop });

    const stop = getButton('$agent_stop_answer');
    expect(stop.title).toBe('$agent_stop_answer');
    expect(stop.classList.contains('not-open')).toBe(false);
    expect(stop.disabled).toBe(false);
    expect(getButton('Send').classList.contains('not-open')).toBe(true);
    expect(getButton('$agent_dictation_start').classList.contains('pillMicrophoneButtonShifted')).toBe(true);
    stop.click();
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(dictation.start).not.toHaveBeenCalled();

    // A draft sent during the answer is queued behind it
    await renderBar(dictation, 'Hi', { canStop: true, onStop });
    expect(stop.classList.contains('not-open')).toBe(true);
    expect(getButton('Send').classList.contains('not-open')).toBe(false);
    expect(getButton('Send').disabled).toBe(false);

    await renderBar(dictation, '', { canStop: false, onStop });
    expect(stop.classList.contains('not-open')).toBe(true);
    expect(stop.disabled).toBe(true);
    expect(getButton('$agent_dictation_start').classList.contains('pillMicrophoneButtonShifted')).toBe(false);
    getButton('$agent_dictation_start').click();
    expect(dictation.start).toHaveBeenCalled();
  });

  it('shows the support button beside the empty field, and widens the field into its place for a draft', async () => {
    const onSupport = jest.fn();
    function renderWithSupport(inputValue: string, isDisabled = false) {
      return renderBar(buildDictation({ phase: 'idle' }), inputValue, undefined, {
        support: { isDisabled, onClick: onSupport },
      });
    }

    await renderWithSupport('');
    const support = getButton('$agent_support_contact');
    expect(support.classList.contains('not-open')).toBe(false);
    support.click();
    expect(onSupport).toHaveBeenCalledTimes(1);

    await renderWithSupport('Hi');
    expect(support.classList.contains('not-open')).toBe(true);
    expect(support.disabled).toBe(true);

    await renderWithSupport('', true);
    expect(support.classList.contains('not-open')).toBe(false);
    expect(support.disabled).toBe(true);

    // A field that no longer offers support widens into the button's place as the button goes
    await renderBar(buildDictation({ phase: 'idle' }));
    expect(support.isConnected).toBe(true);
    expect(support.classList.contains('not-open')).toBe(true);
    expect(support.disabled).toBe(true);
  });

  it('offers Stop where there is no dictation', async () => {
    const onStop = jest.fn();
    await renderBar(undefined, '', { canStop: true, onStop });
    getButton('$agent_stop_answer').click();
    expect(onStop).toHaveBeenCalledTimes(1);

    await renderBar(undefined, '', { canStop: false, onStop });
    expect(getButton('$agent_stop_answer').classList.contains('not-open')).toBe(true);
    expect(getButton('$agent_stop_answer').disabled).toBe(true);
  });

  it('puts the cross and Send in the field while recording: Send sends the recording, the cross and Escape cancel it',
    async () => {
      const dictation = buildDictation({ phase: 'recording', level: 1 });
      await renderBar(dictation);
      // A recording that the bar didn't start by a press runs hands-free
      await pause(40);

      const send = getButton('Send');
      expect(send.classList.contains('not-open')).toBe(false);
      // Send waits dimmed until the recording hears something to recognize
      expect(send.classList.contains('pillSendButtonActive')).toBe(false);
      await renderBar({ ...dictation, hasSpeech: true });
      expect(send.classList.contains('pillSendButtonActive')).toBe(true);
      send.click();
      expect(dictation.finish).toHaveBeenCalledWith(true);

      const cross = getButton('Cancel');
      expect(cross.classList.contains('not-open')).toBe(false);
      cross.click();
      expect(dictation.cancel).toHaveBeenCalledTimes(1);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(dictation.cancel).toHaveBeenCalledTimes(2);
    });

  it('disables hidden dictation controls and hides them from screen readers', async () => {
    const dictation = buildDictation({ phase: 'idle' });
    await renderBar({ ...dictation, phase: 'recognizing' }, 'Hi');

    const microphone = getButton('$agent_dictation_start');
    expect(microphone.disabled).toBe(true);
    expect(microphone.getAttribute('aria-hidden')).toBe('true');
    microphone.click();
    expect(dictation.start).not.toHaveBeenCalled();
    // Nothing cancels the recognition but Escape
    expect(getButton('Cancel').disabled).toBe(true);
    expect(root.querySelector('[role="status"]')!.textContent).toBe('$agent_dictation_recognizing');

    await renderBar(dictation, 'Hi');
    const cross = getButton('Cancel');
    expect(cross.disabled).toBe(true);
    expect(cross.getAttribute('aria-hidden')).toBe('true');

    await renderBar({ ...dictation, phase: 'recording' }, 'Hi');
    expect(getButton('Send').disabled).toBe(false);
    expect(cross.disabled).toBe(false);
  });

  it('leaves the recording\'s text to the field and shows no recognition of text the field showed as it was heard',
    async () => {
      const heard: AgentTranscriptReveal = {
        parts: [{ characters: buildCharacters('How muc') }], isReduced: false, isLive: true, isCommitted: false,
      };
      await renderBar(buildDictation({ phase: 'recording', preview: 'How muc' }), 'How muc', undefined, {
        transcriptReveal: heard,
      });
      const row = root.querySelector('.dictationRow')!;
      // Only a screen reader hears it from the recording's row
      expect(row.querySelector('.dictationPreview')).toBeNull();
      expect(row.querySelector('.visually-hidden')!.textContent).toBe('How muc');
      expect(root.querySelector('.transcriptReveal')!.textContent).toBe('How muc');

      await renderBar(buildDictation({ phase: 'recognizing', preview: 'How muc' }), 'How muc', undefined, {
        transcriptReveal: heard,
      });
      expect(root.querySelector('[role="status"]')).toBeNull();

      await renderBar(buildDictation({ phase: 'recognizing' }), 'Hi');
      expect(root.querySelector('[role="status"]')!.textContent).toBe('$agent_dictation_recognizing');
    });

  it('lets the user type and move the caret while recording, keeping it where the dictation puts it', async () => {
    const onSelect = jest.fn();
    const reveal: AgentTranscriptReveal = {
      parts: [{ text: 'So ' }, { characters: buildCharacters('how much') }, { text: ' then' }],
      isReduced: false,
      isLive: true,
      isCommitted: false,
    };
    const dictation = buildDictation({ phase: 'recording', preview: 'how much' });
    // The field itself is mocked away, so the bar works with this one
    const input = document.createElement('textarea');
    input.value = 'So how much then';
    root.appendChild(input);
    const inputRef = { current: input };
    await renderBar(dictation, 'So how much then', undefined, {
      transcriptReveal: reveal, selection: { start: 7, end: 7 }, inputRef,
    });
    input.focus();
    await renderBar(dictation, 'So how much then', undefined, {
      transcriptReveal: reveal, selection: { start: 11, end: 11 }, onSelect, inputRef,
    });
    expect([input.selectionStart, input.selectionEnd]).toEqual([11, 11]);

    const typing = new InputEvent('beforeinput', { cancelable: true, inputType: 'insertText', data: '!' });
    input.dispatchEvent(typing);
    expect(typing.defaultPrevented).toBe(false);

    input.setSelectionRange(2, 2);
    document.dispatchEvent(new Event('selectionchange'));
    expect(onSelect).toHaveBeenCalledWith({ start: 2, end: 2 });

    // The dictated characters are drawn over the field's text, each on its own
    const characters = Array.from(root.querySelectorAll<HTMLElement>('.transcriptReveal [data-dictated]'));
    expect(characters.map(({ textContent }) => textContent).join('')).toBe('how much');
    expect(root.querySelector('.transcriptReveal')!.textContent).toBe('So how much then');

    // The drawn text scrolls with the field's own while nothing else changes, as while the recording pauses
    const shownText = root.querySelector<HTMLElement>('.transcriptReveal')!.firstElementChild as HTMLElement;
    Object.defineProperty(input, 'scrollTop', { configurable: true, value: 40 });
    input.dispatchEvent(new Event('scroll'));
    await waitForCondition(() => shownText.style.transform === 'translateY(-40px)');
  });

  it('follows the caret the user moves while recording, also before the recording has heard a word', async () => {
    const onSelect = jest.fn();
    const input = document.createElement('textarea');
    input.value = 'Draft';
    root.appendChild(input);
    const inputRef = { current: input };
    await renderBar(buildDictation({ phase: 'idle' }), 'Draft', undefined, { onSelect, inputRef });
    input.focus();
    input.setSelectionRange(0, 0);
    document.dispatchEvent(new Event('selectionchange'));
    expect(onSelect).not.toHaveBeenCalled();

    await renderBar(buildDictation({ phase: 'recording' }), 'Draft', undefined, { onSelect, inputRef });
    input.setSelectionRange(2, 2);
    document.dispatchEvent(new Event('selectionchange'));
    expect(onSelect).toHaveBeenCalledWith({ start: 2, end: 2 });
  });

  it('keeps the field from glowing while recording, also once the user has typed, and lights it for a transcript',
    async () => {
      const typed: AgentTranscriptReveal = {
        parts: [{ text: 'Draft x' }], isReduced: false, isLive: false, isCommitted: false,
      };
      await renderBar(buildDictation({ phase: 'recording' }), 'Draft x', undefined, { transcriptReveal: typed });
      expect(root.querySelector('.fieldGlow')).toBeNull();

      const transcript: AgentTranscriptReveal = {
        parts: [{ text: 'Draft x ' }, { characters: buildCharacters('hi') }],
        isReduced: false,
        isLive: false,
        isCommitted: true,
      };
      await renderBar(buildDictation({ phase: 'idle' }), 'Draft x hi', undefined, { transcriptReveal: transcript });
      expect(root.querySelector('.fieldGlow')).not.toBeNull();
    });

  it('dims the heard characters recognition may still revise', async () => {
    const reveal: AgentTranscriptReveal = {
      parts: [{
        characters: [
          ...buildCharacters('How much'),
          ...buildCharacters(' did', 8).map((character) => ({ ...character, isTentative: true })),
        ],
      }],
      isReduced: false,
      isLive: true,
      isCommitted: false,
    };
    await renderBar(buildDictation({ phase: 'recording', preview: 'How much did' }), 'How much did', undefined, {
      transcriptReveal: reveal,
    });

    const dimmed = Array.from(root.querySelectorAll<HTMLElement>('.transcriptReveal [data-dictated]'))
      .filter((character) => character.classList.contains('transcriptTentative'));
    expect(dimmed.map(({ textContent }) => textContent).join('')).toBe(' did');
  });

  it('keeps Send in a chat\'s field for an empty draft, dimmed', async () => {
    await renderBar(buildDictation({ phase: 'idle' }), '', undefined, { isSendAlwaysShown: true });

    const send = getButton('Send');
    expect(send.classList.contains('not-open')).toBe(false);
    expect(send.classList.contains('pillSendButtonActive')).toBe(false);
    expect(send.disabled).toBe(true);
    expect(getButton('$agent_dictation_start').classList.contains('pillMicrophoneButtonShifted')).toBe(true);
  });

  it('records while the microphone is held; letting go stops, cancels or sends by where the finger is', async () => {
    // The field spans 400 px, its cross's middle at 22 px and Send's at 378 px, and the microphone's at 300 px
    mockLayout({
      inputRow: { left: 0, right: 400 }, pill: { left: 0, right: 400 }, pillMicrophoneButton: { left: 282, right: 318 },
    });
    const dictation = buildDictation({ phase: 'idle' });
    await renderBar(dictation);
    const microphone = getButton('$agent_dictation_start');

    // A tap records hands-free
    dispatchPointer('pointerdown', 300, microphone);
    dispatchPointer('pointerup', 300);
    expect(dictation.start).toHaveBeenCalledTimes(1);

    // Holding records, and letting go in place puts the text in the draft
    dispatchPointer('pointerdown', 300, microphone);
    await pause(260);
    expect(dictation.start).toHaveBeenCalledTimes(2);
    // Another finger that slides and lifts leaves the recording going
    dispatchPointer('pointermove', 100, window, 2);
    dispatchPointer('pointerup', 100, window, 2);
    expect(dictation.cancel).not.toHaveBeenCalled();
    expect(dictation.finish).not.toHaveBeenCalled();
    dispatchPointer('pointerup', 300);
    expect(dictation.finish).toHaveBeenLastCalledWith(false);

    // The hint reflects a move toward the cross made before the hold starts
    dispatchPointer('pointerdown', 300, microphone);
    dispatchPointer('pointermove', 100);
    await pause(260);
    await renderBar({ ...dictation, phase: 'recording' });
    await waitForText('$agent_dictation_release_to_cancel');
    expect(getButton('Cancel').classList.contains('pillCancelButtonHighlighted')).toBe(true);
    dispatchPointer('pointerup', 100);
    expect(dictation.cancel).toHaveBeenCalledTimes(1);
    await renderBar(dictation);
    // The microphone comes back once the circle has gone
    await pause(200);

    // Let go toward Send, it sends
    dispatchPointer('pointerdown', 300, microphone);
    await pause(260);
    dispatchPointer('pointermove', 360);
    dispatchPointer('pointerup', 360);
    expect(dictation.finish).toHaveBeenLastCalledWith(true);
    expect(dictation.finish).toHaveBeenCalledTimes(2);
  });

  it('sends a held recording from the field\'s end, where the microphone stood in Send\'s place', async () => {
    // An empty field without the support button: the microphone stands where Send comes, its middle at 378 px
    mockLayout({
      inputRow: { left: 0, right: 400 }, pill: { left: 0, right: 400 }, pillMicrophoneButton: { left: 360, right: 396 },
    });
    const dictation = buildDictation({ phase: 'idle' });
    await renderBar(dictation);

    // Let go in place, it puts the text in the draft, though Send's place is no distance away
    dispatchPointer('pointerdown', 378, getButton('$agent_dictation_start'));
    await pause(260);
    await renderBar({ ...dictation, phase: 'recording' });
    dispatchPointer('pointermove', 378);
    await waitForText('$agent_dictation_release_to_stop');
    dispatchPointer('pointerup', 378);
    expect(dictation.finish).toHaveBeenLastCalledWith(false);
    await renderBar(dictation);
    // The microphone comes back once the circle has gone
    await pause(200);

    // Slid toward Send, it sends
    dispatchPointer('pointerdown', 378, getButton('$agent_dictation_start'));
    await pause(260);
    await renderBar({ ...dictation, phase: 'recording' });
    dispatchPointer('pointermove', 408);
    await waitForText('$agent_dictation_release_to_send');
    expect(getButton('Send').classList.contains('pillSendButtonActive')).toBe(true);
    dispatchPointer('pointerup', 408);
    expect(dictation.finish).toHaveBeenLastCalledWith(true);
  });

  it('lets go of the microphone as the recording ends under the finger, as at its limit', async () => {
    mockLayout({
      inputRow: { left: 0, right: 400 }, pill: { left: 0, right: 400 }, pillMicrophoneButton: { left: 360, right: 396 },
    });
    const dictation = buildDictation({ phase: 'idle' });
    await renderBar(dictation);

    dispatchPointer('pointerdown', 378, getButton('$agent_dictation_start'));
    await pause(260);
    await renderBar({ ...dictation, phase: 'recording' });
    dispatchPointer('pointermove', 20);
    await waitForText('$agent_dictation_release_to_cancel');
    await renderBar({ ...dictation, phase: 'recognizing' });
    dispatchPointer('pointerup', 20);
    expect(dictation.cancel).not.toHaveBeenCalled();
    expect(dictation.finish).not.toHaveBeenCalled();
  });

  it('keeps a recording from being sent while sending is blocked', async () => {
    mockLayout({
      inputRow: { left: 0, right: 400 }, pill: { left: 0, right: 400 }, pillMicrophoneButton: { left: 360, right: 396 },
    });
    const dictation = buildDictation({ phase: 'idle' });
    await renderBar(dictation, '', undefined, { isDisabled: true });

    dispatchPointer('pointerdown', 378, getButton('$agent_dictation_start'));
    await pause(260);
    await renderBar({ ...dictation, phase: 'recording', hasSpeech: true }, '', undefined, { isDisabled: true });
    expect(getButton('Send').disabled).toBe(true);
    expect(getButton('Send').classList.contains('pillSendButtonActive')).toBe(false);
    dispatchPointer('pointermove', 408);
    await waitForText('$agent_dictation_release_to_stop');
    dispatchPointer('pointerup', 408);
    expect(dictation.finish).toHaveBeenLastCalledWith(false);
  });

  it('keeps the recording circle where the microphone stood as the field widens and the window resizes', async () => {
    // The support button stands beside the field, which ends at 348 px, and the microphone's middle is at 326 px
    const layout = {
      inputRow: { left: 0, right: 400 }, pill: { left: 0, right: 348 }, pillMicrophoneButton: { left: 308, right: 344 },
    };
    mockLayout(layout);
    const support = { onClick: jest.fn() };
    const dictation = buildDictation({ phase: 'idle' });
    await renderBar(dictation, '', undefined, { support });

    getButton('$agent_dictation_start').click();
    await renderBar({ ...dictation, phase: 'recording' }, '', undefined, { support });
    expect(getCircleAnchorX()).toBe('326px');

    // The field widens into the support button's place, and the window widens by 100 px
    layout.inputRow.right = 500;
    layout.pill.right = 500;
    window.dispatchEvent(new Event('resize'));
    await waitForCondition(() => getCircleAnchorX() !== '326px');
    expect(getCircleAnchorX()).toBe('426px');
  });

  it('keeps a hands-free recording\'s stop a button before Send where the microphone stood in its place', async () => {
    // The microphone stands at the field's end, its middle at 378 px, where Send comes as the recording starts
    mockLayout({
      inputRow: { left: 0, right: 400 }, pill: { left: 0, right: 400 }, pillMicrophoneButton: { left: 360, right: 396 },
    });
    const dictation = buildDictation({ phase: 'idle' });
    await renderBar(dictation);

    dispatchPointer('pointerdown', 378, getButton('$agent_dictation_start'));
    dispatchPointer('pointerup', 378);
    await renderBar({ ...dictation, phase: 'recording' });
    await pause(40);
    expect(getCircleAnchorX()).toBe('338px');
  });

  it('widens over the place of the search circle at once and plays out the move of its start edge', async () => {
    const slotWidth = 52;
    jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function getWidth(this: HTMLElement) {
      return this.classList.contains('searchCircleSlot') ? slotWidth : 0;
    });
    const dictation = buildDictation({ phase: 'idle' });
    await renderBar(dictation, '', undefined, { hasSearchCircle: true });
    jest.mocked(animateCapsuleEdges).mockClear();

    await renderBar(dictation, 'Hi', undefined, { hasSearchCircle: true });

    const pill = root.querySelector<HTMLElement>('.pill')!;
    expect(root.querySelector('.searchCircleSlot')!.classList.contains('searchCircleSlotClosed')).toBe(true);
    expect(animateCapsuleEdges).toHaveBeenCalledWith(pill, slotWidth, 0, 250);
  });

  it('widens over the place of the search circle at once where motion is reduced', async () => {
    jest.spyOn(getCanAnimateModule, 'default').mockReturnValue(false);
    const dictation = buildDictation({ phase: 'idle' });
    await renderBar(dictation, '', undefined, { hasSearchCircle: true });
    jest.mocked(animateCapsuleEdges).mockClear();

    await renderBar(dictation, 'Hi', undefined, { hasSearchCircle: true });

    expect(root.querySelector('.searchCircleSlot')!.classList.contains('searchCircleSlotClosed')).toBe(true);
    expect(animateCapsuleEdges).not.toHaveBeenCalled();
  });

  it('asks the search field to fold into a circle before the field until it holds a draft or a recording', async () => {
    const probeRoot = document.createElement('div');
    document.body.append(probeRoot);
    let look: string | undefined;
    function LookProbe() {
      look = useRequestedHomeToolbarLook();
      return undefined;
    }
    TeactDOM.render(<LookProbe />, probeRoot);
    const dictation = buildDictation({ phase: 'idle' });

    await renderBar(dictation, '', undefined, { hasSearchCircle: true });
    await pause(20);
    expect(look).toBe('circle');

    await renderBar(dictation, 'Hi', undefined, { hasSearchCircle: true });
    await pause(20);
    expect(look).toBe('field');

    await renderBar({ ...dictation, phase: 'recording' }, '', undefined, { hasSearchCircle: true });
    await pause(20);
    expect(look).toBe('field');

    TeactDOM.render(undefined, probeRoot);
    probeRoot.remove();
  });

  it('records hands-free from outside the bar after a press that could not start a recording', async () => {
    mockLayout({
      inputRow: { left: 0, right: 400 }, pill: { left: 0, right: 400 }, pillMicrophoneButton: { left: 282, right: 318 },
    });
    const dictation = buildDictation({ phase: 'idle', start: jest.fn(() => false) });
    await renderBar(dictation);

    dispatchPointer('pointerdown', 300, getButton('$agent_dictation_start'));
    await pause(260);
    dispatchPointer('pointerup', 300);
    await renderBar({ ...dictation, phase: 'recording' });
    await pause(40);
    // A hands-free recording's circle is the stop
    const stop = portals.querySelector<HTMLButtonElement>('button[aria-label="$agent_dictation_finish"]')!;
    expect(stop.tabIndex).toBe(0);
  });
});

function buildCharacters(text: string, firstKey = 0): DictationCharacter[] {
  return Array.from(text, (character, index) => ({ text: character, key: firstKey + index, dueAt: 0 }));
}

function buildDictation(state: Partial<AgentInputBarDictation>): AgentInputBarDictation {
  return {
    phase: 'idle',
    level: 0,
    peakLevel: 0,
    isSending: false,
    transcriptCount: 0,
    failureCount: 0,
    start: jest.fn(() => true),
    finish: jest.fn(),
    cancel: jest.fn(),
    cancelRecognition: jest.fn(),
    hasSpeech: false,
    ...state,
  };
}
