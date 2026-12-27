import React, { memo } from '../../../lib/teact/teact';
import { getActions } from '../../../global';

import type { ApiChain } from '../../../api/types';
import type { DropdownItem } from '../../ui/Dropdown';

import { copyTextToClipboard } from '../../../util/clipboard';
import { openUrl } from '../../../util/openUrl';
import { shortenAddress } from '../../../util/shortenAddress';
import { getExplorerTransactionUrl } from '../../../util/url';

import useFlag from '../../../hooks/useFlag';
import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';

import DropdownMenu from '../../ui/DropdownMenu';
import DetailRow from '../DetailRow';

import styles from './TradeModal.module.scss';

type MenuAction = 'copy' | 'explorer';

interface OwnProps {
  /** The hash of the transaction that moved the funds */
  hash: string;
  /** Chain the hash was broadcast on. A withdrawal and an older CCTP deposit are Arbitrum. */
  chain?: ApiChain;
  /** The row's title, Operation ID unless the hash is named otherwise where it shows */
  label?: string;
}

// The menu of the Operation ID in the details of an activity
const OPERATION_MENU_ITEMS: DropdownItem<MenuAction>[] = [
  { value: 'copy', name: 'Copy', fontIcon: 'menu-copy' },
  { value: 'explorer', name: 'View on Explorer', fontIcon: 'menu-globe' },
];

const SWAP_MENU_ITEMS: DropdownItem<MenuAction>[] = [
  { value: 'copy', name: 'Copy Swap ID', fontIcon: 'menu-copy' },
  { value: 'explorer', name: 'View on Explorer', fontIcon: 'menu-globe' },
];

/** The Operation ID row of a transfer, which copies the hash or opens it in that chain's explorer */
function TransferId({ hash, chain = 'arbitrum', label }: OwnProps) {
  const { showToast } = getActions();
  const lang = useLang();

  const [isMenuOpen, openMenu, closeMenu] = useFlag();

  const handleSelect = useLastCallback((action: MenuAction) => {
    if (action === 'copy') {
      void copyTextToClipboard(hash);
      showToast({ message: lang('Copied'), icon: 'icon-copy' });
      return;
    }

    const url = getExplorerTransactionUrl(chain, { hash });
    if (url) void openUrl(url);
  });

  return (
    <DetailRow
      label={label ?? lang('Operation ID')}
      value={(
        <>
          <button type="button" className={styles.transferId} onClick={openMenu}>
            {shortenAddress(hash)}
          </button>
          <DropdownMenu
            isOpen={isMenuOpen}
            items={OPERATION_MENU_ITEMS}
            shouldTranslateOptions
            menuPositionX="right"
            menuPositionY="bottom"
            onSelect={handleSelect}
            onClose={closeMenu}
          />
        </>
      )}
      valueClassName={styles.transferIdWrapper}
    />
  );
}

export default memo(TransferId);

interface SwapIdProps {
  /** 1Click swap id or Relay request id, or the deposit address when the activity has no id */
  id: string;
  /** Explorer page of the swap. A Near Intents deposit memo has none. */
  url?: string;
}

/** The Swap ID of a swap deposit, which copies the id or opens the swap, as a swap activity does */
export const DepositSwapId = memo(function DepositSwapId({ id, url }: SwapIdProps) {
  const { showToast } = getActions();
  const lang = useLang();

  const [isMenuOpen, openMenu, closeMenu] = useFlag();

  const handleSelect = useLastCallback((action: MenuAction) => {
    if (action === 'copy') {
      void copyTextToClipboard(id);
      showToast({ message: lang('Swap ID Copied'), icon: 'icon-copy' });
      return;
    }

    if (url) void openUrl(url);
  });

  return (
    <DetailRow
      label={lang('Swap ID')}
      value={(
        <>
          <button type="button" className={styles.transferId} onClick={openMenu}>
            {shortenAddress(id)}
          </button>
          <DropdownMenu
            isOpen={isMenuOpen}
            items={url ? SWAP_MENU_ITEMS : SWAP_MENU_ITEMS.filter((item) => item.value === 'copy')}
            shouldTranslateOptions
            menuPositionX="right"
            menuPositionY="bottom"
            onSelect={handleSelect}
            onClose={closeMenu}
          />
        </>
      )}
      valueClassName={styles.transferIdWrapper}
    />
  );
});
