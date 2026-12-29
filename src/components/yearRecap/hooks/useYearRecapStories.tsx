import type { ElementRef } from '../../../lib/teact/teact';
import React, { useEffect, useRef, useState } from '../../../lib/teact/teact';
import { getActions, getGlobal } from '../../../global';

import type { YearRecapEntry } from '../../../global/types';

import { selectCurrentAccountId, selectIsYearRecapBannerClosed, selectYearRecap } from '../../../global/selectors';
import { createChunkLoader, handleChunkLoadError } from '../../../util/chunkLoading';

import useFlag from '../../../hooks/useFlag';
import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';

const loadStories = createChunkLoader(async () => {
  const [{ default: Stories }, { loadRecapFonts }] = await Promise.all([
    import('../YearRecapStories'),
    import('../helpers/fonts'),
  ]);

  return { Stories, loadRecapFonts };
});

/** In ms. The stories have closed into their banner by then, with room to spare. */
const CLOSING_PERIOD = 1000;

type StoriesChunk = Awaited<ReturnType<typeof loadStories>>;

interface StoriesSource {
  Stories: StoriesChunk['Stories'];
  fonts: Awaited<ReturnType<StoriesChunk['loadRecapFonts']>>;
  /** The year as it was when the stories opened, so that a newer answer does not change them on the way */
  entry: YearRecapEntry;
  accountId: string;
  /** What the stories grew out of and close back into */
  sourceRef: ElementRef<HTMLDivElement>;
}

/**
 * The stories of the year of the current account, `accountId`, which load as the user opens them from `ownSourceRef`,
 * or without one from their banner on Home or the capsule in place of the closed banner.
 */
export default function useYearRecapStories(accountId?: string, ownSourceRef?: ElementRef<HTMLDivElement>) {
  const lang = useLang();
  const bannerRef = useRef<HTMLDivElement>();
  const capsuleRef = useRef<HTMLDivElement>();
  const [stories, setStories] = useState<StoriesSource>();
  const [isOpen, open, close] = useFlag();
  const [isOpening, markOpening, unmarkOpening] = useFlag();

  // A dApp can ask for another wallet over the open stories
  useEffect(() => {
    if (stories && stories.accountId !== accountId) close();
  }, [accountId, close, stories]);

  // The stories leave the page once they have closed into their banner
  useEffect(() => {
    if (!stories || isOpen) return undefined;

    const timeout = window.setTimeout(() => setStories(undefined), CLOSING_PERIOD);

    return () => window.clearTimeout(timeout);
  }, [isOpen, stories]);

  const openStories = useLastCallback(async () => {
    if (!accountId) return;

    const wasBannerClosed = selectIsYearRecapBannerClosed(getGlobal(), accountId);
    const sourceRef = ownSourceRef ?? (wasBannerClosed ? capsuleRef : bannerRef);
    markOpening();
    const loaded = await loadStories()
      .then(async ({ Stories, loadRecapFonts }) => ({ Stories, fonts: await loadRecapFonts(lang) }))
      .catch(handleChunkLoadError('useYearRecapStories'))
      .finally(unmarkOpening);

    // The user can go to another wallet or close the banner during the first download
    const global = getGlobal();
    if (accountId !== selectCurrentAccountId(global)) return;
    if (!ownSourceRef && selectIsYearRecapBannerClosed(global, accountId) !== wasBannerClosed) return;

    const entry = selectYearRecap(global, accountId);
    if (!entry || !sourceRef.current) return;

    if (!loaded) {
      getActions().showError({ error: 'Failed to Load' });
      return;
    }

    setStories({
      ...loaded, entry, accountId, sourceRef,
    });
    open();
  });

  function renderStories() {
    if (!stories) return undefined;

    const {
      Stories, entry, fonts, sourceRef,
    } = stories;

    // Stays mounted while it finishes its closing transition. Another wallet's stories that open meanwhile are another
    // component, with a page and pictures to share of their own.
    return (
      <Stories
        key={stories.accountId}
        isOpen={isOpen}
        entry={entry}
        fonts={fonts}
        sourceRef={sourceRef}
        onClose={close}
      />
    );
  }

  return {
    bannerRef, capsuleRef, isOpening, isOpen, openStories, renderStories,
  };
}
