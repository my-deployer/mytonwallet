import { useEffect, useRef, useState } from '../lib/teact/teact';

import useLastCallback from './useLastCallback';

const EDGE_THRESHOLD = 1;

export default function useScrolledState() {
  const [scrollState, setScrollState] = useState({
    isAtBeginning: true,
    isAtEnd: true,
  });

  const rafRef = useRef<number | undefined>(undefined);

  const update = useLastCallback((element?: HTMLElement | null) => {
    if (!element) return;

    const { scrollHeight, scrollTop, clientHeight } = element;

    const newIsAtBeginning = scrollTop < EDGE_THRESHOLD;
    const newIsAtEnd = scrollHeight - scrollTop - clientHeight < EDGE_THRESHOLD;

    if (newIsAtBeginning !== scrollState.isAtBeginning || newIsAtEnd !== scrollState.isAtEnd) {
      setScrollState({
        isAtBeginning: newIsAtBeginning,
        isAtEnd: newIsAtEnd,
      });
    }
  });

  const handleScroll = useLastCallback((e: React.UIEvent<HTMLElement>) => {
    if (rafRef.current !== undefined) {
      cancelAnimationFrame(rafRef.current);
    }

    rafRef.current = requestAnimationFrame(() => {
      update(e.target as HTMLElement);
    });
  });

  useEffect(() => {
    return () => {
      if (rafRef.current !== undefined) {
        cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  return {
    isAtBeginning: scrollState.isAtBeginning,
    isAtEnd: scrollState.isAtEnd,
    isScrolled: !scrollState.isAtBeginning,
    handleScroll,
    update,
  };
}
