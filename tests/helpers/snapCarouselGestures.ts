export function dispatchTouch(type: string, touches: unknown[], target: EventTarget) {
  const event = new Event(type, { bubbles: true });

  Object.assign(event, { touches });
  target.dispatchEvent(event);
}

export function dispatchMouse(type: string, target: EventTarget, pageX: number) {
  const event = new MouseEvent(type, {
    bubbles: true, cancelable: true, button: 0, buttons: 1,
  });

  Object.defineProperty(event, 'pageX', { value: pageX });
  target.dispatchEvent(event);

  return event;
}

export function scrollViewport(viewport: HTMLElement, left: number) {
  viewport.scrollLeft = left;
  viewport.dispatchEvent(new Event('scroll'));
}

export async function swipeViewport(viewport: HTMLElement, left: number, settleMs: number) {
  dispatchTouch('touchstart', [{}], viewport);
  scrollViewport(viewport, left);
  dispatchTouch('touchend', [], window);
  viewport.dispatchEvent(new Event('scrollend'));
  await jest.advanceTimersByTimeAsync(settleMs);
}
