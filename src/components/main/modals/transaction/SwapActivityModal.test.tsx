import type { TeactNode } from '../../../../lib/teact/teact';
import React, { useEffect } from '../../../../lib/teact/teact';
import TeactDOM from '../../../../lib/teact/teact-dom';
import { getGlobal, setGlobal } from '../../../../global';

import type {
  ApiSwapActivity, ApiSwapRouteOperation, ApiSwapRouteSummary, ApiSwapRouteSummaryHop,
} from '../../../../api/types';
import type { AccountState, GlobalState } from '../../../../global/types';

import { INITIAL_STATE } from '../../../../global/initialState';
import { cloneDeep } from '../../../../util/iteratees';
import { pause } from '../../../../util/schedulers';
import { shareUrl } from '../../../../util/share';
import {
  makeRouteHopRow, makeRouteRow, makeSwapRoute, ROUTE_STARTED_AT,
} from '../../../../../tests/helpers/swapRouteFixtures';

import { ACTIVE_SLIDE_CLASS_NAME } from '../../../ui/Transition';
import SwapActivityModal from './SwapActivityModal';

const mockActions: Record<string, jest.Mock> = {};

jest.mock('../../../../global', () => ({
  ...jest.requireActual('../../../../global'),
  getActions: () => new Proxy(mockActions, {
    get: (actions, name: string) => (actions[name] ??= jest.fn()),
  }),
}));
jest.mock('../../../../util/share', () => ({ shareUrl: jest.fn() }));
jest.mock('../../../ui/Modal', () => ({ __esModule: true, default: (props: ModalProps) => mockModal(props) }));
jest.mock('../../../ui/AnimatedIconWithPreview', () => ({ __esModule: true, default: () => undefined }));

type ModalProps = { isOpen: boolean; children: TeactNode; onCloseAnimationEnd?: NoneToVoidFunction };

const mockModal = (props: ModalProps) => <ModalStandIn {...props} />;

/** Closes at once, with no animation */
function ModalStandIn({ isOpen, children, onCloseAnimationEnd }: ModalProps) {
  useEffect(() => {
    if (!isOpen) onCloseAnimationEnd?.();
  }, [isOpen, onCloseAnimationEnd]);

  return isOpen ? children : undefined;
}

const ACCOUNT_ID = '0-mainnet';
const HOUR = 60 * 60 * 1000;
// Enough for a render and the effects after it
const RENDER_MS = 50;
const NOW = ROUTE_STARTED_AT + 2 * 60_000;

const makeToken = (tokenId: string, symbol: string) => ({
  tokenId, symbol, name: symbol, decimals: 9, precision: 2, chain: tokenId.split(':')[0], priceUsd: 1,
});
const TOKENS = {
  'ton:dust': makeToken('ton:dust', 'DUST'),
  'ton:native': makeToken('ton:native', 'TON'),
  'solana:native': makeToken('solana:native', 'SOL'),
  'solana:pump': makeToken('solana:pump', 'PUMP'),
};
const ACCOUNT_CHAINS = { ton: { address: 'EQwallet' }, solana: { address: 'payout' } };

