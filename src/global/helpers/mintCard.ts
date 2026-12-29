import type {
  ApiActivity,
  ApiNft,
  ApiTransactionActivity,
} from '../../api/types';
import type { GlobalState } from '../types';

import {
  MINT_CARD_ADDRESS,
  MINT_CARD_CLOCK_TOLERANCE_MS,
  MINT_CARD_PENDING_TIMEOUT_MS,
  MINT_CARD_REFUND_COMMENT,
  MYWALLET_CARDS_COLLECTION,
} from '../../config';
import { getIsActivityPending, getIsTxIdLocal } from '../../util/activities';
import { callApi } from '../../api';
import { getActions, getGlobal } from '../index';
import { updateAccountState } from '../reducers';
import { selectAccountOrAuthAccount, selectAccountSettings, selectAccountState } from '../selectors';

/** A card paid for at `submittedAt` may still be minted: past the timeout its card or refund is taken as lost */
export function getIsCardMintPending(submittedAt: number) {
  return Date.now() - submittedAt < MINT_CARD_PENDING_TIMEOUT_MS;
}

/**
 * The cards and refunds that the history holds before a payment is sent. They belong to earlier payments, whatever
 * their timestamps: a pending one may be confirmed with another.
 */
export function getCardMintPriorResultIds(global: GlobalState, accountId: string) {
  const activities = Object.values(selectAccountState(global, accountId)?.activities?.byId ?? {});

  // A pending one as well, which may be confirmed only after the payment and under another id, though in the same trace
  return activities
    .filter(getIsCardMintOutcome)
    .flatMap(({ id, externalMsgHashNorm }) => (externalMsgHashNorm ? [id, externalMsgHashNorm] : [id]));
}

/**
 * A confirmed mint replaces the selection. Only a genuinely new receipt may fill a previously cleared slot.
 * The initial inventory seeds a new profile, including when account config arrived before the NFT stream.
 *
 * Runs once the caller has set its global. After `await callApi(...)` the TeactN action queue is empty, so each action
 * runs immediately and writes its own global (see `handleAction` in `teactn.tsx`), which a later `setGlobal` of the
 * caller's older copy would overwrite.
 */
export function installCard(accountId: string, card: ApiNft, isMinted = false, isInitialScan = false) {
  const global = getGlobal();
  const account = selectAccountOrAuthAccount(global, accountId);
  if (!account || card.isOnSale) return;
  const ownerAddress = account.byChain[card.chain]?.address;
  const type = 'type' in account ? account.type : account.partial?.type;
  if (!ownerAddress || type === 'view') return;
  const settings = selectAccountSettings(global, accountId);
  const isSynced = settings?.syncedCardOwner === ownerAddress;
  const state = selectAccountState(global, accountId);
  // Preserve a local choice before its first adoption. A synced choice could have changed on another device.
  if (!isMinted && settings?.cardBackgroundNft && !isSynced) return;

  if (!isMinted && !isInitialScan) {
    // During import both activity and socket events can precede the inventory that ranks all eligible cards.
    if (!state?.nfts?.ownedMwCardAddresses) return;

    // A receipt can arrive before account config. The SDK reads the owner selection before filling an empty slot.
    void callApi('changeWalletCard', accountId, { action: 'receive', ownerAddress, nftAddress: card.address });
  }
  if (!isMinted && isSynced) return;

  getActions().setCardBackgroundNft({ nft: card, accountId, shouldSync: isMinted });
  if (isInitialScan && state?.walletCard?.revision === 0) {
    void callApi('changeWalletCard', accountId, { action: 'adopt', ownerAddress, nftAddress: card.address });
  }
  getActions().installAccentColorFromNft({ nft: card, accountId });
}

/**
 * A mint restored after a restart may have ended while the app was closed, or one may have ended while its payment was
 * sent. Its card or refund is then already in the stored history, and no update brings it as new.
 */
