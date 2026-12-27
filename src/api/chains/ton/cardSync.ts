import { Address } from '@ton/core';

import type {
  ApiAccountAny, ApiNft, ApiNftAttribute, ApiUpdateWalletCard, ApiWalletCardChange, OnApiUpdate,
} from '../../types';

import { IS_GRAMWALLET, MYWALLET_CARDS_COLLECTION } from '../../../config';
import { parseAccountId } from '../../../util/account';
import Deferred from '../../../util/Deferred';
import { onAppResume } from '../../../util/focusAwareDelay';
import { createTaskQueue, pause, throttle } from '../../../util/schedulers';
import { buildMyWalletCardsNftMetadata } from './util/metadata';
import { fetchMaybeStoredAccount } from '../../common/accounts';
import { callBackendGet, callBackendPost } from '../../common/backend';
import { formatBackendAuthToken } from '../../common/backendAuth';
import { getBackendSocket } from '../../common/backendSocket';
import { getPendingCardEditCount, onCardEditsChange, startCardEdit } from '../../common/cardEdits';
import { readCardEffects } from '../../common/cardEffects';
import { createCardVisitRecorder } from '../../common/cardVisits';
import { getAccountConfigPreferences } from '../../common/other';
import { pollingLoop } from '../../common/polling/utils';
import { MINUTE, SEC } from '../../constants';
import { ApiServerError } from '../../errors';
import { isBackendTransportEnabled } from '../../transport/config';
import { fetchNftByAddress } from './toncenter/nfts';

import { getBackendTransportSdk } from '../../transport/BackendTransportSdk';

// The wallet can receive a minted card before the issuer lists it. The server rejects the card until then.
const REJECTED_INSTALL_RETRY_DELAYS = [2 * SEC, 5 * SEC, 10 * SEC, 20 * SEC];

// Every deadline is minutes ahead. One further ahead than this means a wrong device clock, and a timer that long could
// overflow and fire at once.
const MAX_EFFECTS_TIMER = 24 * 60 * MINUTE;

type Selection = {
  ownerAddress: string;
  revision: number;
  watchKey?: unknown;
  isPublic?: boolean;
} & (
  | { status: 'none'; nftAddress: null }
  | {
    status: 'active' | 'unverified';
    nftAddress: string;
    cardId: number;
    evidenceVersion: string;
    validUntil?: unknown;
    effects?: unknown;
  }
);

function isAddress(value: unknown, bounceable: boolean): value is string {
  if (typeof value !== 'string') return false;
  try {
    const { address, isTestOnly } = Address.parseFriendly(value);
    return !isTestOnly && address.workChain === 0 && address.toString({ bounceable }) === value;
  } catch {
    return false;
  }
}

function isSelection(value: unknown, owner: string): value is Selection {
  const card = value as Selection;
  if (card?.ownerAddress !== owner || !Number.isSafeInteger(card.revision) || card.revision < 0) return false;
  if (card.isPublic !== undefined && typeof card.isPublic !== 'boolean') return false;
  // eslint-disable-next-line no-null/no-null
  if (card.status === 'none') return card.nftAddress === null;

  return (card.status === 'active' || card.status === 'unverified') && card.revision > 0
    && isAddress(card.nftAddress, true) && Number.isSafeInteger(card.cardId) && card.cardId > 0
    && typeof card.evidenceVersion === 'string' && /^\d{1,20}$/.test(card.evidenceVersion);
}

// Ownership refreshes advance evidence within a selection. Every edit advances the revision.
function canApply(card: Selection, previous: Selection) {
  if (card.revision !== previous.revision) return card.revision > previous.revision;
  if (card.status === 'none' || previous.status === 'none') return card.status === previous.status;
  return card.nftAddress === previous.nftAddress && card.cardId === previous.cardId
    && BigInt(card.evidenceVersion) >= BigInt(previous.evidenceVersion);
}

type Refresh = () => Promise<unknown>;

