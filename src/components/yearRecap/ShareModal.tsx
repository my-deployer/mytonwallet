import React, {
  memo, onFullyIdle, useEffect, useMemo, useRef, useState,
} from '../../lib/teact/teact';
import { getActions } from '../../global';

import type { GlassFonts } from './glass/typesetter';
import type { RecapPage } from './helpers/pages';
import type { RecapStudio } from './helpers/studio';

import { APP_NAME } from '../../config';
import { requestMeasure, requestMutation } from '../../lib/fasterdom/fasterdom';
import buildClassName from '../../util/buildClassName';
import captureKeyboardListeners from '../../util/captureKeyboardListeners';
import { vibrateOnSuccess } from '../../util/haptics';
import { logDebugError } from '../../util/logs';
import { getCanSaveSeveralFiles, shareFiles } from '../../util/share';
import { IS_ELECTRON } from '../../util/windowEnvironment';
import { drawRecapPicture, PICTURE_TYPE } from './helpers/drawRecapPicture';

import useFlag from '../../hooks/useFlag';
import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';

import Button from '../ui/Button';
import Modal from '../ui/Modal';

import styles from './ShareModal.module.scss';

interface OwnProps {
  isOpen: boolean;
  pages: RecapPage[];
  year: number;
  studio: RecapStudio;
  fonts: GlassFonts;
  onClose: NoneToVoidFunction;
}

interface Picture {
  file: File;
  url: string;
}

/** How large the cards next to the chosen one are */
const NEIGHBOUR_SCALE = 0.92;
/** How long the button says that the pictures are saved */
const SAVED_DURATION = 2000;

