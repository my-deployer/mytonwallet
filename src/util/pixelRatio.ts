/** The screen's pixel ratio, at most `max`, for a canvas that gains nothing visible from drawing sharper */
export function getCappedPixelRatio(max: number) {
  return Math.min(max, window.devicePixelRatio || 1);
}

/**
 * Calls `onChange` each time the pixel ratio changes, as when the page is zoomed or the window moves to another screen.
 * Returns the function that stops watching.
 */
export function watchPixelRatio(onChange: NoneToVoidFunction): NoneToVoidFunction {
  let query: MediaQueryList | undefined;

  // The query stops matching once the ratio changes, so each change watches the new ratio
  function watch() {
    query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    query.addEventListener('change', handleChange, { once: true });
  }

  function handleChange() {
    watch();
    onChange();
  }

  watch();

  return () => {
    query?.removeEventListener('change', handleChange);
  };
}
