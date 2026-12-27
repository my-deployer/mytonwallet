import { beginCell, Dictionary, TupleReader } from '@ton/core';
import { WalletContractV5R1 } from '@ton/ton/dist/wallets/WalletContractV5R1';

const mockGetAddressInfo = jest.fn();
const mockRunMethod = jest.fn();
jest.mock('../util/tonCore', () => ({
  getTonClient: () => ({
    getAddressInfo: (...args: unknown[]) => mockGetAddressInfo(...args),
    runMethodWithError: (...args: unknown[]) => mockRunMethod(...args),
  }),
}));

import { Address } from '@ton/core';

import { fetchWalletExtensionState, resolveMfaExtensionAddress } from './util';
import fullMfaCode from './mfaExtensionCode.fixture.json';

import { getContractCode } from './MfaExtension';

const WALLET = `-1:${'a'.repeat(64)}`;
const OFFICIAL = `-1:${'1'.repeat(64)}`;
const UNKNOWN = `-1:${'2'.repeat(64)}`;
const walletCode = WalletContractV5R1.create({ publicKey: Buffer.alloc(32) }).init.code.toBoc().toString('base64');
const unknownCode = beginCell().storeUint(42, 32).endCell().toBoc().toString('base64');

function mockWallet(extensions: string[], isSignatureAllowed: boolean) {
  const dictionary = Dictionary.empty(Dictionary.Keys.BigUint(256), Dictionary.Values.BigInt(1));
  extensions.forEach((address) => dictionary.set(BigInt(`0x${address.split(':')[1]}`), -1n));
  const data = beginCell().storeBit(isSignatureAllowed).storeUint(0, 32).storeUint(0, 32)
    .storeUint(0, 256).storeDict(dictionary).endCell().toBoc().toString('base64');
  mockGetAddressInfo.mockImplementation((address: string) => {
    if (address === WALLET) return { state: 'active', code: walletCode, data };
    if (address === OFFICIAL) return { state: 'active', code: getContractCode().toBoc().toString('base64') };
    if (address === UNKNOWN) return { state: 'active', code: unknownCode };
    throw new Error('Unexpected address');
  });
}

it.each([
  [[], true, false],
  [[OFFICIAL], true, false],
  [[OFFICIAL], false, false],
  [[UNKNOWN], true, true],
  [[UNKNOWN], false, true],
  [[OFFICIAL, UNKNOWN], true, true],
  [[OFFICIAL, UNKNOWN], false, true],
  [[UNKNOWN, OFFICIAL], false, true],
] as [string[], boolean, boolean][])(
  'inspects every extension in %j with signature=%s',
  async (extensions, isSignatureAllowed, hasUnknownExtension) => {
    mockWallet(extensions, isSignatureAllowed);
    expect(await fetchWalletExtensionState('mainnet', WALLET)).toEqual({
      hasUnknownExtension, isSignatureAllowed,
    });
  });

it('does not turn failed or malformed code reads into a confirmed risk or absence', async () => {
  mockWallet([OFFICIAL, UNKNOWN], false);
  mockGetAddressInfo.mockRejectedValueOnce(new Error('RPC unavailable'));
  await expect(fetchWalletExtensionState('mainnet', WALLET)).rejects.toThrow('RPC unavailable');
  mockWallet([OFFICIAL, UNKNOWN], false);
  const read = mockGetAddressInfo.getMockImplementation()!;
  mockGetAddressInfo.mockImplementation((address: string) => (
    address === UNKNOWN ? Promise.resolve({ code: 'broken' }) : read(address)
  ));
  await expect(fetchWalletExtensionState('mainnet', WALLET)).rejects.toThrow();
});

it('recognizes the full official code as well as the library-reference representation', async () => {
  mockWallet([OFFICIAL], false);
  const read = mockGetAddressInfo.getMockImplementation()!;
  mockGetAddressInfo.mockImplementation((address: string) => (
    address === OFFICIAL ? { state: 'active', code: fullMfaCode.code } : read(address)
  ));
  expect(await fetchWalletExtensionState('mainnet', WALLET)).toEqual({
    hasUnknownExtension: false, isSignatureAllowed: false,
  });
});

it.each([undefined, ''])('does not classify unavailable code %s of an active extension', async (code) => {
  mockWallet([UNKNOWN], false);
  const read = mockGetAddressInfo.getMockImplementation()!;
  mockGetAddressInfo.mockImplementation((address: string) => (
    address === UNKNOWN ? { state: 'active', code } : read(address)
  ));
  await expect(fetchWalletExtensionState('mainnet', WALLET)).rejects.toThrow('Extension code is unavailable');
});