describe('SwapActivityModal', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    Object.keys(mockActions).forEach((name) => delete mockActions[name]);
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(() => {
    TeactDOM.render(undefined, root);
    root.remove();
    jest.restoreAllMocks();
  });

  describe('of a plain swap', () => {
    it('shows the swap alone, with no tabs, and repeats it', async () => {
      await open([makeRouteRow({ route: undefined })]);

      expect(getText()).toMatch(/^Swapped/);
      expect(getText()).toContain('− 1 000 DUST');
      expect(getText()).toContain('+ 20.2 TON');
      expect(getTabs()).toEqual([]);

      click('Swap Again');

      expect(mockActions.closeActivityInfo).toHaveBeenCalledWith({ id: '101::backend-swap' });
      expect(mockActions.startSwap).toHaveBeenCalledWith({
        tokenInId: 'ton:dust', tokenOutId: 'ton:native', amountIn: '1000',
      });
    });

    it('asks to pay the deposit that comes from outside the wallet', async () => {
      const cex = { ...makeRouteHopRow().cex!, payinExtraId: 'memo' };
      const swap = makeRouteHopRow({ cex, routeSwapId: undefined, shouldHide: undefined });
      await open([swap], { chains: { solana: ACCOUNT_CHAINS.solana } });

      expect(getText()).toContain('to this address');
      expect(getButtons()).toContain('Close');
    });

    it('stays open and tells that the deposit never came once the exchange gives it up', async () => {
      const swap = makeRouteHopRow({ routeSwapId: undefined, shouldHide: undefined });
      await open([swap]);
      await update([{
        ...swap, status: 'expired', cex: { ...swap.cex!, status: 'expired' }, isReplaced: true, shouldHide: true,
      }]);

      expect(getHeader()).toMatch(/^SwapExpired/);
      expect(getButtons()).toContain('Try Again');
      expect(mockActions.closeActivityInfo).not.toHaveBeenCalled();
    });

    it('reads the first swap of a route that had stopped before as a plain one', async () => {
      await open([makeRouteRow({ route: makeSwapRoute({ state: 'stopped' }) }), makeRouteHopRow()]);

      expect(getTabs()).toEqual([]);
      expect(getText()).toContain('+ 20.2 TON');
      expect(getButtons()).toContain('Swap Again');
      expect(mockActions.fetchSwapRouteHops).not.toHaveBeenCalled();
    });
  });

  describe('of a route', () => {
    it('opens on the overview: the whole swap, its steps, and nothing of one step alone', async () => {
      await open([makeRouteRow(), makeRouteHopRow()]);

      expect(getTabs()).toEqual(['Overview', 'Step 1', 'Step 2', 'Step 3']);
      expect(getText()).toMatch(/^Swapping/);
      expect(getText()).toContain('− 1 000 DUST');
      expect(getText()).toContain('+ 353.8 PUMP');
      expect(getSteps()).toEqual([
        'DUST → TONOmniston · 1 000 DUST → 20.14 TON',
        'TON → SOLNEAR Intents · 19.64 TON → ≈ 0.4 SOLIn Progress',
        'SOL → PUMP≈ 0.39 SOL → ≈ 353.8 PUMP',
      ]);
      expect(getText()).not.toMatch(/Fee|Transaction ID/);
      // The wallet runs one route at a time, so repeating this one would be refused
      expect(getButtons()).toEqual([]);
      expect(getShareButton()).toBeUndefined();
    });

    it('repeats the whole swap once it completed', async () => {
      await open([makeRouteRow({ route: makeCompletedRoute() })]);

      expect(getText()).toMatch(/^Swapped/);
      expect(getText()).toContain('+ 351.2 PUMP');

      click('Swap Again');

      expect(mockActions.closeActivityInfo).toHaveBeenCalledWith({ id: '101::backend-swap' });
      expect(mockActions.startSwap).toHaveBeenCalledWith({
        tokenInId: 'ton:dust', tokenOutId: 'solana:pump', amountIn: '1000',
      });
    });

    it('offers to repeat nothing where swaps are off', async () => {
      await open([makeRouteRow({ route: makeCompletedRoute() })], { isSwapDisabled: true });

      expect(getButtons()).toEqual([]);
    });

    it('goes on by the confirmation of the user, on the device the route waits on', async () => {
      const route = makeRouteWithHop(1, { state: 'ready' });
      await open([makeRouteRow({ route })]);
      expect(getButtons()).toEqual([]);
      expect(getSteps()[1]).toMatch(/In Progress$/);

      await open([makeRouteRow({ route })], { operationState: 'needsAuthorization' });
      expect(getSteps()[1]).toMatch(/Confirm to continue the swap$/);

      click('Continue');

      expect(mockActions.closeActivityInfo).toHaveBeenCalledWith({ id: '101::backend-swap' });
      expect(mockActions.startSwapRouteFinish).toHaveBeenCalledWith({ operationId: 'route-1', accountId: ACCOUNT_ID });
    });

    it('tells that the outcome of a step is not known yet', async () => {
      await open([makeRouteRow({ route: makeSwapRoute({ isUncertain: true }) })]);

      expect(getSteps()[1]).toContain('The outcome of a step is not known yet.');
    });

    it('is on hold with the step the exchange holds, whose tab tells what to do', async () => {
      const row = makeRouteRow({ route: makeRouteWithHop(1, { isOnHold: true }) });
      const cex = { ...makeRouteHopRow().cex!, providerName: 'NEAR Intents', supportEmail: 'help@near.example' };
      await open([row, makeRouteHopRow({ cex })]);
      expect(getHeader()).toMatch(/^SwapOn Hold/);
      expect(getSteps()[1]).toMatch(/On Hold$/);

      await switchTab('Step 2');
      expect(getHeader()).toMatch(/^SwapOn Hold/);
      expect(getContent()).toContain('The provider is holding this swap for review.');
    });

    it('shows on the tab of a step what a plain swap shows, but nothing that repeats the step', async () => {
      await open([makeRouteRow({ shouldLoadDetails: true }), makeRouteHopRow({ hashes: ['hop-2-hash'] })]);

      await switchTab('Step 1');
      expect(getHeader()).toMatch(/^Swapped/);
      expect(getContent()).toContain('+ 20.14 TON');
      expect(getContent()).toContain('Transaction ID');
      expect(getContent()).toContain('hop-1-hash');
      expect(mockActions.fetchActivityDetails).toHaveBeenCalledWith({ id: '101::backend-swap' });

      await switchTab('Step 2');
      expect(getHeader()).toMatch(/^Swapping/);
      expect(getContent()).toContain('− 19.64 TON');
      expect(getContent()).toContain('hop-2-hash');
      expect(getContent()).toContain('provider-id');
      expect(getContent()).not.toContain('hop-1-hash');
      expect(getButtons()).not.toContain('Swap Again');

      getShareButton()!.click();
      expect(shareUrl).toHaveBeenCalledWith(expect.stringMatching(/\/tx\/ton\/hop-2-hash$/));
    });

    it('moves between the tabs by the arrow keys, for a user without a pointer', async () => {
      await open([makeRouteRow(), makeRouteHopRow()]);
      const [overview] = getTabElements();
      expect(overview.getAttribute('role')).toBe('tab');

      overview.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      await pause(RENDER_MS);

      expect(getContent()).toContain('+ 20.14 TON');
      expect(getTabElements().map((tab) => tab.getAttribute('aria-selected'))).toEqual([
        'false', 'true', 'false', 'false',
      ]);
    });

    it('closes the route it was opened for from the tab of a step', async () => {
      await open([makeRouteRow(), makeRouteHopRow()]);
      await switchTab('Step 2');

      root.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click();

      expect(mockActions.closeActivityInfo).toHaveBeenCalledWith({ id: '101::backend-swap' });
    });

    it('never calls the step under way failed, nor asks a watcher of the wallet to pay its deposit', async () => {
      const cex = makeRouteHopRow().cex!;
      // This account watches the wallet by one of its two addresses
      const chains = { solana: ACCOUNT_CHAINS.solana };

      for (const status of ['waiting', 'expired', 'failed'] as const) {
        await open([makeRouteRow(), makeRouteHopRow({ cex: { ...cex, status } })], { chains });
        await switchTab('Step 2');

        expect(getHeader()).toMatch(/^Swapping/);
        expect(getText()).not.toMatch(/Failed|Expired|You have not sent|to this address|Address for/);
        expect(getText()).not.toContain('payin');
        await close();
      }

      // The deposit has its three hours, and the provider's support is what is left to ask
      jest.spyOn(Date, 'now').mockReturnValue(NOW + 4 * HOUR);
      await open([makeRouteRow(), makeRouteHopRow()]);
      await switchTab('Step 2');
      expect(getHeader()).toMatch(/^Swapping/);
      expect(getHeader()).not.toContain('Failed');
    });

    it('reads a delivered step as completed, whatever its own swap says', async () => {
      const route = makeRouteWithHop(1, { state: 'done', toAmount: '0.41' });
      await open([makeRouteRow({ route }), makeRouteHopRow({ status: 'expired', cex: undefined })]);
      await switchTab('Step 2');

      expect(getHeader()).toMatch(/^Swapped/);
      expect(getContent()).toContain('+ 0.41 SOL');
      expect(getText()).not.toContain('Failed');
    });

    it('asks for the swap of a step the store does not hold, and shows it once it comes', async () => {
      await open([makeRouteRow()]);
      expect(mockActions.fetchSwapRouteHops).toHaveBeenCalledWith({ id: '101::backend-swap' });

      await switchTab('Step 2');
      expect(getHeader()).toMatch(/^Swapping$/);
      expect(getContent()).toContain('− 19.64 TON');
      expect(getContent()).not.toContain('Transaction ID');

      await update([makeRouteRow(), makeRouteHopRow()]);
      expect(getHeader()).toMatch(/^Swapping.+/);
      expect(getContent()).toContain('hop-2-hash');
    });

    it('tells of a step that did not start only what is expected of it', async () => {
      await open([makeRouteRow(), makeRouteHopRow()]);
      await switchTab('Step 3');

      expect(getHeader()).toBe('Step 3Starts after step 2');
      // Each token with the letter of its icon, its amount and its chain
      expect(getContent()).toBe(
        'SSOL≈ 0.39 SOLSolanaPPUMP≈ 353.8 PUMPSolana'
        + 'Exact amounts, the fee and transaction links will appear once the step starts.',
      );
      expect(getButtons()).toEqual([]);
      expect(getShareButton()).toBeUndefined();
    });

    it('tells of a step to confirm, but not between the steps this device signs by itself', async () => {
      const row = makeRouteRow({ route: makeRouteWithHop(1, { state: 'ready' }) });

      await open([row], { operationState: 'needsAuthorization' });
      await switchTab('Step 2');
      expect(getHeader()).toBe('Step 2Confirm to continue the swap');

      await update([row], { operationState: 'running' });
      expect(getHeader()).toBe('Step 2Starts after step 1');
    });

    it('opens on the overview again after it was closed on a step', async () => {
      const rows = [makeRouteRow(), makeRouteHopRow()];
      await open(rows);
      await switchTab('Step 3');

      await closeActivity();
      expect(getText()).toBe('');
      await update(rows);

      expect(getSteps()).toHaveLength(3);
    });

    it('keeps the open tab when the row of the backend takes the place of the local one', async () => {
      const route = makeSwapRoute({ revision: 0 });
      await open([makeRouteRow({ id: '101::local', route }), makeRouteHopRow()]);
      await switchTab('Step 2');

      await update([makeRouteRow(), makeRouteHopRow()]);

      expect(getHeader()).toMatch(/^Swapping/);
      expect(getContent()).toContain('hop-2-hash');
    });

    it('keeps its tabs in place when it is read again, so that a tap on one is not lost', async () => {
      await open([makeRouteRow(), makeRouteHopRow()]);
      const tabs = getTabElements();
      expect(tabs).toHaveLength(4);

      await update([makeRouteRow({ route: makeSwapRoute() }), makeRouteHopRow()]);

      expect(getTabElements()).toEqual(tabs);
      expect(tabs.map(({ isConnected }) => isConnected)).toEqual([true, true, true, true]);
    });

    it('closes when another swap takes over the one it was opened on, which was never paid', async () => {
      const cex = makeRouteHopRow().cex!;
      const row = makeRouteRow({ status: 'pendingTrusted', cex, route: makeRouteWithHop(0, { state: 'ready' }) });
      mockActions.closeActivityInfo = jest.fn(() => void closeActivity());
      await open([row]);
      expect(getText()).toMatch(/^Swapping/);

      await update([
        { ...row, route: undefined, isReplaced: true, shouldHide: true }, makeRouteRow({ id: '103::backend-swap' }),
      ]);

      expect(getText()).toBe('');
      expect(mockActions.closeActivityInfo).toHaveBeenCalledWith({ id: row.id });
    });

    describe('that stops while it is open', () => {
      const stoppedRow = makeRouteRow({ route: makeRouteWithHop(1, { state: 'failed' }, { state: 'stopped' }) });
      const failedHop = makeRouteHopRow({
        status: 'failed', cex: undefined, routeSwapId: undefined, shouldHide: undefined,
      });

      it.each([
        ['the overview', 'Overview'], ['a step that did not start', 'Step 3'], ['that very step', 'Step 2'],
      ])('goes on from %s with the last swap it made, as a plain one', async (_name, tab) => {
        await open([makeRouteRow(), makeRouteHopRow()]);
        await switchTab(tab);
        await update([stoppedRow, failedHop]);

        expect(getTabs()).toEqual([]);
        expect(getHeader()).toMatch(/^SwapFailed/);
        expect(getText()).toContain('− 19.64 TON');

        click('Swap Again');

        // The activity the modal was opened for
        expect(mockActions.closeActivityInfo).toHaveBeenCalledWith({ id: '101::backend-swap' });
        expect(mockActions.startSwap).toHaveBeenCalledWith({
          tokenInId: 'ton:native', tokenOutId: 'solana:native', amountIn: '19.64',
        });
      });

      it('asks for the swap of the step it stopped at when the store lacks it, and goes on with it', async () => {
        await open([makeRouteRow({ route: makeRouteWithHop(1, { state: 'ready', swapId: undefined }) })]);
        mockActions.fetchSwapRouteHops.mockClear();

        const row = { ...stoppedRow, route: { ...stoppedRow.route!, revision: 6 } };
        await update([row]);
        expect(mockActions.fetchSwapRouteHops).toHaveBeenCalledWith({ id: '101::backend-swap' });

        await update([row, failedHop]);
        expect(getHeader()).toMatch(/^SwapFailed/);
        expect(getText()).toContain('− 19.64 TON');
      });

      it('reads its first swap as a failed one when that was never sent', async () => {
        await open([makeRouteRow({ status: 'pendingTrusted', route: makeRouteWithHop(0, { state: 'running' }) })]);
        await update([makeRouteRow({
          status: 'expired', isReplaced: true, shouldHide: true,
          route: makeRouteWithHop(0, { state: 'failed' }, { state: 'stopped' }),
        })]);

        expect(getHeader()).toMatch(/^SwapFailed/);
        expect(getText()).toContain('− 1 000 DUST');
      });

      it('stays at another step the user looks at', async () => {
        await open([makeRouteRow(), makeRouteHopRow()]);
        await switchTab('Step 1');
        await update([stoppedRow, failedHop]);

        expect(getTabs()).toEqual([]);
        expect(getHeader()).toMatch(/^Swapped/);
        expect(getText()).toContain('− 1 000 DUST');
      });
    });
  });

  interface Options {
    chains?: Record<string, { address: string }>;
    isSwapDisabled?: boolean;
    operationState?: ApiSwapRouteOperation['state'];
  }

  /** Opens the details of the first row over a store that holds them all */
  async function open(rows: ApiSwapActivity[], options?: Options) {
    await close();
    await update(rows, options);
  }

  async function update(
    rows: ApiSwapActivity[], { chains = ACCOUNT_CHAINS, isSwapDisabled, operationState }: Options = {},
  ) {
    const global = cloneDeep(INITIAL_STATE);
    const accountState = {
      currentActivityId: rows[0].id,
      activities: { byId: Object.fromEntries(rows.map((row) => [row.id, row])) },
      operations: operationState && [{
        id: 'route-1', kind: 'swapRoute', accountId: ACCOUNT_ID, state: operationState,
      }],
    } as unknown as AccountState;

    setGlobal({
      ...global,
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: chains } } },
      byAccountId: { [ACCOUNT_ID]: accountState },
      restrictions: { ...global.restrictions, isSwapDisabled },
      settings: { ...global.settings, animationLevel: 0 },
      swapTokenInfo: { ...global.swapTokenInfo, byTokenId: TOKENS },
    } as unknown as GlobalState);
    TeactDOM.render(<SwapActivityModal />, root);
    await pause(RENDER_MS);
  }

  async function close() {
    TeactDOM.render(undefined, root);
    await pause(RENDER_MS);
  }

  async function closeActivity() {
    setGlobal({ ...getGlobal(), byAccountId: { [ACCOUNT_ID]: {} } } as unknown as GlobalState);
    await pause(RENDER_MS);
  }

  /** Narrow no-break spaces part the sign and the digits of an amount */
  function readText(element?: Element | null) {
    return (element?.textContent ?? '').replace(/\s/g, ' ');
  }

  const getText = () => readText(root);
  const getSteps = () => Array.from(root.querySelectorAll('li'), readText);
  const getTransition = () => root.querySelector('.Transition');
  // The slides are asked for by the tree, as a field of a slide has a transition of its own
  const getContent = () => readText(Array.from(getTransition()?.children ?? []).find(({ classList }) => (
    classList.contains(ACTIVE_SLIDE_CLASS_NAME)
  )));
  const getHeader = () => readText(root.querySelector('.with-notch-on-scroll'));

  function getTabElements() {
    const tabList = getTransition()?.previousElementSibling;
    return Array.from(tabList?.children ?? []).slice(0, -1) as HTMLElement[];
  }

  const getTabs = () => getTabElements().map(readText);

  async function switchTab(title: string) {
    getTabElements().find((tab) => readText(tab) === title)!.click();
    await pause(RENDER_MS);
  }

  const getShareButton = () => root.querySelector<HTMLButtonElement>('button[aria-label="Share Link"]') ?? undefined;

  /** The buttons under the details, which are the ones with a text of their own */
  const getButtonElements = () => Array.from(root.querySelectorAll('button')).filter(readText);
  const getButtons = () => getButtonElements().map(readText);

  function click(label: string) {
    getButtonElements().find((button) => readText(button) === label)!.click();
  }
});

function makeRouteWithHop(
  index: number, hop: Partial<ApiSwapRouteSummaryHop>, overrides: Partial<ApiSwapRouteSummary> = {},
) {
  const { hops } = makeSwapRoute();
  return makeSwapRoute({ hops: hops.map((item, i) => (i === index ? { ...item, ...hop } : item)), ...overrides });
}

function makeCompletedRoute() {
  const { hops } = makeSwapRoute();
  return makeSwapRoute({
    state: 'completed', toAmount: '351.2', hops: hops.map((hop) => ({ ...hop, state: 'done' as const })),
  });
}
