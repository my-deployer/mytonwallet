import type { ApiYearRecap } from '../../api/types';
import type { AccountSettings, GlobalState } from '../types';

import { INITIAL_STATE } from '../initialState';
import { selectIsYearRecapBannerClosed, selectIsYearRecapNeeded, selectYearRecap } from './yearRecap';

const ACCOUNT_ID = '0-mainnet';
const OTHER_ACCOUNT_ID = '1-mainnet';
const TESTNET_ACCOUNT_ID = '2-testnet';
const NOON = 12;

describe('selectYearRecap', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    setDate(2026, 11, 25);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    { month: 11, day: 19, year: 2026, expected: undefined },
    { month: 11, day: 20, year: 2026, expected: 2026 },
    { month: 11, day: 31, year: 2026, expected: 2026 },
    { month: 0, day: 1, year: 2027, expected: 2026 },
    { month: 0, day: 31, year: 2027, expected: 2026 },
    { month: 1, day: 1, year: 2027, expected: undefined },
    { month: 6, day: 1, year: 2027, expected: undefined },
  ])('invites from December 20 through January: $year, month $month, day $day', ({ month, day, year, expected }) => {
    setDate(year, month, day);

    expect(selectYearRecap(buildGlobal(), ACCOUNT_ID)?.recap.year).toBe(expected);
  });

  it('does not show the last season\'s recap in the next one', () => {
    setDate(2027, 11, 25);

    expect(selectYearRecap(buildGlobal(), ACCOUNT_ID)).toBeUndefined();
    expect(selectIsYearRecapNeeded(buildGlobal(), ACCOUNT_ID)).toBe(true);
  });

  it.each([
    { recap: { swapCount: 1 }, isInvited: true },
    { recap: { sentCount: 1 }, isInvited: true },
    { recap: { receivedCount: 1 }, isInvited: true },
    { recap: { stakingProfit: '12.43', giftCount: 3, boughtStarCount: 50 }, isInvited: false },
  ])('invites a wallet with a swap or a transfer only: $recap', ({ recap, isInvited }) => {
    expect(Boolean(selectYearRecap(buildGlobal({ recap }), ACCOUNT_ID))).toBe(isInvited);
  });

  it('leaves out a testnet wallet', () => {
    const global = buildGlobal({ accountId: TESTNET_ACCOUNT_ID });

    expect(selectYearRecap(global, TESTNET_ACCOUNT_ID)).toBeUndefined();
    expect(selectIsYearRecapNeeded(global, TESTNET_ACCOUNT_ID)).toBe(false);
  });

  it('keeps the year of a wallet whose banner the user has closed, for that wallet and that year alone', () => {
    const settings = { dismissedHomeBannerIds: ['year-recap-banner-2026'] };
    const global = buildGlobal({ settings });

    expect(selectYearRecap(global, ACCOUNT_ID)).toBeDefined();
    expect(selectIsYearRecapBannerClosed(global, ACCOUNT_ID)).toBe(true);
    expect(selectIsYearRecapBannerClosed(
      buildGlobal({ settings, accountId: OTHER_ACCOUNT_ID }), OTHER_ACCOUNT_ID,
    )).toBe(false);
    const lastYearSettings = { dismissedHomeBannerIds: ['year-recap-banner-2025'] };
    expect(selectIsYearRecapBannerClosed(buildGlobal({ settings: lastYearSettings }), ACCOUNT_ID)).toBe(false);
  });

  it('asks for the year of a wallet that closed its banner before the year was here', () => {
    const global = buildGlobal({
      settings: { dismissedHomeBannerIds: ['year-recap-banner-2026'] }, addressByChain: { ton: 'UQ-removed-wallet' },
    });

    expect(selectIsYearRecapNeeded(global, ACCOUNT_ID)).toBe(true);
  });

  it('leaves out the recap of a wallet that had the account id before', () => {
    const global = buildGlobal({ addressByChain: { ton: 'UQ-removed-wallet' } });

    expect(selectYearRecap(global, ACCOUNT_ID)).toBeUndefined();
    expect(selectIsYearRecapNeeded(global, ACCOUNT_ID)).toBe(true);
  });

  it('asks the backend once: a counted recap is kept until it is shown, whatever the day', () => {
    const global = buildGlobal();
    expect(selectIsYearRecapNeeded(global, ACCOUNT_ID)).toBe(false);

    setDate(2026, 11, 26);
    expect(selectIsYearRecapNeeded(global, ACCOUNT_ID)).toBe(false);
    expect(selectYearRecap(global, ACCOUNT_ID)).toBeDefined();
  });

  it('asks again about a recap kept from the last launch, and shows it meanwhile', () => {
    const global = buildGlobal({ isFromLastLaunch: true });

    expect(selectIsYearRecapNeeded(global, ACCOUNT_ID)).toBe(true);
    expect(selectYearRecap(global, ACCOUNT_ID)).toBeDefined();
  });

  it('does not ask again when the base currency changes, as the counts are in no currency', () => {
    const global = buildGlobal();
    const euroGlobal: GlobalState = { ...global, settings: { ...global.settings, baseCurrency: 'EUR' } };

    expect(selectIsYearRecapNeeded(euroGlobal, ACCOUNT_ID)).toBe(false);
    expect(selectYearRecap(euroGlobal, ACCOUNT_ID)).toBeDefined();
  });
});

function setDate(year: number, month: number, day: number) {
  jest.setSystemTime(new Date(year, month, day, NOON));
}

function buildGlobal({
  accountId = ACCOUNT_ID, recap, addressByChain = { ton: 'UQ-wallet' }, settings, isFromLastLaunch,
}: {
  accountId?: string;
  recap?: Partial<ApiYearRecap>;
  addressByChain?: { ton: string };
  settings?: Partial<AccountSettings>;
  isFromLastLaunch?: true;
} = {}): GlobalState {
  return {
    ...INITIAL_STATE,
    currentAccountId: accountId,
    accounts: { byId: { [accountId]: { type: 'mnemonic', byChain: { ton: { address: 'UQ-wallet' } } } } },
    settings: { ...INITIAL_STATE.settings, byAccountId: { [ACCOUNT_ID]: settings ?? {} } },
    byAccountId: { [accountId]: { yearRecap: {
      recap: {
        year: 2026,
        swapCount: 0,
        topSwapTokenIds: [],
        sentCount: 0,
        receivedCount: 0,
        boughtStarCount: 0,
        giftCount: 0,
        ...(recap ?? { swapCount: 1 }),
      },
      baseCurrency: 'USD',
      addressByChain,
      isFromLastLaunch,
    } } },
  };
}
