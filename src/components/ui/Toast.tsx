import type { ElementRef, TeactNode } from '../../lib/teact/teact';
import React, { useEffect, useRef } from '../../lib/teact/teact';
import { getGlobal } from '../../global';

import type { ToastAnimatedIcon } from '../../global/types';

import { ANIMATION_LEVEL_MIN } from '../../config';
import { requestMutation } from '../../lib/fasterdom/fasterdom';
import buildClassName from '../../util/buildClassName';
import captureEscKeyListener from '../../util/captureEscKeyListener';
import { stopEvent } from '../../util/domEvents';
import { IS_ELECTRON } from '../../util/windowEnvironment';

import useFlag from '../../hooks/useFlag';
import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';
import useShowTransition from '../../hooks/useShowTransition';
import useTimeout from '../../hooks/useTimeout';

import AnimatedIconWithPreview from './AnimatedIconWithPreview';
import Portal from './Portal';

import styles from './Toast.module.scss';

// The toast comes in as it leaves, in reverse, and settles by the time its shine starts
const ENTER_DURATION = 300;
const ENTER_KEYFRAMES: Keyframe[] = [
  { opacity: 0, transform: 'translateY(-0.5rem) scale(0.96)' },
  { opacity: 1, transform: 'none' },
];
const LEAVE_DURATION = 220;
const LEAVE_KEYFRAMES: Keyframe[] = [
  { opacity: 1, transform: 'none' },
  { opacity: 0, transform: 'translateY(-0.5rem) scale(0.96)' },
];
const REDUCED_LEAVE_KEYFRAMES: Keyframe[] = [{ opacity: 1 }, { opacity: 0 }];

type OwnProps = {
  ref?: ElementRef<HTMLDivElement>;
  isOpen: boolean;
  canOpenDetails?: boolean;
  /** Tells of something that went wrong, so a chevron leads to its details */
  isProblem?: boolean;
  /** Keeps the toast open until `isOpen` is false, instead of closing it after `DURATION_MS` */
  isPersistent?: boolean;
  /** The owner animates the toast's entrance itself */
  hasOwnEntrance?: boolean;
  /** Shows without the fade, as when the owner's animations are off */
  shouldShowAtOnce?: boolean;
  message: TeactNode;
  description?: string;
  icon?: string;
  animatedIcon?: ToastAnimatedIcon;
  iconContent?: TeactNode;
  actionText?: string;
  className?: string;
  testId?: string;
  onAction?: NoneToVoidFunction;
  /** Called on a tap, before the toast closes */
  onClick?: NoneToVoidFunction;
  /**
   * Called after the toast closes. A persistent toast calls it when the user closes it, and the owner then sets
   * `isOpen` to false.
   */
  onDismiss?: NoneToVoidFunction;
};

const DURATION_MS = 5000;

function Toast({
  ref: toastRef,
  isOpen,
  canOpenDetails,
  isProblem,
  isPersistent,
  hasOwnEntrance,
  shouldShowAtOnce,
  message,
  description,
  icon,
  animatedIcon,
  iconContent,
  actionText,
  className,
  testId,
  onAction,
  onClick,
  onDismiss,
}: OwnProps) {
  const lang = useLang();
  const [isClosed, markClosed] = useFlag();
  const [isHovered, markHovered, unmarkHovered] = useFlag();

  const isShown = isOpen && !isClosed;
  const hasAction = Boolean(onAction);
  const hasIconPlace = Boolean(animatedIcon || iconContent);
  const dismiss = isPersistent ? onDismiss : markClosed;

  const { ref, shouldRender } = useShowTransition({
    ref: toastRef,
    isOpen: isShown,
    noOpenTransition: shouldShowAtOnce,
    withShouldRender: true,
    onCloseAnimationEnd: isPersistent ? undefined : onDismiss,
  });

  useTimeout(markClosed, isShown && !isPersistent && !isHovered ? DURATION_MS : undefined);

  // The leave starts after any entrance animation, so it overrides it
  const moveRef = useRef<Animation>();
  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    requestMutation(() => {
      moveRef.current?.cancel();

      if (!isShown) {
        moveRef.current = element.animate(
          getIsMotionReduced() ? REDUCED_LEAVE_KEYFRAMES : LEAVE_KEYFRAMES,
          { duration: LEAVE_DURATION, easing: 'ease-in', fill: 'forwards' },
        );
      } else if (!hasOwnEntrance && !getIsMotionReduced()) {
        // Reduced motion keeps the fade of the show transition alone
        moveRef.current = element.animate(ENTER_KEYFRAMES, {
          duration: ENTER_DURATION, easing: 'cubic-bezier(0.2, 0, 0, 1)',
        });
      } else {
        moveRef.current = undefined;
      }
    });
  }, [hasOwnEntrance, isShown, ref]);

  useEffect(() => (isShown && dismiss ? captureEscKeyListener(dismiss) : undefined), [isShown, dismiss]);

  const handleClick = useLastCallback(() => {
    onClick?.();
    dismiss?.();
  });

  const handleActionClick = useLastCallback((e: React.MouseEvent) => {
    stopEvent(e);

    onAction!();
    dismiss?.();
  });

  const handleDetailsClick = useLastCallback((e: React.MouseEvent) => {
    stopEvent(e);
    handleClick();
  });

  if (!shouldRender) return undefined;

  return (
    <Portal
      className={buildClassName(
        styles.container,
        IS_ELECTRON && styles.container_electron,
        hasAction && styles.container_withAction,
      )}
    >
      <div
        ref={ref}
        className={buildClassName(
          styles.toast,
          canOpenDetails && styles.toast_withDetails,
          !onClick && !dismiss && styles.toast_static,
          className,
        )}
        data-testid={testId}
        onClick={handleClick}
        onMouseEnter={markHovered}
        onMouseLeave={unmarkHovered}
      >
        <div
          className={buildClassName(
            styles.content, hasAction && styles.content_withAction, description && styles.content_twoLines,
          )}
          role="alert"
        >
          {icon && <i className={buildClassName(styles.icon, icon)} aria-hidden />}
          {hasIconPlace && (
            <span className={styles.iconPlace} aria-hidden>
              <span className={styles.iconFrame}>
                {animatedIcon ? (
                  <AnimatedIconWithPreview
                    tgsUrl={animatedIcon.tgsUrl}
                    previewUrl={animatedIcon.previewUrl}
                    size={animatedIcon.size}
                    nonInteractive
                    forceOnHeavyAnimation
                  />
                ) : iconContent}
              </span>
            </span>
          )}
          {description ? (
            <span className={styles.lines}>
              <span className={styles.message}>{message}</span>
              <span className={styles.description}>{description}</span>
            </span>
          ) : message}
        </div>
        {hasAction && (
          <button type="button" className={styles.action} onClick={handleActionClick}>
            {actionText}
          </button>
        )}
        {canOpenDetails && isProblem && (
          <i className={buildClassName(styles.chevron, 'icon-chevron-right')} aria-hidden />
        )}
        {canOpenDetails && (
          <button
            type="button"
            className={styles.details}
            aria-label={lang('Details')}
            disabled={!isShown || !onClick}
            onClick={handleDetailsClick}
          />
        )}
        {canOpenDetails && <span className={styles.shine} aria-hidden />}
      </div>
    </Portal>
  );
}

export default Toast;

function getIsMotionReduced() {
  return getGlobal().settings.animationLevel === ANIMATION_LEVEL_MIN
    || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
