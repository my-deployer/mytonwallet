import type { ElementRef } from '../../lib/teact/teact';
import React, {
  memo, useEffect, useMemo, useRef,
} from '../../lib/teact/teact';
import { getGlobal, withGlobal } from '../../global';

import type { YearRecapEntry } from '../../global/types';
import type { GlassFonts } from './glass/typesetter';

import buildClassName from '../../util/buildClassName';
import { getCanShareFiles } from '../../util/share';
import useStoryPlayer from '../common/stories/useStoryPlayer';
import { ArtworkTurn } from './helpers/artworkTurn';
import { PICTURE_TYPE } from './helpers/drawRecapPicture';
import { buildRecapPages } from './helpers/pages';
import { RecapStudio } from './helpers/studio';

import useFlag from '../../hooks/useFlag';
import useIsMotionDisabled from '../../hooks/useIsMotionDisabled';
import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';
import useUniqueId from '../../hooks/useUniqueId';

import StoryFrame from '../common/stories/StoryFrame';
import RecapScene from './RecapScene';
import ShareModal from './ShareModal';

import styles from './YearRecapStories.module.scss';

interface OwnProps {
  isOpen: boolean;
  entry: YearRecapEntry;
  fonts: GlassFonts;
  /** The banner that opens the stories, which they grow out of and go back into */
  sourceRef: ElementRef<HTMLElement>;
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
  isOpen, entry, fonts, sourceRef, animationLevel, isSensitiveDataHidden, onClose,
}: OwnProps & StateProps) {
  const lang = useLang();
  const idPrefix = useUniqueId('year-recap-');
  const isMotionDisabled = useIsMotionDisabled(animationLevel);
  const [isShareOpen, openShare, closeShare] = useFlag();

  // They can close under the open window, which would then open with them the next time
  useEffect(() => {
    if (!isOpen) closeShare();
  }, [closeShare, isOpen]);

  const pages = useMemo(() => {
    return buildRecapPages(entry, getGlobal().tokenInfo.byTokenId, lang, isSensitiveDataHidden);
  }, [entry, lang, isSensitiveDataHidden]);
  const turn = useMemo(() => new ArtworkTurn(), []);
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
    onPageChange: handlePageChange,
    onPageDrag: (offset, time) => turn.drag(offset, time),
    onPageDragEnd: (time) => turn.release(time),
    onClose,
  });
  const {
    shouldRender, index, pageKey, isPaused, hasStartedOver, cardRef, showPreviousPage, showNextPage,
  } = player;
  const isLastPage = index === pages.length - 1;
  const resultsId = `${idPrefix}results`;
  const captionId = `${idPrefix}caption`;

  // What the pages are drawn with takes much memory, so it goes once the stories have closed
  const studio = useMemo(() => (
    shouldRender ? new RecapStudio(fonts, Boolean(lang.isRtl)) : undefined
  ), [fonts, lang.isRtl, shouldRender]);
  useEffect(() => () => studio?.destroy(), [studio]);

  const fontStyle = `font-family: ${fonts.title.family}`;

  // Drawing a new page can hold up the click, whose own time says when it was made
  const handleShareClick = useLastCallback((e: React.MouseEvent) => {
    if (e.timeStamp - pageOpenedAtRef.current >= SHARE_DELAY) openShare();
  });

  // A held Enter would run through the pages and press Share after them
  const handleMainKeyDown = useLastCallback((e: React.KeyboardEvent) => {
    if (e.repeat) e.preventDefault();
  });

  // A button that goes with its page leaves the focus outside the dialog
  useEffect(() => {
    if (isOpen && document.activeElement === document.body) cardRef.current?.focus();
  }, [cardRef, index, isOpen]);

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
    // The pictures are drawn with the same device that the pages need
    const canShare = studio?.canDraw && getCanShareFiles(PICTURE_TYPE);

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

  if (!shouldRender || !studio) return undefined;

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
          isPaused={isPaused}
          isMotionDisabled={isMotionDisabled}
          turn={turn}
          noFade={hasStartedOver}
          cardRef={cardRef}
          labelId={resultsId}
          style={fontStyle}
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
