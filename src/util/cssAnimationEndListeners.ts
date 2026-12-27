// Sometimes event is fired earlier than animation completes
const ANIMATION_END_DELAY = 50;

export function waitForTransitionEnd(node: Node, handler: NoneToVoidFunction, fallbackMs?: number) {
  return waitForEndEvent('transitionend', node, handler, fallbackMs);
}

export function waitForAnimationEnd(node: Node, handler: NoneToVoidFunction, fallbackMs?: number) {
  return waitForEndEvent('animationend', node, handler, fallbackMs);
}

function waitForEndEvent(
  eventType: 'transitionend' | 'animationend',
  node: Node,
  handler: NoneToVoidFunction,
  fallbackMs?: number,
) {
  let isHandled = false;

  function cleanup() {
    node.removeEventListener(eventType, handleAnimationEnd);
  }

  function handleAnimationEnd(e: Event) {
    if (isHandled || e.target !== e.currentTarget) {
      return;
    }

    isHandled = true;

    cleanup();

    setTimeout(() => {
      handler();
    }, ANIMATION_END_DELAY);
  }

  node.addEventListener(eventType, handleAnimationEnd);

  if (fallbackMs) {
    setTimeout(() => {
      if (isHandled) return;

      cleanup();

      handler();
    }, fallbackMs);
  }

  return cleanup;
}
