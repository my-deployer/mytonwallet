import type { ElementRef } from '../../lib/teact/teact';
import React, {
  memo, useEffect, useMemo, useRef,
} from '../../lib/teact/teact';
import { getGlobal, withGlobal } from '../../global';

import type { YearRecapEntry } from '../../global/types';
import type { StoryRehearsal } from '../common/stories/useStoryWindow';
import type { GlassFonts } from './glass/typesetter';
import type { RecapStudio } from './helpers/studio';

import buildClassName from '../../util/buildClassName';
import { getCanShareFiles } from '../../util/share';
import useStoryPlayer from '../common/stories/useStoryPlayer';
import { PICTURE_TYPE } from './helpers/drawRecapPicture';
import { buildRecapPages } from './helpers/pages';

import useFlag from '../../hooks/useFlag';
import useForceUpdate from '../../hooks/useForceUpdate';
import useIsMotionDisabled from '../../hooks/useIsMotionDisabled';
import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';
import useSyncEffect from '../../hooks/useSyncEffect';
import useUniqueId from '../../hooks/useUniqueId';

import StoryFrame from '../common/stories/StoryFrame';
import { getIsAnyModalOpen } from '../ui/Modal';
import RecapScene from './RecapScene';
import ShareModal from './ShareModal';

import styles from './YearRecapStories.module.scss';

interface OwnProps {
  isOpen: boolean;
  entry: YearRecapEntry;
  fonts: GlassFonts;
  /** Draws the pages with these fonts */
  studio: RecapStudio;
  /** The banner that opens the stories, which they grow out of and go back into */
  sourceRef: ElementRef<HTMLElement>;
  /** The banner as it was before it showed that the stories are opening */
  sourceCopy?: HTMLElement;
  /** The stories get ready before the user opens them */
  rehearsal?: StoryRehearsal;
  /** The stories are on the screen, for which their window may have waited unseen */
  onShow: NoneToVoidFunction;
  onClose: NoneToVoidFunction;
}

interface StateProps {
  animationLevel: number;
  isSensitiveDataHidden?: true;
}

/** The outline of a bent arrow, as in the button of the native apps */
const SHARE_ARROW_PATH
  = 'M10 1.2L17.8 8L10 14.8V11C6 11 4 11.6 2.1 14.3C1.6 15 1.2 14.8 1.2 14.1C1.3 8.7 5 5.3 10 5.3Z';
/** A second tap on Next that comes right after the last page has opened was meant for the page before it */
const SHARE_DELAY = 400;