export function resolveCardMintFromHistory(global: GlobalState, accountId: string) {
  const accountState = selectAccountState(global, accountId);
  if (accountState?.cardMintSubmittedAt === undefined) {
    return { global };
  }

  const activities = Object.values(accountState.activities?.byId ?? {})
    .filter((activity) => !getIsActivityPending(activity));
  const { global: newGlobal, delivery } = processCardMintingActivity(global, accountId, activities);

  return { global: newGlobal, cardToInstall: delivery && getDeliveredCard(global, accountId, delivery) };
}

/** The minted card, unless the history shows it sent away since. NFT polling may bring the card later than that */
export function getDeliveredCard(global: GlobalState, accountId: string, delivery: ApiTransactionActivity) {
  const mintedCard = delivery.nft;
  if (!mintedCard) return undefined;

  const activities = Object.values(selectAccountState(global, accountId)?.activities?.byId ?? {});
  // A send older than the delivery took away an earlier copy of the card, not the minted one.
  // For `nftTrade` `isIncoming` is the direction of the payment, not of the NFT.
  const isSentLater = activities.some((activity) => activity.kind === 'transaction'
    && activity.id !== delivery.id
    && (activity.status === 'confirmed' || activity.status === 'completed')
    && !getIsTxIdLocal(activity.id)
    // A listing adds a hidden copy of the transfer between two other addresses
    && !activity.shouldHide
    && activity.timestamp >= delivery.timestamp
    // An auction start or cancel only lists the card or takes it off sale
    && activity.type !== 'nftAuctionStart'
    && activity.type !== 'nftAuctionCancel'
    && activity.nft?.address === mintedCard.address
    && (activity.type === 'nftTrade' ? activity.isIncoming : !activity.isIncoming));

  return isSentLater ? undefined : mintedCard;
}

export function processCardMintingActivity(global: GlobalState, accountId: string, activities: ApiActivity[]) {
  const { cardMintSubmittedAt, cardMintPriorResultIds } = selectAccountState(global, accountId) || {};

  if (cardMintSubmittedAt === undefined) {
    return { global };
  }

  if (!getIsCardMintPending(cardMintSubmittedAt)) {
    return { global: endCardMint(global, accountId) };
  }

  const results = activities.filter((activity): activity is ApiTransactionActivity => {
    return getIsCardMintResult(activity, cardMintSubmittedAt)
      && (activity.status === 'confirmed' || activity.status === 'completed')
      && !cardMintPriorResultIds?.includes(activity.id)
      && !(activity.externalMsgHashNorm && cardMintPriorResultIds?.includes(activity.externalMsgHashNorm));
  });

  const mintCardActivity = results.find(({ nft }) => nft?.collectionAddress === MYWALLET_CARDS_COLLECTION);

  if (mintCardActivity) {
    return { global: endCardMint(global, accountId), delivery: mintCardActivity };
  }

  if (results.length) {
    global = endCardMint(global, accountId);
  }

  return { global };
}

function endCardMint(global: GlobalState, accountId: string) {
  return updateAccountState(global, accountId, { cardMintSubmittedAt: undefined, cardMintPriorResultIds: undefined });
}

/** An incoming card or refund that may end a mint paid at `submittedAt`, whatever its status */
function getIsCardMintResult(activity: ApiActivity, submittedAt: number): activity is ApiTransactionActivity {
  // An earlier activity, such as a card received before the payment or one repeated after a restart, ends nothing.
  // The submission time comes from the device clock, which may run ahead of the chain's.
  return getIsCardMintOutcome(activity)
    && !activity.shouldHide
    && activity.timestamp >= submittedAt - MINT_CARD_CLOCK_TOLERANCE_MS;
}

/** An incoming card or refund of any mint */
function getIsCardMintOutcome(activity: ApiActivity): activity is ApiTransactionActivity {
  return activity.kind === 'transaction'
    && activity.isIncoming
    && activity.type !== 'nftTrade'
    && (
      activity.nft?.collectionAddress === MYWALLET_CARDS_COLLECTION
      || (activity.fromAddress === MINT_CARD_ADDRESS && activity.comment === MINT_CARD_REFUND_COMMENT)
    );
}
