import { useMemo, useRef } from '../lib/teact/teact';

// Use this hook to bind `<Transition />` animation to changes in the dependency array.
export function useTransitionActiveKey(deps: unknown[]): number {
  const activeKey = useRef(0);

  useMemo(() => {
    activeKey.current += 1;
  // eslint-disable-next-line react-hooks-static-deps/exhaustive-deps
  }, deps);

  return activeKey.current;
}
