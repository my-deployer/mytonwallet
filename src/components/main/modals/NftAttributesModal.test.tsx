// Register the action handlers the tests dispatch
import '../../../global/actions/api/nfts';
import '../../../global/actions/ui/misc';

import React from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';
import { addActionHandler, getActions, getGlobal, setGlobal } from '../../../global';

import type { ApiNft } from '../../../api/types';
import type { AccountType } from '../../../global/types';
import { MediaType } from '../../../global/types';

import { MAIN_ACCOUNT_ID, MYWALLET_CARDS_COLLECTION } from '../../../config';
import { INITIAL_STATE } from '../../../global/initialState';
import { cloneDeep } from '../../../util/iteratees';
import { pause } from '../../../util/schedulers';

import Actions from '../../mediaViewer/Actions';
import { ANIMATION_DURATION as MENU_ANIMATION_DURATION } from '../../ui/Menu';
import NftAttributesModal from './NftAttributesModal';

jest.mock('../../../config', () => ({
  ...jest.requireActual('../../../config'),
  IS_EXPLORER: false,
}));
jest.mock('../../../api', () => ({ callApi: jest.fn() }));
// The modal's show transition never finishes without layout, so the tests render its content directly,
// and the content stays as it is while the modal closes
jest.mock('../../ui/Modal', () => ({ __esModule: true, default: ({ children }: { children: unknown }) => children }));

const ACCOUNT_ADDRESS = 'UQAccountAddress';
const BUYER_ADDRESS = 'UQBuyerAddress';

const GIFT: ApiNft = {
  chain: 'ton',
  interface: 'default',
  index: 0,
  name: 'Plush Pepe',
  address: 'EQGiftAddress',
  ownerAddress: ACCOUNT_ADDRESS,
  isOnSale: false,
  thumbnail: 'https://example.com/gift.png',
  metadata: {},
};
const GIFT_ON_SALE: ApiNft = { ...GIFT, isOnSale: true };
// What an activity row knows of an NFT: no sale state and no current owner
const GIFT_FROM_ACTIVITY: ApiNft = { ...GIFT, ownerAddress: undefined };
const GIFT_RECEIVED_FROM_ACTIVITY: ApiNft = { ...GIFT, ownerAddress: ACCOUNT_ADDRESS };
const EVM_NFT_WITHOUT_OWNER: ApiNft = {
  ...GIFT,
  chain: 'ethereum',
  address: '0xcontract/1',
  ownerAddress: undefined,
};
const BASE_NFT_WITH_SAME_ADDRESS: ApiNft = { ...EVM_NFT_WITHOUT_OWNER, chain: 'base', name: 'Base NFT' };
const OTHER_NFT: ApiNft = { ...GIFT, name: 'Other NFT', address: 'EQOtherAddress' };
// What a link fetch finds after the gift was sold, while the seller's list still has it
const GIFT_SOLD_BY_LINK: ApiNft = { ...GIFT, ownerAddress: BUYER_ADDRESS };
const TEST_CARD: ApiNft = { ...GIFT, name: 'Test Card', collectionAddress: MYWALLET_CARDS_COLLECTION };

const startTransfer = jest.fn();

addActionHandler('startTransfer', (global, actions, payload) => {
  startTransfer(payload);
});
addActionHandler('closeMediaViewer', () => {});

// TeactN flushes container updates on a microtask, Teact re-renders on rAF;
// a generous macrotask pause covers both
const flushUpdates = () => pause(50);
// Containers hold their updates while the menu animation runs
const waitForMenuAnimation = () => pause(MENU_ANIMATION_DURATION + 100);

let root: HTMLDivElement;
let portals: HTMLDivElement;

beforeEach(() => {
  setIsExplorer(false);
  startTransfer.mockClear();
  root = document.createElement('div');
  // The menu renders into the app's portal container
  portals = document.createElement('div');
  portals.id = 'portals';
  document.body.append(root, portals);
});

afterEach(async () => {
  TeactDOM.render(undefined, root);
  await waitForMenuAnimation();
  root.remove();
  portals.remove();
});

