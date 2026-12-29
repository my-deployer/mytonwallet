import { TronWeb } from 'tronweb';

import { getTronClient } from './util/tronweb';
import { fetchTronSigners } from './wallet';

jest.mock('./util/tronweb', () => ({ getTronClient: jest.fn() }));

const ADDRESS = 'TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7';
const OTHER_ADDRESS = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const THIRD_ADDRESS = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf';
const HEX_ADDRESS = TronWeb.address.toHex(ADDRESS);
/** The powers the chain gives a new active permission, without contract 46, the change of the permissions */
const DEFAULT_OPERATIONS = '7fff1fc0033e0000000000000000000000000000000000000000000000000000';
const OWN_OWNER = buildPermission(1, { [ADDRESS]: 1 });

const getAccount = jest.fn();

describe('fetchTronSigners', () => {
  beforeEach(() => {
    jest.mocked(getTronClient).mockReturnValue(
      { trx: { getAccount }, address: TronWeb.address } as unknown as TronWeb,
    );
  });

  it.each<[string, unknown, { isMultisig: boolean; canOthersSpend: boolean }]>([
    [
      'only the own key signs',
      buildAccount(OWN_OWNER, buildPermission(1, { [ADDRESS]: 1 }, DEFAULT_OPERATIONS)),
      { isMultisig: false, canOthersSpend: false },
    ],
    [
      'the chain has not seen the address',
      {},
      { isMultisig: false, canOthersSpend: false },
    ],
    [
      'the account has no permissions',
      { address: HEX_ADDRESS },
      { isMultisig: false, canOthersSpend: false },
    ],
    [
      'the account has no active permissions',
      { address: HEX_ADDRESS, owner_permission: OWN_OWNER },
      { isMultisig: false, canOthersSpend: false },
    ],
    [
      'another key is the only owner',
      buildAccount(
        buildPermission(1, { [OTHER_ADDRESS]: 1 }), buildPermission(1, { [ADDRESS]: 1 }, DEFAULT_OPERATIONS),
      ),
      { isMultisig: true, canOthersSpend: true },
    ],
    [
      'the own key and another one each own the wallet',
      buildAccount(buildPermission(1, { [ADDRESS]: 1, [OTHER_ADDRESS]: 1 })),
      { isMultisig: false, canOthersSpend: true },
    ],
    [
      'the own key reaches the threshold and another one does not',
      buildAccount(buildPermission(2, { [OTHER_ADDRESS]: 1, [ADDRESS]: 2 })),
      { isMultisig: false, canOthersSpend: false },
    ],
    [
      'two other keys reach the threshold together',
      buildAccount(buildPermission(2, { [ADDRESS]: 2, [OTHER_ADDRESS]: 1, [THIRD_ADDRESS]: 1 })),
      { isMultisig: false, canOthersSpend: true },
    ],
    [
      'the owner takes the own key and another one',
      buildAccount(buildPermission(2, { [ADDRESS]: 1, [OTHER_ADDRESS]: 1 })),
      { isMultisig: true, canOthersSpend: false },
    ],
    [
      'another key has an active permission with the default powers',
      buildAccount(OWN_OWNER, buildPermission(1, { [OTHER_ADDRESS]: 1 }, DEFAULT_OPERATIONS)),
      { isMultisig: false, canOthersSpend: true },
    ],
    [
      'only the second active permission lets another key spend',
      buildAccount(
        OWN_OWNER,
        buildPermission(1, { [ADDRESS]: 1 }, DEFAULT_OPERATIONS),
        buildPermission(1, { [OTHER_ADDRESS]: 1 }, DEFAULT_OPERATIONS),
      ),
      { isMultisig: false, canOthersSpend: true },
    ],
    [
      'an active permission takes the own key and another one',
      buildAccount(OWN_OWNER, buildPermission(2, { [ADDRESS]: 1, [OTHER_ADDRESS]: 1 }, DEFAULT_OPERATIONS)),
      { isMultisig: false, canOthersSpend: false },
    ],
    [
      'another key can only vote, stake and delegate',
      buildAccount(
        OWN_OWNER,
        buildPermission(
          1, { [OTHER_ADDRESS]: 1 }, '100000000000c00f000000000000000000000000000000000000000000000000',
        ),
      ),
      { isMultisig: false, canOthersSpend: false },
    ],
    [
      'an active permission of another key names no powers',
      buildAccount(OWN_OWNER, buildPermission(1, { [OTHER_ADDRESS]: 1 })),
      { isMultisig: false, canOthersSpend: false },
    ],
    [
      'another key only produces blocks',
      {
        ...buildAccount(OWN_OWNER),
        witness_permission: buildPermission(1, { [OTHER_ADDRESS]: 1 }, DEFAULT_OPERATIONS),
      },
      { isMultisig: false, canOthersSpend: false },
    ],
  ])('tells who can sign when %s', async (_, account, expected) => {
    getAccount.mockResolvedValue(account);

    await expect(fetchTronSigners('mainnet', ADDRESS)).resolves.toEqual(expected);
  });

  it.each([
    [1, '0200000000000000000000000000000000000000000000000000000000000000'],
    [2, '0400000000000000000000000000000000000000000000000000000000000000'],
    [9, '0002000000000000000000000000000000000000000000000000000000000000'],
    [30, '0000004000000000000000000000000000000000000000000000000000000000'],
    [31, '0000008000000000000000000000000000000000000000000000000000000000'],
    [41, '0000000000020000000000000000000000000000000000000000000000000000'],
    [42, '0000000000040000000000000000000000000000000000000000000000000000'],
    [44, '0000000000100000000000000000000000000000000000000000000000000000'],
    [46, '0000000000400000000000000000000000000000000000000000000000000000'],
    [52, '0000000000001000000000000000000000000000000000000000000000000000'],
  ])('tells that another key can spend with contract %i alone', async (_, operations) => {
    getAccount.mockResolvedValue(
      buildAccount(OWN_OWNER, buildPermission(1, { [OTHER_ADDRESS]: 1 }, operations)),
    );

    await expect(fetchTronSigners('mainnet', ADDRESS)).resolves.toEqual({ isMultisig: false, canOthersSpend: true });
  });

  it('knows the own key of a wallet stored by its hex address', async () => {
    getAccount.mockResolvedValue(buildAccount(OWN_OWNER));

    await expect(fetchTronSigners('mainnet', HEX_ADDRESS))
      .resolves.toEqual({ isMultisig: false, canOthersSpend: false });
  });

  it('does not take a failed read for a wallet that signs alone', async () => {
    getAccount.mockRejectedValue(new Error('Request failed with status code 429'));

    await expect(fetchTronSigners('mainnet', ADDRESS)).rejects.toThrow('429');
  });

  it.each([
    ['an error', { Error: 'lack of computing resources' }],
    ['an empty body', ''],
  ])('does not take %s with the status 200 for a wallet that signs alone', async (_, response) => {
    getAccount.mockResolvedValue(response);

    await expect(fetchTronSigners('mainnet', ADDRESS)).rejects.toThrow('Unexpected TRON account response');
  });
});

function buildAccount(owner: unknown, ...actives: unknown[]) {
  return { address: HEX_ADDRESS, owner_permission: owner, active_permission: actives };
}

function buildPermission(threshold: number, weightByAddress: Record<string, number>, operations?: string) {
  return {
    threshold,
    keys: Object.entries(weightByAddress).map(([address, weight]) => ({
      address: TronWeb.address.toHex(address), weight,
    })),
    ...(operations && { operations }),
  };
}
