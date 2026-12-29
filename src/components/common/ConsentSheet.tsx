import type { TeactNode } from '../../lib/teact/teact';
import React, { useEffect, useState } from '../../lib/teact/teact';

import buildClassName from '../../util/buildClassName';

import useLastCallback from '../../hooks/useLastCallback';

import Button from '../ui/Button';
import Modal from '../ui/Modal';

import styles from './ConsentSheet.module.scss';

// The sheet can open right under the finger, and the second tap of a double tap must not agree to anything
const AGREE_DELAY_MS = 500;

interface OwnProps {
  isOpen: boolean;
  title: TeactNode;
  children: TeactNode;
  /** Small text at the end of the content, for what a tap on the button agrees to */
  footnote?: TeactNode;
  buttonText: string;
  isButtonDisabled?: boolean;
  isButtonLoading?: boolean;
  dialogClassName?: string;
  onConfirm: NoneToVoidFunction;
  onClose: NoneToVoidFunction;
}

/**
 * A consent the user gives once: the app's bottom sheet on mobile and a centred modal on desktop. The sheet sizes to
 * its content up to the screen height, and past that the content scrolls above the button, which stays at the bottom.
 * With a footnote the button scrolls too, so nobody can agree before the text they agree to has been on the screen.
 * The close button, a swipe down, a tap outside, Back or Escape closes it.
 */
export default function ConsentSheet({
  isOpen, title, children, footnote, buttonText, isButtonDisabled, isButtonLoading, dialogClassName, onConfirm, onClose,
}: OwnProps) {
  const [canAgree, setCanAgree] = useState(false);
  const isWaiting = Boolean(footnote) && !canAgree;

  useEffect(() => {
    if (!isOpen) return undefined;

    const timer = window.setTimeout(() => setCanAgree(true), AGREE_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      setCanAgree(false);
    };
  }, [isOpen]);

  const handleConfirm = useLastCallback(() => {
    if (!isWaiting) onConfirm();
  });

  const footer = (
    <div className={styles.footer}>
      <Button
        className={buildClassName(styles.button, isWaiting && styles.waiting)}
        isPrimary
        isDisabled={isButtonDisabled}
        isLoading={isButtonLoading}
        onClick={handleConfirm}
      >
        {buttonText}
      </Button>
    </div>
  );

  return (
    <Modal
      isOpen={isOpen}
      title={title}
      hasCloseButton
      forceBottomSheet
      dialogClassName={dialogClassName}
      contentClassName={styles.sheet}
      onClose={onClose}
    >
      <div className={buildClassName(styles.scroll, 'custom-scroll')}>
        <div className={styles.content}>{children}</div>
        {Boolean(footnote) && <p className={styles.footnote}>{footnote}</p>}
        {Boolean(footnote) && footer}
      </div>
      {!footnote && footer}
    </Modal>
  );
}

export function ConsentFeatures({ children }: { children: TeactNode }) {
  // Safari drops list semantics when `list-style: none` is applied
  // eslint-disable-next-line jsx-a11y/no-redundant-roles
  return <ul className={styles.features} role="list">{children}</ul>;
}

export function ConsentFeature({ icon, children }: { icon: string; children: TeactNode }) {
  return (
    <li className={styles.feature}>
      <span className={styles.featureIcon} aria-hidden>
        <i className={`icon-${icon}`} />
      </span>
      <span className={styles.featureText}>{children}</span>
    </li>
  );
}

export function ConsentDisclosure({ children }: { children: TeactNode }) {
  return <div className={styles.disclosure}>{children}</div>;
}

export function ConsentDisclosureParagraph({ children }: { children: TeactNode }) {
  return <p className={styles.disclosureText}>{children}</p>;
}