describe('NftAttributesModal menu', () => {
  it('offers no Send for a gift that has left the account', async () => {
    setAccount({ nfts: [] });

    await openModal(GIFT_RECEIVED_FROM_ACTIVITY);
    const items = await openMenu();

    expect(items).not.toContain('Send');
    expect(items).not.toContain('Burn');
    expect(items).not.toContain('Select');
    expect(items).toContain('Tonscan');
  });

  it('offers Send for a held NFT opened from its activity, and sends the stored NFT', async () => {
    setAccount({ nfts: [GIFT] });

    await openModal(GIFT_FROM_ACTIVITY);
    await openMenu();
    clickMenuItem('Send');
    await flushUpdates();

    expect(startTransfer).toHaveBeenCalledWith({ nfts: [GIFT] });
  });

  it('marks a held NFT on sale as one that cannot be sent, whatever its activity says', async () => {
    setAccount({ nfts: [GIFT_ON_SALE] });

    await openModal(GIFT_FROM_ACTIVITY);
    const items = await openMenu();

    expect(items).toContain('Cannot be sentNFT is for sale');
    expect(items).not.toContain('Send');
  });

  it('marks a gift opened by its link as unsendable when it was listed after the last list update', async () => {
    setAccount({ nfts: [GIFT] });

    await openModal(GIFT_ON_SALE, true);
    const items = await openMenu();

    expect(items).toContain('Cannot be sentNFT is for sale');
    expect(items).not.toContain('Send');
    expect(items).not.toContain('Burn');
  });

  it('offers Send for a held NFT opened by its link', async () => {
    setAccount({ nfts: [GIFT] });

    await openModal(GIFT, true);
    const items = await openMenu();

    expect(items).toContain('Send');
  });

  it('offers no Send for a sold NFT opened by its link before the list has caught up', async () => {
    setAccount({ nfts: [GIFT] });

    await openModal({ ...GIFT, ownerAddress: BUYER_ADDRESS }, true);
    const items = await openMenu();

    expect(items).not.toContain('Send');
    expect(items).not.toContain('Burn');
    expect(items).toContain('Share Link');
  });

  it('offers no Send for an NFT of another chain whose address the wallet holds on its own chain', async () => {
    setAccount({ nfts: [BASE_NFT_WITH_SAME_ADDRESS], chain: 'base' });

    await openModal(EVM_NFT_WITHOUT_OWNER);
    const items = await openMenu();

    expect(items).not.toContain('Send');
    expect(items).toContain('Share Link');
  });

  it('offers Send for a held NFT that its activity saw on sale', async () => {
    setAccount({ nfts: [GIFT] });

    await openModal(GIFT_ON_SALE);
    const items = await openMenu();

    expect(items).toContain('Send');
  });

  it('offers Send for a held NFT whose owner is not known yet', async () => {
    setAccount({ nfts: [EVM_NFT_WITHOUT_OWNER], chain: 'ethereum' });

    await openModal(EVM_NFT_WITHOUT_OWNER);
    const items = await openMenu();

    expect(items).toContain('Send');
  });

  it('offers no Send on a view account', async () => {
    setAccount({ nfts: [GIFT], type: 'view' });

    await openModal(GIFT);
    const items = await openMenu();

    expect(items).not.toContain('Send');
    expect(items).toContain('Tonscan');
  });
});

