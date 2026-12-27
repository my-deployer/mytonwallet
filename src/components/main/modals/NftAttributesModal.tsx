import React, { memo, useEffect, useMemo, useRef, useState } from '../../../lib/teact/teact';
import { getActions, withGlobal } from '../../../global';

import type { ApiNft, ApiNftAttribute } from '../../../api/types';
import {
  type Account,
  type GlobalState,
  type IAnchorPosition,
  MediaType,
  type SavedAddress,
  type Theme,
} from '../../../global/types';

import { IS_EXPLORER } from '../../../config';
import {
  selectCurrentAccountId,
  selectCurrentAccountNftOnChain,
  selectCurrentAccountState,
  selectNetworkAccounts,
} from '../../../global/selectors';
import buildClassName from '../../../util/buildClassName';
import { getChainTitle } from '../../../util/chain';
import { getCountDaysToDate } from '../../../util/dateFormat';
import { getDnsExpirationDate } from '../../../util/dns';
import { stopEvent } from '../../../util/domEvents';
import { getLocalAddressName } from '../../../util/getLocalAddressName';
import { disableSwipeToClose, enableSwipeToClose } from '../../../util/modalSwipeManager';
import { IS_ELECTRON, IS_MAC_OS } from '../../../util/windowEnvironment';

import useAppTheme from '../../../hooks/useAppTheme';
import useCurrentOrPrev from '../../../hooks/useCurrentOrPrev';
import { useDeviceScreen } from '../../../hooks/useDeviceScreen';
import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';
import useSyncEffect from '../../../hooks/useSyncEffect';

import AnimatedIconWithPreview from '../../ui/AnimatedIconWithPreview';
import InteractiveTextField from '../../ui/InteractiveTextField';
import Modal from '../../ui/Modal';
import NftMenu from '../sections/Content/NftMenu';

import styles from './NftAttributesModal.module.scss';

import noImageSrcDark from '../../../assets/nftNoImageDark.svg';
import noImageSrcLight from '../../../assets/nftNoImageLight.svg';

interface StateProps {
  nft?: ApiNft;
  isNftFetched?: true;
  /** The account holds this NFT on its chain, so the viewer, which shows the account's list, can open it */
  isNftHeld?: boolean;
  ownerAddress?: string;
  theme: Theme;
  dnsExpiration?: Record<string, number>;
  accounts?: Record<string, Account>;
  currentAccountId: string;
  savedAddresses?: SavedAddress[];
}

const FOLD_LIMIT = 5;
const ANIMATED_ICON_SIZE = 250; // Preview size (500px) / 2