/** The pages of the recap as pictures, the last page first: one to choose and share, or all of them to save */
function ShareModal({
  isOpen, pages, year, studio, fonts, onClose,
}: OwnProps) {
  const lang = useLang();
  const carouselRef = useRef<HTMLDivElement>();
  const picturePages = useMemo(() => pages.slice().reverse(), [pages]);
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [chosenIndex, setChosenIndex] = useState(0);
  const [isSharing, markSharing, unmarkSharing] = useFlag();
  const [isSaving, markSaving, unmarkSaving] = useFlag();
  const [isSaved, markSaved, unmarkSaved] = useFlag();

  const picturesRef = useRef(pictures);
  picturesRef.current = pictures;
  // Kept in a state, as Teact clears a component's own refs once it unmounts
  const [lifetime] = useState(() => ({ isOver: false }));
  useEffect(() => () => {
    lifetime.isOver = true;
    picturesRef.current.forEach(({ url }) => URL.revokeObjectURL(url));
  }, [lifetime]);

  const drawNextPicture = useLastCallback(async (getIsCancelled: () => boolean) => {
    const index = pictures.length;
    if (index >= picturePages.length) return;

    try {
      const blob = await drawRecapPicture(
        picturePages[index], studio, fonts, Boolean(lang.isRtl), () => lifetime.isOver,
      );
      // The window can be gone by now, and nothing would release the address of a picture made after that
      if (!blob || lifetime.isOver) return;

      const file = new File([blob], `year-recap-${year}-${index + 1}.jpg`, { type: blob.type });
      setPictures([...pictures, { file, url: URL.createObjectURL(file) }]);
    } catch (err) {
      logDebugError('ShareModal', err);
      if (getIsCancelled()) return;
      getActions().showError({ error: 'Unexpected' });
      onClose();
    }
  });

  // Drawing holds up everything else for a while, so each picture waits for a quiet moment
  useEffect(() => {
    if (!isOpen) return undefined;

    let isCancelled = false;
    onFullyIdle(() => {
      if (!isCancelled) void drawNextPicture(() => isCancelled);
    });

    return () => {
      isCancelled = true;
    };
  }, [drawNextPicture, isOpen, pictures]);

  // The card in the middle is as large as its place, and the ones at its sides get smaller on their way from there
  const updateCards = useLastCallback(() => {
    requestMeasure(() => {
      const carousel = carouselRef.current;
      if (!carousel) return;

      const middle = carousel.scrollLeft + carousel.clientWidth / 2;
      const cards = Array.from(carousel.children) as HTMLElement[];
      const step = Math.abs(cards[1].offsetLeft - cards[0].offsetLeft);
      const distances = cards.map((card) => Math.abs(card.offsetLeft + card.offsetWidth / 2 - middle) / step);
      setChosenIndex(distances.indexOf(Math.min(...distances)));

      requestMutation(() => {
        cards.forEach((card, index) => {
          card.style.transform = `scale(${1 - (1 - NEIGHBOUR_SCALE) * Math.min(1, distances[index])})`;
        });
      });
    });
  });

  useEffect(() => {
    if (isOpen) updateCards();
  }, [isOpen, updateCards]);

  const chooseCard = useLastCallback((index: number) => {
    const card = carouselRef.current!.children[index] as HTMLElement | undefined;
    card?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  });

  // The arrows point at a side of the screen, so in a right-to-left language the left one goes forward
  const handleArrowKey = useLastCallback((isLeft: boolean) => {
    chooseCard(isLeft !== lang.isRtl ? chosenIndex - 1 : chosenIndex + 1);
  });

  useEffect(() => (isOpen ? captureKeyboardListeners({
    onLeft: () => handleArrowKey(true),
    onRight: () => handleArrowKey(false),
  }) : undefined), [handleArrowKey, isOpen]);

  const share = useLastCallback(async (files: File[]) => {
    markSharing();
    try {
      return await shareFiles(files, lang('$year_recap_summary_title', APP_NAME));
    } catch (err) {
      logDebugError('ShareModal', err);
      getActions().showError({ error: 'Unexpected' });
      return false;
    } finally {
      unmarkSharing();
    }
  });

  const handleShare = useLastCallback(() => {
    void share([pictures[chosenIndex].file]);
  });

  const handleSaveAll = useLastCallback(async () => {
    markSaving();
    const isDone = await share(pictures.map(({ file }) => file));
    unmarkSaving();
    if (!isDone) return;

    void vibrateOnSuccess();
    markSaved();
    setTimeout(unmarkSaved, SAVED_DURATION);
  });

  return (
    <Modal
      isOpen={isOpen}
      title={lang('$year_recap_choose_picture')}
      hasCloseButton
      shouldDimParent
      contentClassName={styles.content}
      onClose={onClose}
    >
      <div ref={carouselRef} className={buildClassName(styles.carousel, 'capture-scroll')} onScroll={updateCards}>
        {picturePages.map(({ id, heading, results }, index) => (
          <div key={id} className={styles.card} onClick={() => chooseCard(index)}>
            {pictures[index] && (
              <img
                src={pictures[index].url}
                alt={[heading, ...results.map(({ title, value }) => `${title}: ${value}`)].filter(Boolean).join(', ')}
                className={styles.picture}
                draggable={false}
              />
            )}
          </div>
        ))}
      </div>
      <div className={styles.dots} aria-hidden>
        {picturePages.map(({ id }, index) => (
          <span key={id} className={buildClassName(styles.dot, index === chosenIndex && styles.dotChosen)} />
        ))}
      </div>
      <div className={styles.buttons}>
        <Button
          isPrimary
          className={styles.button}
          isLoading={!pictures[chosenIndex]}
          isDisabled={isSharing}
          onClick={handleShare}
        >
          {lang('$year_recap_share_picture')}
        </Button>
        {/* The desktop app would ask where to save each of them, and an iOS browser with no sharing UI takes one */}
        {!IS_ELECTRON && getCanSaveSeveralFiles(PICTURE_TYPE) && (
          <Button
            className={styles.button}
            isLoading={isSaving || pictures.length < picturePages.length}
            isDisabled={isSharing || isSaved}
            onClick={handleSaveAll}
          >
            {lang(isSaved ? '$year_recap_saved' : '$year_recap_save_all')}
          </Button>
        )}
      </div>
    </Modal>
  );
}

export default memo(ShareModal);
