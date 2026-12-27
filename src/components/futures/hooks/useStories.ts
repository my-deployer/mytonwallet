import type { ElementRef } from '../../../lib/teact/teact';
import { useState } from '../../../lib/teact/teact';
import { getActions, getGlobal } from '../../../global';

import { createChunkLoader, handleChunkLoadError } from '../../../util/chunkLoading';

import useFlag from '../../../hooks/useFlag';
import useLastCallback from '../../../hooks/useLastCallback';

const loadStories = createChunkLoader(() => import('../stories/Stories').then((module) => module.default));

export default function useStories(sourceRef: ElementRef<HTMLElement>) {
  const [Stories, setStories] = useState<Awaited<ReturnType<typeof loadStories>>>();
  const [areStoriesOpen, open, closeStories] = useFlag();

  const openStories = useLastCallback(async () => {
    const source = sourceRef.current;
    const { navigation } = getGlobal().perps;
    const loaded = await loadStories().catch(handleChunkLoadError('useStories'));

    // The user can leave Futures or open another dialog during the first download.
    const { isAccountSelectorOpen, isFuturesOpen, perps, search } = getGlobal();
    if (!source || sourceRef.current !== source || !isFuturesOpen || navigation !== perps.navigation
      || isAccountSelectorOpen || search?.isOpen || perps.trade || perps.openedActivity) return;

    if (!loaded) {
      getActions().showError({ error: 'Failed to Load' });
      return;
    }

    setStories(() => loaded);
    open();
  });

  // Keep the component mounted while it finishes its closing transition.
  return { Stories, areStoriesOpen, openStories, closeStories };
}