function NftAttributesModal({
  nft,
  isNftFetched,
  isNftHeld,
  ownerAddress,
  theme,
  dnsExpiration,
  accounts,
  currentAccountId,
  savedAddresses,
}: StateProps) {
  const { closeNftAttributesModal, openMediaViewer, openNftCollection } = getActions();

  const lang = useLang();
  const appTheme = useAppTheme(theme);
  const menuButtonRef = useRef<HTMLButtonElement>();
  const [menuAnchor, setMenuAnchor] = useState<IAnchorPosition>();
  const { isPortrait } = useDeviceScreen();

  const isOpen = !!nft;
  const renderedNft = useCurrentOrPrev(nft, true);
  // Kept while closing, so the closing content shows the owner of its own NFT
  const renderedOwnerAddressRef = useRef<string>();
  if (isOpen) renderedOwnerAddressRef.current = ownerAddress;
  const renderedOwnerAddress = renderedOwnerAddressRef.current;
  const {
    chain,
    isScam,
    thumbnail,
    metadata: { lottie, attributes },
  } = renderedNft || { metadata: {} };
  const [hasImage, setHasImage] = useState<boolean>(Boolean(thumbnail));
  const attributesCount = attributes?.length || 0;
  const [isFolded, setIsFolded] = useState(attributesCount > FOLD_LIMIT);
  const tonDnsExpiration = getDnsExpirationDate(renderedNft, dnsExpiration);
  const dnsExpireInDays = tonDnsExpiration ? getCountDaysToDate(tonDnsExpiration) : undefined;
  const list = attributes?.slice(0, isFolded ? FOLD_LIMIT : undefined) || [];
  const isNoData = !renderedOwnerAddress && !renderedNft?.description && list.length === 0;

  useEffect(() => {
    setHasImage(Boolean(thumbnail));
  }, [thumbnail]);

  const ownerAddressName = useMemo(() => {
    if (!chain || !renderedOwnerAddress) return undefined;

    return getLocalAddressName({
      address: renderedOwnerAddress,
      chain,
      currentAccountId,
      accounts,
      savedAddresses,
    });
  }, [accounts, chain, currentAccountId, renderedOwnerAddress, savedAddresses]);

  useSyncEffect(() => {
    setIsFolded(attributesCount > FOLD_LIMIT + 1);
  }, [attributesCount, nft]);

  useEffect(() => {
    if (!isOpen) return undefined;

    disableSwipeToClose();

    return enableSwipeToClose;
  }, [isOpen]);

  function handleImageLoadError() {
    setHasImage(false);
  }

  const handleOpenMenu = useLastCallback(() => {
    const { left, right, y } = menuButtonRef.current!.getBoundingClientRect();
    // RTL: mirror the anchor edge
    const x = lang.isRtl ? left : right;
    setMenuAnchor({ x, y });
  });

  const handleCloseMenu = useLastCallback(() => {
    setMenuAnchor(undefined);
  });

  const handleExpand = useLastCallback((e: React.MouseEvent<HTMLAnchorElement>) => {
    stopEvent(e);

    setIsFolded(false);
  });

  const handleNftClick = useLastCallback(() => {
    // The viewer finds the NFT by address alone, which can be another chain's NFT
    if (!isNftHeld) return;

    openMediaViewer({
      mediaId: renderedNft!.address,
      mediaType: MediaType.Nft,
      fetchedNft: isNftFetched ? renderedNft : undefined,
    });
  });

  const handleCollectionClick = useLastCallback((e: React.MouseEvent<HTMLDivElement>) => {
    stopEvent(e);

    closeNftAttributesModal(undefined, { forceOnHeavyAnimation: true });
    openNftCollection({
      chain: renderedNft!.chain,
      address: renderedNft!.collectionAddress!,
    }, { forceOnHeavyAnimation: true });
  });

  const renderAttributeRow = (attribute: ApiNftAttribute, index: number) => {
    const isFirst = index === 0;
    const isLast = index === list.length - 1;

    return (
      <tr key={index}>
        <th className={buildClassName(styles.attributeName, isFirst && styles.first, isLast && styles.last)}>
          {attribute.trait_type}
        </th>
        <td className={buildClassName(styles.attributeValue, isFirst && styles.first, isLast && styles.last)}>
          {attribute.value}
        </td>
      </tr>
    );
  };

  if (!renderedNft) return undefined;

  return (
    <Modal
      isOpen={isOpen}
      noBackdrop
      className={styles.modal}
      dialogClassName={styles.dialog}
      contentClassName={styles.container}
      onClose={closeNftAttributesModal}
    >
      <button
        type="button"
        aria-label={lang('Close')}
        className={styles.closeButton}
        onClick={() => closeNftAttributesModal()}
      >
        <i
          className={buildClassName(
            styles.icon,
            styles.actionIcon,
            isPortrait && !(IS_ELECTRON && IS_MAC_OS) ? 'icon-chevron-left' : 'icon-close',
          )}
          aria-hidden
        />
      </button>
      <NftMenu
        nft={renderedNft}
        isNftFetched={isNftFetched}
        ref={menuButtonRef}
        dnsExpireInDays={dnsExpireInDays}
        menuAnchor={menuAnchor}
        className={styles.menuButton}
        onOpen={handleOpenMenu}
        onClose={handleCloseMenu}
      />
      <div
        className={buildClassName(styles.nftInfo, 'nft-container')}
        data-nft-address={renderedNft.address}
      >
        {!hasImage && !lottie ? (
          <div className={buildClassName(styles.noImageWrapper, 'rounded-font')}>
            <img src={appTheme === 'dark' ? noImageSrcDark : noImageSrcLight} alt="" className={styles.noImage} />
            <span className={styles.noImageText}>{lang('No Image')}</span>
          </div>
        ) : lottie ? (
          <AnimatedIconWithPreview
            // A remount per animation keeps the new preview up if TLottie rejects the animation
            key={lottie}
            size={ANIMATED_ICON_SIZE}
            shouldStretch
            play={isOpen}
            noLoop={false}
            tgsUrl={lottie}
            previewUrl={renderedNft.thumbnail}
            className={styles.thumbnail}
            noPreviewTransition
            onClick={handleNftClick}
          />
        ) : (
          <>
            <img
              src={renderedNft.thumbnail}
              alt={lang('Preview')}
              role="button"
              tabIndex={0}
              className={styles.thumbnail}
              onError={handleImageLoadError}
              onClick={handleNftClick}
            />
            {Boolean(renderedNft.image) && (
              <img
                src={renderedNft.image}
                alt=""
                role="button"
                tabIndex={0}
                className={styles.fullImage}
                onClick={handleNftClick}
              />
            )}
          </>
        )}
        <div className={styles.info}>
          <div className={styles.nftName}>{renderedNft.name}</div>
          {renderedNft.collectionName && (
            <div className={styles.collectionName} onClick={handleCollectionClick} tabIndex={0} role="button">
              {renderedNft.collectionName}
              <i className={buildClassName(styles.collectionNameIcon, 'icon-chevron-right')} aria-hidden />
            </div>
          )}
        </div>
      </div>

      <div className={buildClassName(styles.content, isNoData && styles.noData)}>
        {renderedOwnerAddress && (
          <>
            <h3 className={styles.label}>{lang('Owner')}</h3>
            <InteractiveTextField
              chain={chain}
              addressName={ownerAddressName}
              address={renderedOwnerAddress}
              copyNotification={lang('%chain% Address Copied', { chain: chain ? getChainTitle(chain) : '' }) as string}
              className={styles.copyButtonWrapper}
              textClassName={isScam ? styles.scamAddress : undefined}
            />
          </>
        )}

        {isNoData && lang('No additional data.')}

        {renderedNft.description && (
          <>
            <h3 className={styles.label}>{lang('Description')}</h3>
            <div className={styles.description}>
              {renderedNft.description}
            </div>
          </>
        )}

        {list.length > 0 && (
          <>
            <h3 className={styles.label}>{lang('Attributes')}</h3>
            <table className={styles.attributesList}>
              <tbody>
                {list.map(renderAttributeRow)}
              </tbody>
            </table>

            {isFolded && (
              <a href="#" className={styles.expandButton} onClick={handleExpand}>
                {lang('Show All')}
                <i className={buildClassName(styles.expandButtonIcon, 'icon-chevron-down')} aria-hidden />
              </a>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

export default memo(withGlobal((global): StateProps => {
  const currentAccountId = selectCurrentAccountId(global)!;
  const accountState = selectCurrentAccountState(global);
  const accounts = selectNetworkAccounts(global);

  const { currentNftForAttributes, shouldShowOwnerInNftAttributes, nfts, savedAddresses } = accountState || {};
  const { dnsExpiration } = nfts || {};
  const ownerAddress = currentNftForAttributes
    && selectOwnerAddress(global, currentNftForAttributes, shouldShowOwnerInNftAttributes);

  return {
    currentAccountId,
    nft: currentNftForAttributes,
    isNftFetched: shouldShowOwnerInNftAttributes,
    isNftHeld: Boolean(
      currentNftForAttributes
      && selectCurrentAccountNftOnChain(global, currentNftForAttributes.chain, currentNftForAttributes.address),
    ),
    ownerAddress,
    theme: global.settings.theme,
    dnsExpiration,
    accounts,
    savedAddresses,
  };
})(NftAttributesModal));

// An activity's NFT keeps the owner it had then, so the current owner comes from a fresh fetch or the account's list
function selectOwnerAddress(global: GlobalState, nft: ApiNft, isFetchedWithOwner?: true) {
  if (isFetchedWithOwner) return nft.ownerAddress;

  return IS_EXPLORER ? selectCurrentAccountNftOnChain(global, nft.chain, nft.address)?.ownerAddress : undefined;
}