describe('NftAttributesModal owner', () => {
  it('shows the owner of an NFT fetched by its link', async () => {
    setAccount({ nfts: [] });

    await openModal({ ...GIFT, ownerAddress: BUYER_ADDRESS }, true);

    expect(getShownOwner()).toBe(BUYER_ADDRESS);
  });

  it('shows no owner in the explorer for an activity NFT that the wallet no longer holds', async () => {
    setIsExplorer(true);
    setAccount({ nfts: [] });

    await openModal(GIFT_RECEIVED_FROM_ACTIVITY);

    expect(root.textContent).toContain(GIFT.name);
    expect(getShownOwner()).toBeUndefined();
  });

  it('shows the owner from the wallet list in the explorer', async () => {
    setIsExplorer(true);
    setAccount({ nfts: [GIFT] });

    await openModal(GIFT_FROM_ACTIVITY);

    expect(getShownOwner()).toBe(ACCOUNT_ADDRESS);
  });

  it('shows no owner in the explorer for an NFT of another chain whose address the wallet holds', async () => {
    setIsExplorer(true);
    setAccount({ nfts: [{ ...BASE_NFT_WITH_SAME_ADDRESS, ownerAddress: ACCOUNT_ADDRESS }], chain: 'base' });

    await openModal(EVM_NFT_WITHOUT_OWNER);

    expect(root.textContent).toContain(EVM_NFT_WITHOUT_OWNER.name);
    expect(getShownOwner()).toBeUndefined();
  });

  it('drops the previous owner when another NFT opens over the modal, also while it closes', async () => {
    setIsExplorer(true);
    setAccount({ nfts: [GIFT] });

    await openModal(GIFT);
    expect(getShownOwner()).toBe(ACCOUNT_ADDRESS);

    await openModal(OTHER_NFT);
    expect(root.textContent).toContain(OTHER_NFT.name);
    expect(getShownOwner()).toBeUndefined();

    getActions().closeNftAttributesModal();
    await flushUpdates();

    expect(root.textContent).toContain(OTHER_NFT.name);
    expect(getShownOwner()).toBeUndefined();
  });
});

describe('NftAttributesModal media viewer', () => {
  it('opens the viewer for a held NFT, with Send', async () => {
    setAccount({ nfts: [GIFT] });

    await openModal(GIFT_FROM_ACTIVITY);
    await clickPicture();

    expect(getGlobal().mediaViewer.mediaId).toBe(GIFT.address);
    expect(await openViewerMenu()).toContain('Send');
  });

  it('opens no viewer for an NFT of another chain whose address the wallet holds', async () => {
    setAccount({ nfts: [{ ...BASE_NFT_WITH_SAME_ADDRESS, thumbnail: GIFT.thumbnail }], chain: 'base' });

    await openModal({ ...EVM_NFT_WITHOUT_OWNER, thumbnail: GIFT.thumbnail });
    await clickPicture();

    expect(getGlobal().mediaViewer.mediaId).toBeUndefined();
  });

  it('offers no Send or Burn in the viewer for a sold NFT opened by its link', async () => {
    setAccount({ nfts: [GIFT] });

    await openModal(GIFT_SOLD_BY_LINK, true);
    await clickPicture();
    const items = await openViewerMenu();

    expect(items).not.toContain('Send');
    expect(items).not.toContain('Burn');
    expect(items).toContain('Tonscan');
  });

  it('marks an NFT in the viewer as unsendable when its link fetch finds it on sale', async () => {
    setAccount({ nfts: [GIFT] });

    await openModal(GIFT_ON_SALE, true);
    await clickPicture();
    const items = await openViewerMenu();

    expect(items).toContain('Cannot be sentNFT is for sale');
    expect(items).not.toContain('Send');
  });

  it('keeps the fetched state when the viewer pages away and back', async () => {
    setAccount({ nfts: [GIFT, OTHER_NFT] });

    await openModal(GIFT_SOLD_BY_LINK, true);
    await clickPicture();
    await pageViewerTo(OTHER_NFT);
    expect(await openViewerMenu()).toContain('Send');

    await pageViewerTo(GIFT);
    expect(await openViewerMenu()).not.toContain('Send');
  });
});

describe('NftAttributesModal test card return', () => {
  it('offers the return in both menus for a held card opened by its link', async () => {
    setAccount({ nfts: [TEST_CARD], returnableCard: TEST_CARD });

    await openModal(TEST_CARD, true);
    expect(await openMenu()).toContain('Return Test Card');

    await clickPicture();
    expect(await openViewerMenu()).toContain('Return Test Card');
  });

  it('offers the return for a held card opened from its activity, whatever the activity says', async () => {
    setAccount({ nfts: [TEST_CARD], returnableCard: TEST_CARD });

    await openModal({ ...TEST_CARD, ownerAddress: undefined, isOnSale: true });

    expect(await openMenu()).toContain('Return Test Card');
  });

  it.each([
    { reason: 'has a new owner', fetchedCard: { ...TEST_CARD, ownerAddress: BUYER_ADDRESS } },
    { reason: 'is on sale', fetchedCard: { ...TEST_CARD, isOnSale: true } },
  ])('offers no return in either menu when the link fetch finds that the card $reason', async ({ fetchedCard }) => {
    setAccount({ nfts: [TEST_CARD], returnableCard: TEST_CARD });

    await openModal(fetchedCard, true);
    expect(await openMenu()).not.toContain('Return Test Card');

    await clickPicture();
    const viewerItems = await openViewerMenu();
    expect(viewerItems).toContain('Tonscan');
    expect(viewerItems).not.toContain('Return Test Card');
  });
});

