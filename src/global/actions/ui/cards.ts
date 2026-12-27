import type { GlobalState } from '../../types';
import { MintCardState } from '../../types';

import { TEST_CARD_RESERVE_ADDRESS, TONCOIN } from '../../../config';
import { getAccentColorIndexFromNft } from '../../../util/accentColor';
import { buildMintCardPayment } from '../../../util/mintCardPayment';
import { callApi } from '../../../api';
import { addActionHandler, getGlobal, setGlobal } from '../../index';
import {
  startMintCardConfirmation,
  updateAccountSettings,
  updateAccountState,
  updateCurrentAccountSettings,
  updateMintCards,
} from '../../reducers';
import {
  selectAccount,
  selectAccountOrAuthAccount,
  selectAccountSettings,
  selectAccountState,
  selectCurrentAccountId,
  selectCurrentAccountNftByAddress,
  selectCurrentAccountState,
  selectCurrentNetwork,
  selectTestCardReturnExpiry,
} from '../../selectors';

// The picture of a card can take seconds to load, and by then another palette may be chosen for the account
const pendingPalettes = new Map<string, symbol>();

addActionHandler('returnTestCard', (global, actions, { nft }) => {
  const card = selectCurrentAccountNftByAddress(global, nft.address);
  if (!card || !selectTestCardReturnExpiry(global, nft)) return;

  actions.startTransfer({
    tokenId: TONCOIN.tokenId,
    nfts: [card],
    testCardReturnAddress: card.address,
    toAddress: TEST_CARD_RESERVE_ADDRESS,
    isTransferReadonly: true,
    shouldRequireFreshAuth: true,
  });
});

addActionHandler('openMintCardModal', (global): GlobalState => {
  void callApi('pollAccountConfig');
  return updateMintCards(global, { state: MintCardState.Initial });
});

addActionHandler('closeMintCardModal', (global): GlobalState => {
  return { ...global, currentMintCard: undefined };
});

addActionHandler('startCardMinting', (global, action, { type, tokenId, amount }): GlobalState | undefined => {
  const cardInfo = selectCurrentAccountState(global)?.config?.cardsInfo?.[type];
  const payment = cardInfo && buildMintCardPayment(cardInfo, selectCurrentNetwork(global), global.tokenInfo.byTokenId);
  if (!payment || payment.tokenId !== tokenId || payment.amount !== amount || !cardInfo?.notMinted) return undefined;

  return startMintCardConfirmation(global, type, payment);
});

addActionHandler('cancelMintCardConfirmation', (global): GlobalState => {
  return updateMintCards(global, {
    state: MintCardState.Initial,
    initialType: global.currentMintCard?.type,
    error: undefined,
  });
});

addActionHandler('clearMintCardError', (global): GlobalState => {
  return updateMintCards(global, { error: undefined });
});

addActionHandler('setCardBackgroundNft', (global, actions, { nft, accountId, shouldSync }) => {
  const id = accountId ?? selectCurrentAccountId(global);
  if (!id || selectAccount(global, id)?.type === 'view') return;
  setGlobal(updateAccountSettings(global, id, { cardBackgroundNft: nft }));
  const ownerAddress = selectAccount(global, id)?.byChain[nft.chain]?.address;
  if (shouldSync && ownerAddress) {
    void callApi('changeWalletCard', id, { action: 'install', ownerAddress, nftAddress: nft.address });
  }
});

addActionHandler('clearCardBackgroundNft', (global) => {
  const id = selectCurrentAccountId(global);
  if (!id || selectAccount(global, id)?.type === 'view') return;
  setGlobal(updateCurrentAccountSettings(global, { cardBackgroundNft: undefined }));
  const ownerAddress = selectAccount(global, id)?.byChain.ton?.address;
  if (ownerAddress) void callApi('changeWalletCard', id, { action: 'clear', ownerAddress });
});

addActionHandler('setCardVisibility', async (global, actions, { isPublic }) => {
  const id = selectCurrentAccountId(global);
  if (!id) return;
  const state = selectAccountState(global, id);
  const card = state?.walletCard;
  const nft = selectAccountSettings(global, id)?.cardBackgroundNft;
  if (!card || state?.isSavingCardVisibility || selectAccount(global, id)?.type === 'view') return;
  if (card.status === 'unverified' ? (isPublic || !nft) : card.nft?.address !== nft?.address) return;
  setGlobal(updateAccountState(global, id, { isSavingCardVisibility: true }));
  const saved = await callApi('changeWalletCard', id, {
    action: 'visibility', ownerAddress: card.ownerAddress, nftAddress: nft?.address, isPublic,
  });
  global = getGlobal();
  if (selectAccountState(global, id)?.walletCard?.ownerAddress !== card.ownerAddress) return;
  setGlobal(updateAccountState(global, id, { isSavingCardVisibility: undefined }));
  if (!saved && id === selectCurrentAccountId(global)) actions.showError({ error: 'Unexpected error' });
});

addActionHandler('installAccentColorFromNft', async (global, actions, payload) => {
  const { nft, accountId } = payload;
  const id = accountId ?? selectCurrentAccountId(global)!;
  // A removed account leaves its ID to the next one
  const ownerAddress = selectAccountOrAuthAccount(global, id)?.byChain[nft.chain]?.address;
  const request = Symbol('palette');
  pendingPalettes.set(id, request);

  // The picture can be replaced after the user has picked a color of the earlier one
  const accentColorIndex = payload.accentColorIndex ?? await getAccentColorIndexFromNft(nft);

  if (pendingPalettes.get(id) !== request) return;
  pendingPalettes.delete(id);

  global = getGlobal();
  const account = selectAccountOrAuthAccount(global, id);
  if (!account || account.byChain[nft.chain]?.address !== ownerAddress) return;

  setGlobal(updateAccountSettings(global, id, { accentColorNft: nft, accentColorIndex }));
});

addActionHandler('clearAccentColorFromNft', (global) => {
  pendingPalettes.delete(selectCurrentAccountId(global)!);

  return updateCurrentAccountSettings(global, {
    accentColorNft: undefined,
    accentColorIndex: undefined,
  });
});
