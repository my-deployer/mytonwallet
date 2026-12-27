import './cards';

import type { ApiNft } from '../../../api/types';
import type { GlobalState } from '../../types';

import { getAccentColorIndexFromNft } from '../../../util/accentColor';
import { getGlobal, getPromiseActions, setGlobal } from '../../index';
import { INITIAL_STATE } from '../../initialState';

jest.mock('../../../util/accentColor', () => ({ getAccentColorIndexFromNft: jest.fn() }));

const ACCOUNT_A = '0-mainnet';
const ACCOUNT_B = '1-mainnet';
const CARD = { address: 'card', chain: 'ton' } as ApiNft;
const OTHER_CARD = { address: 'other-card', chain: 'ton' } as ApiNft;

describe('Palette of a card', () => {
  const answers = new Map<ApiNft, (index: number) => void>();

  beforeEach(() => {
    answers.clear();
    jest.mocked(getAccentColorIndexFromNft).mockImplementation((nft) => new Promise((resolve) => {
      answers.set(nft, resolve);
    }));

    const account = { type: 'mnemonic', byChain: { ton: { address: 'ton-address' } } };
    setGlobal({
      ...INITIAL_STATE,
      currentAccountId: ACCOUNT_A,
      accounts: { byId: { [ACCOUNT_A]: account, [ACCOUNT_B]: account } },
      settings: { ...INITIAL_STATE.settings, byAccountId: { [ACCOUNT_A]: {}, [ACCOUNT_B]: {} } },
    } as unknown as GlobalState);
  });

  // An action starts on the next tick
  function waitForTick() {
    return new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }

  function getSettings(accountId: string) {
    return getGlobal().settings.byAccountId[accountId];
  }

  it('goes to the account it was chosen for when another one is opened meanwhile', async () => {
    const installing = getPromiseActions().installAccentColorFromNft({ nft: CARD });
    await waitForTick();
    setGlobal({ ...getGlobal(), currentAccountId: ACCOUNT_B });
    answers.get(CARD)!(3);
    await installing;

    expect(getSettings(ACCOUNT_A)).toEqual({ accentColorNft: CARD, accentColorIndex: 3 });
    expect(getSettings(ACCOUNT_B)).toEqual({});
  });

  it('keeps the color the user picked', async () => {
    await getPromiseActions().installAccentColorFromNft({ nft: CARD, accentColorIndex: 7 });

    expect(getSettings(ACCOUNT_A)).toEqual({ accentColorNft: CARD, accentColorIndex: 7 });
    expect(answers.size).toBe(0);
  });

  it('is not installed after it was reset', async () => {
    const installing = getPromiseActions().installAccentColorFromNft({ nft: CARD });
    await waitForTick();
    await getPromiseActions().clearAccentColorFromNft();
    answers.get(CARD)!(3);
    await installing;

    expect(getSettings(ACCOUNT_A)?.accentColorNft).toBeUndefined();
  });

  it('is not installed for a wallet that took the ID of a removed one', async () => {
    const installing = getPromiseActions().installAccentColorFromNft({ nft: CARD });
    await waitForTick();
    const global = getGlobal();
    setGlobal({
      ...global,
      accounts: {
        ...global.accounts,
        byId: { [ACCOUNT_A]: { type: 'mnemonic', byChain: { ton: { address: 'new-address' } } } },
      },
    } as unknown as GlobalState);
    answers.get(CARD)!(3);
    await installing;

    expect(getSettings(ACCOUNT_A)).toEqual({});
  });

  it('is installed when the same card is chosen again after a reset', async () => {
    const installing = getPromiseActions().installAccentColorFromNft({ nft: CARD });
    await waitForTick();
    const answerFirst = answers.get(CARD)!;
    await getPromiseActions().clearAccentColorFromNft();
    const installingAgain = getPromiseActions().installAccentColorFromNft({ nft: CARD });
    await waitForTick();
    answerFirst(3);
    await installing;
    answers.get(CARD)!(5);
    await installingAgain;

    expect(getSettings(ACCOUNT_A)).toEqual({ accentColorNft: CARD, accentColorIndex: 5 });
  });

  it.each([false, true])('is installed for a wallet being imported (import has ended: %s)', async (hasEnded) => {
    const byId = getGlobal().accounts!.byId;
    const imported = byId[ACCOUNT_A];
    setGlobal({
      ...getGlobal(),
      accounts: { byId: {} },
      auth: { ...getGlobal().auth, accounts: [{ accountId: ACCOUNT_A, byChain: imported.byChain }] },
    } as unknown as GlobalState);
    const installing = getPromiseActions().installAccentColorFromNft({ nft: CARD, accountId: ACCOUNT_A });
    await waitForTick();
    if (hasEnded) {
      setGlobal({ ...getGlobal(), accounts: { byId }, auth: { ...getGlobal().auth, accounts: undefined } });
    }
    answers.get(CARD)!(3);
    await installing;

    expect(getSettings(ACCOUNT_A)).toEqual({ accentColorNft: CARD, accentColorIndex: 3 });
  });

  it('does not replace the one chosen after it', async () => {
    const installing = getPromiseActions().installAccentColorFromNft({ nft: CARD });
    await waitForTick();
    const installingOther = getPromiseActions().installAccentColorFromNft({ nft: OTHER_CARD });
    await waitForTick();
    answers.get(OTHER_CARD)!(5);
    await installingOther;
    answers.get(CARD)!(3);
    await installing;

    expect(getSettings(ACCOUNT_A)).toEqual({ accentColorNft: OTHER_CARD, accentColorIndex: 5 });
  });
});
