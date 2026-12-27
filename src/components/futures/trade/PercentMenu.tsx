import React, { memo, useEffect, useMemo, useRef, useState } from '../../../lib/teact/teact';

import type { IAnchorPosition } from '../../../global/types';
import type { Layout } from '../../../hooks/useMenuPosition';

import buildClassName from '../../../util/buildClassName';
import { stopEvent } from '../../../util/domEvents';
import { formatSignedPercent } from '../../../util/formatNumber';
import trapFocus from '../../../util/trapFocus';

import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';

import Button from '../../ui/Button';
import DropdownMenu from '../../ui/DropdownMenu';

import tradeStyles from '../../swap/TokenTrade.module.scss';
import styles from './TradeForm.module.scss';

interface OwnProps {
  /** The menu closes with its form, which stays rendered for the animation of leaving it */
  isActive: boolean;
  /** The changes of the entered amount, in percent */
  percents: number[];
  isDisabled?: boolean;
  onSelect: (percent: number) => void;
}

// The menu stands over the middle of the button, as on mobile
const MENU_LAYOUT: Layout = { withPortal: true, isCenteredOnTrigger: true };

/**
 * The button beside the amount of the edit form together with the menu of its changes in percent. The menu stays open
 * after a choice, so the changes add up tap by tap, until a press outside it.
 */
function PercentMenu({
  isActive, percents, isDisabled, onSelect,
}: OwnProps) {
  const lang = useLang();

  const buttonRef = useRef<HTMLButtonElement>();
  const menuRef = useRef<HTMLDivElement>();
  const [anchor, setAnchor] = useState<IAnchorPosition | undefined>();
  const isOpen = Boolean(anchor);

  const items = useMemo(
    () => percents.map((percent) => ({
      value: String(percent), name: formatSignedPercent(percent), noTranslate: true, shouldKeepOpen: true,
    })),
    [percents],
  );

  const getTriggerElement = useLastCallback(() => buttonRef.current);
  const getRootElement = useLastCallback(() => document.body);
  const getMenuElement = useLastCallback(() => menuRef.current);
  const getLayout = useLastCallback(() => MENU_LAYOUT);
  const closeMenu = useLastCallback(() => setAnchor(undefined));

  useEffect(() => {
    if (!isActive) closeMenu();
  }, [isActive]);

  // The menu stands outside the dialog, which keeps Tab to itself, so the open menu takes Tab over
  useEffect(() => {
    if (!isOpen) return undefined;

    const buttonElement = buttonRef.current;
    const menuElement = menuRef.current!;
    const releaseFocus = trapFocus(menuElement);

    return () => {
      releaseFocus();
      if (menuElement.contains(document.activeElement)) buttonElement?.focus();
    };
  }, [isOpen]);

  const handleButtonClick = useLastCallback(() => {
    if (isOpen) {
      closeMenu();
      return;
    }

    const { left, top, width, height } = buttonRef.current!.getBoundingClientRect();
    setAnchor({ x: left + width / 2, y: top + height / 2 });
  });

  const handleSelect = useLastCallback((value: string) => onSelect(Number(value)));

  return (
    <>
      <Button
        ref={buttonRef}
        isRound
        isDisabled={isDisabled}
        className={buildClassName(tradeStyles.headerButton, styles.percentButton)}
        ariaLabel={`${lang('Amount')}, %`}
        // Keeps the focus in the amount, so typing goes on after a change
        onMouseDown={stopEvent}
        onClick={handleButtonClick}
      >
        ±%
      </Button>
      <DropdownMenu
        ref={menuRef}
        isOpen={isOpen}
        withPortal
        items={items}
        menuAnchor={anchor}
        bubbleClassName={styles.percentMenu}
        getTriggerElement={getTriggerElement}
        getRootElement={getRootElement}
        getMenuElement={getMenuElement}
        getLayout={getLayout}
        onSelect={handleSelect}
        onClose={closeMenu}
      />
    </>
  );
}

export default memo(PercentMenu);
