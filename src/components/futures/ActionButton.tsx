import React, { memo } from '../../lib/teact/teact';
import { withGlobal } from '../../global';

import type { Theme } from '../../global/types';

import { ANIMATED_STICKER_ICON_SPEED } from '../../config';
import buildClassName from '../../util/buildClassName';
import { IS_TOUCH_ENV } from '../../util/windowEnvironment';
import { ANIMATED_STICKERS_PATHS } from '../ui/helpers/animatedAssets';

import useAppTheme from '../../hooks/useAppTheme';
import useFlag from '../../hooks/useFlag';
import useLastCallback from '../../hooks/useLastCallback';
import useLockTip from './hooks/useLockTip';

import AnimatedIconWithPreview from '../ui/AnimatedIconWithPreview';
import Button from '../ui/Button';

import styles from './ActionButton.module.scss';

type ActionKind = 'long' | 'short' | 'primary' | 'secondary';

const STICKER_KEYS: Partial<Record<ActionKind, 'iconLong' | 'iconShort'>> = {
  long: 'iconLong',
  short: 'iconShort',
};
// White like the label on the green and red capsules
const STICKER_COLOR = '#FFFFFF';
// The animation leaves wider margins around the glyph than an 18 px icon, so its larger canvas keeps the glyph size
const STICKER_SIZE_PX = 22;

interface OwnProps {
  kind: ActionKind;
  label: string;
  className?: string;
  isDisabled?: boolean;
  isLoading?: boolean;
  lockReason?: string;
  // For buttons at the top of a screen, where a tip above would go under the header
  isTipBelow?: boolean;
  onClick?: NoneToVoidFunction;
}

interface StateProps {
  theme: Theme;
}

function ActionButton({
  kind, label, className, isDisabled, isLoading, lockReason, isTipBelow, theme, onClick,
}: OwnProps & StateProps) {
  const appTheme = useAppTheme(theme);
  const stickerKey = STICKER_KEYS[kind];
  const [isAnimating, play, stop] = useFlag();

  const handleAction = useLastCallback(() => {
    if (IS_TOUCH_ENV && stickerKey) {
      play();
    }
    onClick?.();
  });
  const {
    rootRef, tipRef, shouldRenderTip, handleClick,
  } = useLockTip(lockReason, handleAction);

  return (
    <div ref={rootRef} className={buildClassName(styles.wrapper, className)}>
      <Button
        isSimple
        isDisabled={!lockReason && (isDisabled || isLoading)}
        isLoading={isLoading}
        className={buildClassName(styles.root, styles[kind], lockReason && styles.locked, isLoading && styles.loading)}
        ariaLabel={lockReason ? `${label}. ${lockReason}` : undefined}
        onClick={handleClick}
        onMouseEnter={stickerKey && !IS_TOUCH_ENV && !isDisabled && !lockReason ? play : undefined}
      >
        {renderIcon()}
        <span className={styles.label}>{label}</span>
      </Button>
      {shouldRenderTip && (
        <div ref={tipRef} role="tooltip" className={buildClassName(styles.tip, isTipBelow && styles.tip_below)}>
          {lockReason}
        </div>
      )}
    </div>
  );

  function renderIcon() {
    if (lockReason) return <i className={buildClassName(styles.icon, styles.lockIcon, 'icon-lock')} aria-hidden />;
    if (!stickerKey) return undefined;

    const stickerPaths = ANIMATED_STICKERS_PATHS[appTheme];

    return (
      <AnimatedIconWithPreview
        play={isAnimating}
        size={STICKER_SIZE_PX}
        speed={ANIMATED_STICKER_ICON_SPEED}
        className={styles.sticker}
        color={STICKER_COLOR}
        nonInteractive
        forceOnHeavyAnimation
        tgsUrl={stickerPaths[stickerKey]}
        previewUrl={stickerPaths.preview[stickerKey]}
        onEnded={stop}
      />
    );
  }
}

export default memo(withGlobal<OwnProps>((global): StateProps => {
  return {
    theme: global.settings.theme,
  };
})(ActionButton));