function watchCard(owner: string, key: string, onChange: NoneToVoidFunction) {
  if (isBackendTransportEnabled()) return getBackendTransportSdk('mainnet').watchCard(key, onChange);

  // Share the activity connection without requesting activity for the card or sending the owner as a watch key.
  const watcher = getBackendSocket('mainnet').watchWallets([{
    chain: 'ton', address: owner, events: [], cardWatch: { key, onChange },
  }]);
  return watcher.destroy;
}

function createCardWatch(owner: string, onChange: NoneToVoidFunction) {
  let watchKey: string | undefined;
  let stopWatch: NoneToVoidFunction | undefined;
  return {
    update(key: unknown) {
      if (typeof key !== 'string' || !/^[\w-]{43}$/.test(key) || key === watchKey) return;
      stopWatch?.();
      watchKey = key;
      stopWatch = watchCard(owner, key, onChange);
    },
    stop() {
      stopWatch?.();
      stopWatch = undefined;
    },
  };
}

const sessions = new Map<string, ReturnType<typeof createSession>>();

/**
 * The active account poller and every edit of an account share one session, so the edits keep their order when the
 * account becomes active or inactive. The caller stops its handle. An edit in progress keeps the session alive.
 */
export function createCardSync(
  accountId: string,
  account: ApiAccountAny,
  onUpdate: OnApiUpdate,
  refresh?: Refresh,
) {
  const wallet = account.byChain.ton;
  if (IS_GRAMWALLET || parseAccountId(accountId).network !== 'mainnet' || !wallet) return undefined;
  if (account.type === 'view') {
    // Includes temporary my.tt accounts. Only the active account watches the public TON profile.
    return refresh && (isAddress(wallet.address, false) || isAddress(wallet.address, true))
      ? watchPublicCard(accountId, wallet.address, onUpdate)
      : undefined;
  }
  const authToken = formatBackendAuthToken(wallet);
  if (!authToken || !isAddress(wallet.address, false)) return undefined;

  let session = sessions.get(accountId);
  if (session?.ownerAddress !== wallet.address || session.authToken !== authToken) {
    session = createSession(accountId, account.type, wallet.address, authToken, onUpdate);
    sessions.set(accountId, session);
  }
  return session.open(refresh);
}

function watchPublicCard(accountId: string, ownerAddress: string, onUpdate: OnApiUpdate) {
  const owner = Address.parseFriendly(ownerAddress).address.toString({ bounceable: false });
  let isStopped = false;
  let shown: ApiNft | undefined;
  const watch = createCardWatch(owner, () => polling.poll());

  function show(nft?: ApiNft) {
    if (isStopped) return;
    shown = nft && nft.ownerAddress !== ownerAddress ? { ...nft, ownerAddress } : nft;
    onUpdate({
      type: 'updateWalletCard', accountId, ownerAddress, revision: 0,
      status: shown ? 'active' : 'none', nft: shown, effects: [],
    });
  }

  async function read() {
    const { card, watchKey } = await callBackendGet<{
      card: { nftAddress: string; cardId: number; attributes?: ApiNftAttribute[] } | null;
      watchKey?: unknown;
    }>(`/profiles/ton/${owner}`);
    if (isStopped) return;
    watch.update(watchKey);
    // Only an explicit empty profile revokes a publication. Keep the last snapshot on a failed read.
    // eslint-disable-next-line no-null/no-null
    if (card === null) return show();
    if (!card || !isAddress(card.nftAddress, true) || !Number.isSafeInteger(card.cardId) || card.cardId < 1) return;
    const { nftAddress, cardId, attributes } = card;
    // The profile already verifies the issuer, item and current owner. Only take traits for our own artwork.
    if (Array.isArray(attributes) && attributes.length && attributes.every((trait) => (
      typeof trait?.trait_type === 'string' && typeof trait.value === 'string'
    ))) {
      return show({
        chain: 'ton', interface: 'default', address: nftAddress, index: cardId - 1, ownerAddress,
        collectionAddress: MYWALLET_CARDS_COLLECTION, isOnSale: false,
        metadata: { attributes, ...buildMyWalletCardsNftMetadata({ id: cardId, attributes }) },
      });
    }
    // Repeat a known card when a legacy profile lacks traits. The first update can precede view registration.
    if (shown?.address === nftAddress && shown.index + 1 === cardId) return show(shown);
    const nft = await fetchNftByAddress('mainnet', nftAddress);
    if (!nft?.ownerAddress || !nft.collectionAddress) return;
    show(isOwnedCard(nft, card, owner) ? nft : undefined);
  }

  const polling = pollingLoop({
    period: { focused: 30 * SEC, notFocused: 5 * MINUTE },
    async poll() {
      await read().catch(() => undefined);
    },
  });
  const unsubscribe = onAppResume(polling.poll);
  return {
    authToken: undefined,
    stop() {
      isStopped = true;
      polling.stop();
      unsubscribe();
      watch.stop();
    },
  };
}