it('keeps the official MFA resolver independent of a later unavailable extension', async () => {
  mockWallet([OFFICIAL, UNKNOWN], false);
  const dictionary = Dictionary.empty(Dictionary.Keys.BigUint(256), Dictionary.Values.BigInt(1));
  dictionary.set(BigInt('0x' + '1'.repeat(64)), -1n);
  dictionary.set(BigInt('0x' + '2'.repeat(64)), -1n);
  const cell = beginCell().storeDictDirect(dictionary).endCell();
  mockRunMethod.mockResolvedValue({ exit_code: 0, stack: new TupleReader([{ type: 'cell', cell }]) });
  const read = mockGetAddressInfo.getMockImplementation()!;
  mockGetAddressInfo.mockImplementation((address: string) => {
    if (address.endsWith('2'.repeat(64))) throw new Error('Other extension is unavailable');
    return address.startsWith('0:') ? { state: 'active', code: fullMfaCode.code } : read(address);
  });
  expect(await resolveMfaExtensionAddress('mainnet', Address.parse(WALLET))).toBe('0:' + '1'.repeat(64));
});

it.each(['frozen', undefined, ''])(
  'keeps empty code in %s indeterminate, but still reports a separately verified unknown extension',
  async (state) => {
    mockWallet([OFFICIAL], false);
    const read = mockGetAddressInfo.getMockImplementation()!;
    mockGetAddressInfo.mockImplementation((address: string) => (
      address === OFFICIAL ? { state, code: '' } : read(address)
    ));
    await expect(fetchWalletExtensionState('mainnet', WALLET)).rejects.toThrow('Extension code is unavailable');

    mockWallet([OFFICIAL, UNKNOWN], false);
    const readMixed = mockGetAddressInfo.getMockImplementation()!;
    mockGetAddressInfo.mockImplementation((address: string) => (
      address === OFFICIAL ? { state, code: '' } : readMixed(address)
    ));
    expect(await fetchWalletExtensionState('mainnet', WALLET)).toEqual({
      hasUnknownExtension: true, isSignatureAllowed: false,
    });
  },
);

it('reports a verified unknown extension even if a different extension returns 429', async () => {
  mockWallet([OFFICIAL, UNKNOWN], false);
  const read = mockGetAddressInfo.getMockImplementation()!;
  mockGetAddressInfo.mockImplementation((address: string) => {
    if (address === OFFICIAL) throw new Error('429');
    return read(address);
  });
  expect(await fetchWalletExtensionState('mainnet', WALLET)).toEqual({
    hasUnknownExtension: true, isSignatureAllowed: false,
  });
});

it.each([true, false])(
  'warns about an authorized undeployed extension with signature=%s',
  async (isSignatureAllowed) => {
    mockWallet([UNKNOWN], isSignatureAllowed);
    const read = mockGetAddressInfo.getMockImplementation()!;
    mockGetAddressInfo.mockImplementation((address: string) => (
      address === UNKNOWN ? { state: 'uninitialized', code: '' } : read(address)
    ));
    expect(await fetchWalletExtensionState('mainnet', WALLET)).toEqual({
      hasUnknownExtension: true, isSignatureAllowed,
    });
  });

it.each(['frozen', undefined])('does not accept code/data from a non-active wallet (%s)', async (state) => {
  for (const code of [walletCode, unknownCode]) {
    mockWallet([UNKNOWN], false);
    const read = mockGetAddressInfo.getMockImplementation()!;
    mockGetAddressInfo.mockImplementation((address: string) => (
      address === WALLET ? { ...read(address), state, code } : read(address)
    ));
    await expect(fetchWalletExtensionState('mainnet', WALLET)).rejects.toThrow('Wallet state is unavailable');
  }
});

it.each([unknownCode, getContractCode().toBoc().toString('base64')])(
  'does not classify frozen extension code %s as confirmed foreign or official MFA', async (code) => {
    mockWallet([UNKNOWN], false);
    const read = mockGetAddressInfo.getMockImplementation()!;
    mockGetAddressInfo.mockImplementation((address: string) => (
      address === UNKNOWN ? { state: 'frozen', code } : read(address)
    ));
    await expect(fetchWalletExtensionState('mainnet', WALLET)).rejects.toThrow('Extension code is unavailable');
  },
);