function setIsExplorer(isExplorer: boolean) {
  jest.requireMock<{ IS_EXPLORER: boolean }>('../../../config').IS_EXPLORER = isExplorer;
}

function setAccount({ nfts, chain = 'ton', type = 'mnemonic', returnableCard }: {
  nfts: ApiNft[];
  chain?: ApiNft['chain'];
  type?: AccountType;
  returnableCard?: ApiNft;
}) {
  const global = cloneDeep(INITIAL_STATE);
  setGlobal({
    ...global,
    currentAccountId: MAIN_ACCOUNT_ID,
    accounts: {
      byId: {
        [MAIN_ACCOUNT_ID]: { title: 'Test Account', type, byChain: { [chain]: { address: ACCOUNT_ADDRESS } } },
      },
    },
    byAccountId: {
      [MAIN_ACCOUNT_ID]: {
        nfts: {
          byAddress: Object.fromEntries(nfts.map((nft) => [nft.address, nft])),
          orderedAddresses: nfts.map((nft) => nft.address),
        },
        config: returnableCard && {
          testCardReturns: {
            ownerAddress: ACCOUNT_ADDRESS,
            nftAddresses: [returnableCard.address],
            expiresAt: Date.now() + 60_000,
          },
        },
      },
    },
  });
}

async function openModal(nft: ApiNft, isFetchedByLink?: true) {
  if (!root.hasChildNodes()) {
    TeactDOM.render(<NftAttributesModal />, root);
  }
  getActions().openNftAttributesModal({ nft, withOwner: isFetchedByLink });
  await flushUpdates();
}

async function openMenu() {
  root.querySelector<HTMLButtonElement>('[aria-label="NFT Menu"]')!.click();
  await waitForMenuAnimation();

  return getMenuItemNames().map((element) => element.textContent);
}

function clickMenuItem(name: string) {
  getMenuItemNames().find((element) => element.textContent === name)!.closest('button')!.click();
}

async function clickPicture() {
  // The picture shows once the modal has taken its thumbnail
  await flushUpdates();
  root.querySelector<HTMLImageElement>('img[alt="Preview"]')!.click();
  await flushUpdates();
}

// The viewer pages by opening itself on another NFT
async function pageViewerTo(nft: ApiNft) {
  getActions().openMediaViewer({ mediaId: nft.address, mediaType: MediaType.Nft });
  await flushUpdates();
}

async function openViewerMenu() {
  const viewerRoot = document.createElement('div');
  root.append(viewerRoot);
  TeactDOM.render(<Actions mediaId={getGlobal().mediaViewer.mediaId} onClose={() => {}} />, viewerRoot);
  await flushUpdates();

  viewerRoot.querySelector<HTMLButtonElement>('[aria-label="More actions"]')!.click();
  await waitForMenuAnimation();

  // The viewer's menu renders in place, not in the portal container
  const items = Array.from(viewerRoot.querySelectorAll('.menuItemName'), (element) => element.textContent);
  TeactDOM.render(undefined, viewerRoot);
  viewerRoot.remove();

  return items;
}

function getMenuItemNames() {
  return Array.from(portals.querySelectorAll<HTMLElement>('.menuItemName'));
}

function getShownOwner() {
  const ownerLabel = Array.from(root.querySelectorAll('h3')).find((element) => element.textContent === 'Owner');
  if (!ownerLabel) return undefined;

  return ownerLabel.nextElementSibling?.textContent ?? undefined;
}
