import React, { memo, useRef } from '../../lib/teact/teact';

import { requestMutation } from '../../lib/fasterdom/fasterdom';
import buildClassName from '../../util/buildClassName';

import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';
import useStories from './hooks/useStories';

import styles from './OnboardingButton.module.scss';

const SCROLL_CONTAINER_SELECTOR = '.custom-scroll';

interface OwnProps {
  className?: string;
}

function OnboardingButton({ className }: OwnProps) {
  const lang = useLang();
  const ref = useRef<HTMLButtonElement>();
  const scrollTopRef = useRef(0);
  const { Stories, areStoriesOpen, openStories, closeStories } = useStories(ref);

  const handleClick = useLastCallback(() => {
    scrollTopRef.current = ref.current!.closest(SCROLL_CONTAINER_SELECTOR)?.scrollTop ?? 0;
    void openStories();
  });

  const handleStoriesClose = useLastCallback(() => {
    closeStories();
    // Back can restore an older scroll position before the next frame
    requestMutation(() => {
      const button = ref.current;
      if (!button) return;

      button.closest(SCROLL_CONTAINER_SELECTOR)?.scrollTo({ top: scrollTopRef.current, behavior: 'instant' });
      button.focus({ preventScroll: true });
    });
  });

  return (
    <>
      <button
        ref={ref}
        type="button"
        className={buildClassName(styles.root, className)}
        aria-haspopup="dialog"
        onClick={handleClick}
      >
        <svg className={styles.icon} viewBox="0 0 9 10" aria-hidden>
          <path d="M0 .9v8.2a.8.8 0 0 0 1.2.7l7.4-4.1a.8.8 0 0 0 0-1.4L1.2.2A.8.8 0 0 0 0 .9z" />
        </svg>
        {lang('How Futures Work')}
      </button>
      {Stories && <Stories isOpen={areStoriesOpen} sourceRef={ref} onClose={handleStoriesClose} />}
    </>
  );
}

export default memo(OnboardingButton);
