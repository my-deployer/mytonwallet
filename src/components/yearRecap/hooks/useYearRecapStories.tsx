import React, { useEffect, useRef, useState } from '../../../lib/teact/teact';
import { getActions, getGlobal } from '../../../global';

import type { YearRecapEntry } from '../../../global/types';

import { selectCurrentAccountId, selectYearRecap } from '../../../global/selectors';
import { createChunkLoader, handleChunkLoadError } from '../../../util/chunkLoading';
import { getYearRecapBannerId } from '../../../util/yearRecap';
import { getCanOpenStoriesBySelf } from '../helpers/selfOpening';

import useFlag from '../../../hooks/useFlag';
import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';
import { useStateRef } from '../../../hooks/useStateRef';

const loadStories = createChunkLoader(async () => {
  const [{ default: Stories }, { loadRecapFonts }] = await Promise.all([
    import('../YearRecapStories'),
    import('../helpers/fonts'),
  ]);

  return { Stories, loadRecapFonts };
});

/** In ms. The stories have closed into their banner by then, with room to spare. */
const CLOSING_PERIOD = 1000;
/** In ms. Stories that failed to load as they opened by themselves are not tried again sooner. */
const SELF_OPENING_RETRY_PERIOD = 10_000;

type StoriesChunk = Awaited<ReturnType<typeof loadStories>>;

interface StoriesSource {
  Stories: StoriesChunk['Stories'];
  fonts: Awaited<ReturnType<StoriesChunk['loadRecapFonts']>>;
  /** The year as it was when the stories opened, so that a newer answer does not change them on the way */
  entry: YearRecapEntry;
  accountId: string;
}

/**
 * The stories of the year of the current account, `accountId`, which load as they are opened. A wallet sees them once:
 * it is noted as shown as they open, after which it neither asks the backend for its year nor shows the banner.
 * `isHomeActive` is whether Home is the screen in front, where alone the stories open with no tap.
 */
export default function useYearRecapStories(accountId?: string, isHomeActive?: boolean) {
  const lang = useLang();
  const bannerRef = useRef<HTMLDivElement>();
  const selfOpeningFailedAtRef = useRef<number>();
  // The stories read it after their download, during which the user can go to another screen
  const isHomeActiveRef = useStateRef(isHomeActive);
  const [stories, setStories] = useState<StoriesSource>();
  const [isOpen, open, close] = useFlag();
  const [isOpening, markOpening, unmarkOpening] = useFlag();

  // A dApp can ask for another wallet over the open stories
  useEffect(() => {
    if (stories && stories.accountId !== accountId) close();
  }, [accountId, close, stories]);

  // The banner that the stories have closed into goes with them, as the wallet has no year to look back on any more
  useEffect(() => {
    if (!stories || isOpen) return undefined;

    const timeout = window.setTimeout(() => setStories(undefined), CLOSING_PERIOD);

    return () => window.clearTimeout(timeout);
  }, [isOpen, stories]);

  // `isBySelf` is for the stories that open with no tap. Nobody waits for them, so their failure shows no error.
  const openStories = useLastCallback(async (isBySelf = false) => {
    const failedAt = selfOpeningFailedAtRef.current;
    if (isBySelf && failedAt !== undefined && Date.now() - failedAt < SELF_OPENING_RETRY_PERIOD) return;

    markOpening();
    const loaded = await loadStories()
      .then(async ({ Stories, loadRecapFonts }) => ({ Stories, fonts: await loadRecapFonts(lang) }))
      .catch(handleChunkLoadError('useYearRecapStories'))
      .finally(unmarkOpening);

    // The user can go to another wallet or close the banner during the first download
    const global = getGlobal();
    if (!accountId || accountId !== selectCurrentAccountId(global)) return;

    const entry = selectYearRecap(global, accountId);
    if (!entry || !bannerRef.current) return;

    if (!loaded) {
      if (isBySelf) {
        selfOpeningFailedAtRef.current = Date.now();
      } else {
        getActions().showError({ error: 'Failed to Load' });
      }
      return;
    }
    // The app can be locked or left, and another screen or a window opened, during the download
    if (isBySelf && !getCanOpenStoriesBySelf(global, isHomeActiveRef.current)) return;

    setStories({ ...loaded, entry, accountId });
    open();
    // The id of the recap's banner among the closed ones is what says that the wallet has seen its year
    getActions().dismissHomeBanner({ accountId, id: getYearRecapBannerId(entry.recap.year) });
  });

  function renderStories() {
    if (!stories) return undefined;

    const { Stories, entry, fonts } = stories;

    // Stays mounted while it finishes its closing transition. Another wallet's stories that open meanwhile are another
    // component, with a page and pictures to share of their own.
    return (
      <Stories
        key={stories.accountId}
        isOpen={isOpen}
        entry={entry}
        fonts={fonts}
        sourceRef={bannerRef}
        onClose={close}
      />
    );
  }

  // The year of the stories on the screen, which keep their banner under them until they have closed into it
  const shownYear = stories && stories.accountId === accountId ? stories.entry.recap.year : undefined;

  return {
    bannerRef, isOpening, shownYear, openStories, renderStories,
  };
}