/** The wallet's year page by page, and a window to share its pictures from */
function YearRecapStories({
  isOpen, entry, fonts, studio, sourceRef, sourceCopy, rehearsal, animationLevel, isSensitiveDataHidden, onShow,
  onClose,
}: OwnProps & StateProps) {
  const lang = useLang();
  const idPrefix = useUniqueId('year-recap-');
  const isMotionDisabled = useIsMotionDisabled(animationLevel);
  const [isShareOpen, openShare, closeShare] = useFlag();
  // The button to share needs the same device as the pages
  const updateAfterDeviceChange = useForceUpdate();

  // They can close under the open window, which would then open with them the next time
  useEffect(() => {
    if (!isOpen) closeShare();
  }, [closeShare, isOpen]);

  const pages = useMemo(() => {
    return buildRecapPages(entry, () => getGlobal().tokenInfo.byTokenId, lang, isSensitiveDataHidden);
  }, [entry, lang, isSensitiveDataHidden]);
  const pageOpenedAtRef = useRef(0);

  const handlePageChange = useLastCallback(() => {
    pageOpenedAtRef.current = performance.now();
  });

  const player = useStoryPlayer({
    isOpen,
    isMotionDisabled,
    pageCount: pages.length,
    isPaused: isShareOpen,
    copyState: undefined,
    sourceRef,
    sourceCopy,
    painter: studio.canHoldUpPage ? studio : undefined,
    rehearsal,
    onPageChange: handlePageChange,
    onClose,
  });
  const {
    shouldRender, isShown, isReady, index, pageKey, isPaused, hasStartedOver, cardRef, showPreviousPage, showNextPage,
  } = player;
  const isLastPage = index === pages.length - 1;
  // The pictures are drawn with the same device that the pages need
  const canShare = studio.canDraw && getCanShareFiles(PICTURE_TYPE);
  const resultsId = `${idPrefix}results`;
  const captionId = `${idPrefix}caption`;

  // Its title takes longer than a frame to draw, so that is done before the window starts to fly
  useSyncEffect(() => {
    if (isOpen || rehearsal) studio.getArtwork(pages[0].createArtwork).catch(() => undefined);
  }, [isOpen, pages, rehearsal, studio]);

  const fontStyle = `font-family: ${fonts.title.family}`;

  // Drawing a new page can hold up the click, whose own time says when it was made
  const handleShareClick = useLastCallback((e: React.MouseEvent) => {
    if (e.timeStamp - pageOpenedAtRef.current >= SHARE_DELAY) openShare();
  });

  // A held Enter would run through the pages and press Share after them
  const handleMainKeyDown = useLastCallback((e: React.KeyboardEvent) => {
    if (e.repeat) e.preventDefault();
  });

  useEffect(() => {
    if (isOpen && isReady) onShow();
  }, [isOpen, isReady, onShow]);

  // A button that goes with its page leaves the focus outside the dialog
  useEffect(() => {
    if (!isOpen || !isReady || document.activeElement !== document.body || getIsAnyModalOpen()) return;

    cardRef.current?.focus();
  }, [canShare, cardRef, index, isOpen, isReady]);

  function renderCopy(pageIndex: number, _: undefined, isShown: boolean) {
    const { caption } = pages[pageIndex];

    return (
      <div className={styles.copy} style={fontStyle} aria-hidden={!isShown}>
        {caption && <h2 id={isShown ? captionId : undefined} className={styles.caption}>{caption}</h2>}
      </div>
    );
  }

  // The button on the right stays the same one as its page changes, so it keeps the focus
  function renderControls() {
    return (
      <div className={styles.controls} style={fontStyle}>
        {index > 0 && (
          <button
            key="back"
            type="button"
            className={buildClassName(styles.button, styles.backButton)}
            aria-label={lang('Back')}
            onClick={showPreviousPage}
          >
            <i className={buildClassName(styles.chevron, 'icon-chevron-left')} aria-hidden />
          </button>
        )}
        {(!isLastPage || canShare) && (
          <button
            key="main"
            type="button"
            className={buildClassName(styles.button, styles.mainButton, isLastPage && styles.shareButton)}
            onClick={isLastPage ? handleShareClick : showNextPage}
            onKeyDown={handleMainKeyDown}
          >
            {lang(isLastPage ? 'Share' : '$year_recap_next')}
            {isLastPage ? (
              <svg className={styles.shareIcon} viewBox="0 0 19 16" aria-hidden>
                <path d={SHARE_ARROW_PATH} />
              </svg>
            ) : (
              <i className={buildClassName(styles.nextIcon, styles.chevron, 'icon-chevron-right')} aria-hidden />
            )}
          </button>
        )}
      </div>
    );
  }

  if (!shouldRender) return undefined;

  return (
    <>
      <StoryFrame
        player={player}
        labelId={`${resultsId} ${captionId}`}
        renderCopy={renderCopy}
        controls={renderControls()}
      >
        <RecapScene
          studio={studio}
          pages={pages}
          index={index}
          pageKey={pageKey}
          isShown={isShown}
          isPaused={isPaused}
          isMotionDisabled={isMotionDisabled}
          noFade={hasStartedOver}
          cardRef={cardRef}
          labelId={resultsId}
          style={fontStyle}
          getIsAtRest={rehearsal?.getIsAtRest}
          onDeviceChange={updateAfterDeviceChange}
        />
      </StoryFrame>
      <ShareModal
        // The pictures are of the pages as they were drawn: with the balance hidden since, they would still show the amounts
        key={`${lang.code}-${isSensitiveDataHidden ? 'masked' : 'plain'}`}
        isOpen={isOpen && isShareOpen}
        pages={pages}
        year={entry.recap.year}
        studio={studio}
        fonts={fonts}
        onClose={closeShare}
      />
    </>
  );
}

export default memo(withGlobal<OwnProps>((global): StateProps => ({
  animationLevel: global.settings.animationLevel,
  isSensitiveDataHidden: global.settings.isSensitiveDataHidden,
}))(YearRecapStories));
