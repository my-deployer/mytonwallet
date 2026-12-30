import type { TeactNode } from '../../../lib/teact/teact';
import React from '../../../lib/teact/teact';

import type { StoryPlayer } from './useStoryPlayer';

import buildClassName from '../../../util/buildClassName';

import useLang from '../../../hooks/useLang';

import Portal from '../../ui/Portal';

import styles from './StoryFrame.module.scss';

interface OwnProps<T> {
  player: StoryPlayer<T>;
  /** The element that names the current page */
  labelId: string;
  /** The pages' pictures, under everything else in the window */
  children: TeactNode;
  /** The text of a page with its buttons. One that is not shown fades out after its page has been left. */
  renderCopy: (index: number, state: T, isShown: boolean) => TeactNode;
  /** The buttons under the copy, which stay as the pages change */
  controls?: TeactNode;
}

/** The window of the stories that `player` plays, with the pages' progress, their copy and the close button */
function StoryFrame<T>({
  player, labelId, children, renderCopy, controls,
}: OwnProps<T>) {
  const {
    isOpen, shouldRender, isReady, index, pageKey, pageCount, pageDuration, isPaused, copyState, leavingCopies,
    isCopyEntering, rootRef, cardRef, backdropRef, tapHandlers, handleCopyLeft, handleProgressEnd, onClose,
  } = player;
  const lang = useLang();

  // A page without a duration fills its bar at once
  function renderProgress() {
    return (
      <div className={styles.progress}>
        {Array.from({ length: pageCount }, (_, barIndex) => (
          <span key={barIndex} className={styles.progressBar}>
            {(barIndex < index || (barIndex === index && !pageDuration)) && <span className={styles.progressFill} />}
            {barIndex === index && Boolean(pageDuration) && (
              <span
                key={pageKey}
                className={buildClassName(
                  styles.progressFill, styles.progressFillActive, isPaused && styles.paused,
                )}
                style={`--progress-duration: ${pageDuration}s`}
                onAnimationEnd={handleProgressEnd}
              />
            )}
          </span>
        ))}
      </div>
    );
  }

  // The previous copy fades out where it stood, and the new one rises in once the previous one has nearly gone
  function renderCopies() {
    return (
      <div className={styles.copies} teactFastList>
        {leavingCopies.map(({ key, index: leftIndex, state }) => (
          <div
            key={key}
            className={buildClassName(styles.copySlot, styles.copyLeaving)}
            data-copy-key={key}
            aria-hidden
            onAnimationEnd={handleCopyLeft}
          >
            {renderCopy(leftIndex, state, false)}
          </div>
        ))}
        <div key={pageKey} className={buildClassName(styles.copySlot, isCopyEntering && styles.copyEntering)}>
          {renderCopy(index, copyState, true)}
        </div>
      </div>
    );
  }

  if (!shouldRender) return undefined;

  return (
    <Portal>
      <div ref={rootRef} className={buildClassName(styles.root, !isReady && styles.waiting, !isOpen && styles.closing)}>
        <div ref={backdropRef} className={styles.backdrop} onClick={onClose} />
        <div
          ref={cardRef}
          className={styles.card}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby={labelId}
        >
          <div className={styles.tapArea} {...tapHandlers} />
          {children}
          {renderCopies()}
          {controls}
          {renderProgress()}
          <button type="button" className={styles.close} aria-label={lang('Close')} onClick={onClose}>
            <i className="icon-close" aria-hidden data-story-part="close" />
          </button>
        </div>
      </div>
    </Portal>
  );
}

export default StoryFrame;
