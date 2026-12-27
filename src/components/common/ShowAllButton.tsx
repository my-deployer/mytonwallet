import React, { memo, useRef, useState } from '../../lib/teact/teact';

import type { IAnchorPosition } from '../../global/types';
import type { Layout } from '../../hooks/useMenuPosition';
import type { DropdownItem } from '../ui/Dropdown';

import { ACTIVITY_PREVIEW_LIMITS } from '../../config';
import buildClassName from '../../util/buildClassName';
import { formatNumber } from '../../util/formatNumber';
import { toNativeDigits } from '../../util/nativeDigits';

import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';

import Button from '../ui/Button';
import DropdownMenu from '../ui/DropdownMenu';

import styles from './ShowAllButton.module.scss';

const LIMIT_MENU_ITEMS: DropdownItem[] = ACTIVITY_PREVIEW_LIMITS.map((limit) => ({
  value: String(limit),
  name: `Top ${limit}`,
}));

interface OwnProps {
  /** The class of the font icon, such as `icon-show-all` */
  icon: string;
  label: string;
  /** The number in the badge after the label. The badge hides at zero. */
  amount?: number;
  /** Pins the button to the bottom of its card, above the scrolled list, with a blurred background. Not with a menu. */
  isFloating?: boolean;
  testId?: string;
  /**
   * How many of the newest items the preview above the row shows. With `onLimitChange`, ⋯ at the end of the row
   * sets it.
   */
  limit?: number;
  onClick: NoneToVoidFunction;
  onLimitChange?: (limit: number) => void;
}

function ShowAllButton({
  icon, label, amount, isFloating, testId, limit, onClick, onLimitChange,
}: OwnProps) {
  const lang = useLang();
  const menuButtonRef = useRef<HTMLButtonElement>();
  const menuRef = useRef<HTMLDivElement>();
  const [menuAnchor, setMenuAnchor] = useState<IAnchorPosition>();

  // The ⋯ lies over the row, beside its button, so its click never reaches the row or the card around it
  const openMenu = useLastCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const { left, right, bottom: y } = e.currentTarget.getBoundingClientRect();
    setMenuAnchor({ x: lang.isRtl ? left : right, y });
  });

  const closeMenu = useLastCallback(() => {
    setMenuAnchor(undefined);
  });

  const handleMenuSelect = useLastCallback((value: string) => {
    onLimitChange!(Number(value));
  });

  const getTriggerElement = useLastCallback(() => menuButtonRef.current);
  const getRootElement = useLastCallback(() => document.body);
  const getMenuElement = useLastCallback(() => menuRef.current);
  const getLayout = useLastCallback((): Layout => ({
    withPortal: true,
    doNotCoverTrigger: true,
    preferredPositionX: lang.isRtl ? 'left' : 'right',
  }));

  const button = (
    <Button
      isSimple
      className={buildClassName(styles.root, isFloating && !onLimitChange && styles.floating)}
      testId={testId}
      onClick={onClick}
    >
      <i className={buildClassName(styles.icon, icon)} aria-hidden />
      <span className={styles.label}>{label}</span>
      {Boolean(amount) && <span className={styles.badge}>{toNativeDigits(formatNumber(amount))}</span>}
    </Button>
  );

  if (!onLimitChange) return button;

  return (
    <div className={styles.withMenu}>
      {button}
      <button
        ref={menuButtonRef}
        type="button"
        className={styles.menuButton}
        aria-label={lang('More')}
        onClick={openMenu}
      >
        <i className="icon-menu-dots" aria-hidden />
      </button>
      <DropdownMenu
        ref={menuRef}
        isOpen={Boolean(menuAnchor)}
        items={LIMIT_MENU_ITEMS}
        selectedValue={limit !== undefined ? String(limit) : undefined}
        menuAnchor={menuAnchor}
        shouldTranslateOptions
        withPortal
        getTriggerElement={getTriggerElement}
        getRootElement={getRootElement}
        getMenuElement={getMenuElement}
        getLayout={getLayout}
        onSelect={handleMenuSelect}
        onClose={closeMenu}
      />
    </div>
  );
}

export default memo(ShowAllButton);