function isOwnedCard(nft: ApiNft | undefined, card: { nftAddress: string; cardId: number }, owner: string) {
  return nft?.address === card.nftAddress && nft.ownerAddress === owner && !nft.isOnSale
    && nft.collectionAddress === MYWALLET_CARDS_COLLECTION && nft.index + 1 === card.cardId;
}

function createSession(
  accountId: string,
  accountType: ApiAccountAny['type'],
  ownerAddress: string,
  authToken: string,
  onUpdate: OnApiUpdate,
) {
  const edits = createTaskQueue();
  let userCount = 0;
  let refresh: Refresh | undefined;
  let current: Selection | undefined;
  // Whether the last finished NFT lookup of the current choice found the card in the wallet
  let isOwnershipConfirmed = false;
  let recordVisit: ReturnType<typeof createCardVisitRecorder> | undefined;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let isStopped = false;
  let hasTriedAdoption = false;
  let pendingUpdate: Omit<ApiUpdateWalletCard, 'effects'> | undefined;
  let endRetryPause: NoneToVoidFunction | undefined;
  let pendingRefresh = false;

  const refreshAfterChange = throttle(() => {
    if (!pendingRefresh || getPendingCardEditCount(accountId)) return undefined;
    pendingRefresh = false;
    return refresh?.();
  }, SEC);

  function onChange() {
    // The writer sees its own hint too. Coalesce these reads until the local edits finish.
    pendingRefresh = true;
    if (!getPendingCardEditCount(accountId)) refreshAfterChange();
  }

  const unsubscribeFromEdits = onCardEditsChange((editedAccountId) => {
    if (editedAccountId !== accountId) return;
    endRetryPause?.();
    flushUpdate();
    if (pendingRefresh && !getPendingCardEditCount(accountId)) refreshAfterChange();
  });

  function getEffects() {
    if (isStopped || getPendingCardEditCount(accountId) || current?.status !== 'active' || !isOwnershipConfirmed
      || !(Date.parse(String(current.validUntil)) > Date.now())) return [];
    return readCardEffects(current.effects) ?? [];
  }

  // Effects end at the deadline of the server's ownership check. The displayed card does not, so it survives an outage.
  function scheduleEffectsEnd(card: Selection) {
    if (card.status !== 'active' || !readCardEffects(card.effects)?.length) return;
    const remaining = Date.parse(String(card.validUntil)) - Date.now();
    if (!(remaining > 0 && remaining < MAX_EFFECTS_TIMER)) return;

    expiryTimer = setTimeout(() => {
      isOwnershipConfirmed = false;
      emit(card);
    }, remaining);
    if (refresh && remaining > 30 * SEC) refreshTimer = setTimeout(() => void refresh?.(), remaining - 30 * SEC);
  }

  // The app shows a choice before the server confirms it. An update sent before the last edit ends would bring back
  // an earlier card for a moment.
  function flushUpdate() {
    if (isStopped || getPendingCardEditCount(accountId) || !pendingUpdate) return;
    const update = pendingUpdate;
    pendingUpdate = undefined;
    const effects = getEffects();
    if (!effects.length) recordVisit = undefined;
    onUpdate({ ...update, effects });
  }

  function emit(card: Selection, nft?: ApiNft) {
    const activeStatus = nft ? 'active' : 'unverified';
    pendingUpdate = {
      type: 'updateWalletCard',
      accountId,
      ownerAddress,
      revision: card.revision,
      isPublic: card.isPublic ?? true,
      status: card.status === 'none' ? 'none' : activeStatus,
      nft,
    };
    flushUpdate();
  }

  async function receive(card: unknown) {
    if (isStopped || !isSelection(card, ownerAddress)) return false;
    if (current && !canApply(card, current)) return false;

    if (card.revision !== current?.revision) {
      // An update held back for an earlier choice must not come out while the NFT of this one loads
      pendingUpdate = undefined;
      isOwnershipConfirmed = false;
    }
    // Check the previous deadline before a refresh replaces it, even if background timers were suspended.
    if (recordVisit && !getEffects().length) recordVisit = undefined;
    current = card;
    clearTimeout(expiryTimer);
    clearTimeout(refreshTimer);
    if (card.status !== 'active') {
      isOwnershipConfirmed = false;
      emit(card);
      return true;
    }
    scheduleEffectsEnd(card);

    // Read the NFT every time: it can leave the wallet before the server notices, and an earlier answer would then
    // bring back a card that the app has already removed.
    let nft: ApiNft | undefined;
    let hasLookupFailed = false;
    try {
      nft = await fetchNftByAddress('mainnet', card.nftAddress);
    } catch {
      hasLookupFailed = true;
    }
    if (current !== card || isStopped) return false;
    const isOwned = isOwnedCard(nft, card, ownerAddress);
    // The server has just confirmed the owner, so a failed lookup alone does not turn the effects off
    if (!hasLookupFailed) isOwnershipConfirmed = isOwned;
    emit(card, isOwned ? nft : undefined);
    return true;
  }

  async function readForEdit() {
    if (refresh) {
      // A stopped poller can finish without a result while the account changes.
      const result = await refresh();
      if (result && current) return true;
    }
    const result = await callBackendPost<{ equippedCard?: unknown }>('/account-config', {
      type: accountType, byChain: { ton: { address: ownerAddress } }, supportsCardSync: true,
      ...getAccountConfigPreferences(),
    }, { authToken }).catch(() => undefined);
    return receive(result?.equippedCard);
  }

  async function write(
    body: { expectedRevision: number; nftAddress: string | null } | { expectedRevision: number; isPublic: boolean },
    expectedAddress: string | null,
  ) {
    try {
      const stored = await fetchMaybeStoredAccount(accountId);
      const activeWallet = stored?.byChain.ton;
      if (stored?.type === 'view' || activeWallet?.address !== ownerAddress
        || formatBackendAuthToken(activeWallet) !== authToken) return 'failed';
      const response = await callBackendPost<{ equippedCard: unknown }>(`/wallets/ton/${ownerAddress}/card`, body, {
        method: 'PUT', authToken,
      });
      const saved = response.equippedCard;
      if (!isSelection(saved, ownerAddress) || saved.nftAddress !== expectedAddress
        || ('isPublic' in body && saved.isPublic !== body.isPublic)) return 'failed';
      await receive(saved);
      // A refresh already in flight may confirm the same edit with newer ownership evidence during the NFT lookup.
      // Keep that evidence and report the save against the selection revision.
      return current?.revision === saved.revision && canApply(current, saved) ? 'saved' : 'failed';
    } catch (err) {
      return err instanceof ApiServerError && err.statusCode === 403 ? 'rejected' : 'failed';
    }
  }

  /** Resolves with `false` as soon as a newer edit replaces this one */
  async function waitForRetry(delay: number) {
    if (getPendingCardEditCount(accountId) === 1) {
      const newerEdit = new Deferred();
      endRetryPause = newerEdit.resolve;
      await Promise.race([pause(delay), newerEdit.promise]);
    }
    return getPendingCardEditCount(accountId) === 1;
  }

  async function change(edit: ApiWalletCardChange) {
    if (edit.ownerAddress !== ownerAddress) return false;
    if (edit.action === 'refresh') {
      await readForEdit();
      return Boolean(current);
    }
    if (edit.action === 'receive') {
      // The inventory may have overtaken the latest selection on the owner's WebSocket.
      if (!await readForEdit() || getPendingCardEditCount(accountId) > 1) return false;
    } else if (!current && edit.action !== 'adopt') {
      await readForEdit();
    }
    const card = current;
    if (!card) return false;

    const expectedRevision = card.revision;
    if (edit.action === 'adopt') {
      if (expectedRevision || hasTriedAdoption) return false;
      hasTriedAdoption = true;
    }
    // A genuine receipt may fill an empty slot after a reset. A first inventory scan may only adopt at revision zero.
    if (edit.action === 'receive' && card.status !== 'none') return false;
    // eslint-disable-next-line no-null/no-null
    const nftAddress = edit.action === 'clear' ? null : edit.nftAddress ?? null;
    if (edit.action === 'visibility') {
      if (typeof edit.isPublic !== 'boolean' || card.nftAddress !== nftAddress) return false;
      if (edit.isPublic === card.isPublic) return true;
    } else if (edit.action !== 'clear') {
      if (!isAddress(nftAddress, true)) return false;
      if (card.nftAddress === nftAddress) return true;
    }
    const body = edit.action === 'visibility' ? { expectedRevision, isPublic: edit.isPublic } : {
      expectedRevision, nftAddress,
    };
    let result = await write(body, nftAddress);
    for (const delay of [0, ...REJECTED_INSTALL_RETRY_DELAYS]) {
      if (result === 'saved') return true;
      if (delay && (result !== 'rejected' || edit.action !== 'install' || !await waitForRetry(delay))) return false;

      // The response may be lost, or another device may have changed the card. Write again only when the server still
      // has the revision the user edited, so a later attempt never replaces another choice. A newer edit takes over
      // from the revision read here.
      await readForEdit();
      if (getPendingCardEditCount(accountId) > 1 || current?.revision !== expectedRevision) return false;
      result = await write(body, nftAddress);
    }
    return result === 'saved';
  }

  function release() {
    userCount--;
    if (userCount) return;
    isStopped = true;
    clearTimeout(expiryTimer);
    clearTimeout(refreshTimer);
    unsubscribeFromEdits();
    if (sessions.get(accountId) === session) sessions.delete(accountId);
  }

  const session = {
    ownerAddress,
    authToken,
    open(ownRefresh?: Refresh) {
      userCount++;
      refresh = ownRefresh ?? refresh;
      const watch = createCardWatch(ownerAddress, onChange);
      return {
        authToken,
        receive(card: unknown) {
          if (ownRefresh && refresh === ownRefresh && isSelection(card, ownerAddress)) {
            watch.update(card.watchKey);
          }
          return receive(card);
        },
        getEffects,
        recordHomeVisit() {
          const effects = getEffects();
          if (!effects.some(({ type }) => type === 'anxietyIndex' || type === 'nightShift')) return {};
          recordVisit ??= createCardVisitRecorder();
          return recordVisit(effects, Date.now());
        },
        change(edit: ApiWalletCardChange) {
          return edits.run(async () => {
            // Hold the refreshed selection until the receipt finishes, but only once earlier edits have run.
            const endReceipt = edit.action === 'receive' ? startCardEdit(accountId) : undefined;
            try {
              return await change(edit);
            } finally {
              endReceipt?.();
            }
          });
        },
        stop() {
          watch.stop();
          if (refresh === ownRefresh) {
            refresh = undefined;
            pendingRefresh = false;
            recordVisit = undefined;
          }
          release();
        },
      };
    },
  };
  return session;
}
