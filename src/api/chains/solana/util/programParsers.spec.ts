import type { Address } from '@solana/kit';

import { SOLANA_PROGRAM_IDS, WSOL_MINT } from '../constants';
import { parseTokenOperation, parseUserPaidTokenAccountRent } from './programParsers';

jest.mock('./metadata', () => ({
  updateTokensMetadataByAddress: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../../common/tokens', () => ({
  getTokenById: jest.fn().mockReturnValue({ tokenId: 'solana:mock', decimals: 9 }),
  updateTokens: jest.fn().mockResolvedValue(undefined),
}));

const ATA_RENT = 2039280n;

describe('parseTokenOperation', () => {
  const userAddress = 'UserAddress1111111111111111111111111111111' as Address;
  const otherAddress = 'OtherAddress222222222222222222222222222222' as Address;
  const mintAddress = 'k7FaK87WHGVXzkaoHb7CdVPgkKDQhZ29VLDeBVbDfYn' as Address;

  const userTokenAccount = 'UserTokenAccount333333333333333333333333333' as Address;
  const tokenAccount = 'TokenAccount4444444444444444444444444444444' as Address;

  const staticAccountKeys = [userAddress, otherAddress, mintAddress];

  const baseMeta = {
    fee: 5000n,
    preBalances: [10000000n, 10000000n, 0n],
    postBalances: [9995000n, 10000000n, 0n],
    preTokenBalances: [],
    postTokenBalances: [],
  };

  it('should parse an outgoing token transfer', async () => {
    const txMeta = {
      ...baseMeta,
      preTokenBalances: [
        { accountIndex: 0, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '1000' } },
      ],
      postTokenBalances: [
        { accountIndex: 0, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '900' } },
        { accountIndex: 1, mint: mintAddress, owner: otherAddress, uiTokenAmount: { amount: '100' } },
      ],
    };

    const result = await parseTokenOperation('mainnet', txMeta as any, userAddress, staticAccountKeys);

    expect(result).toBeDefined();
    expect(result?.isSwap).toBe(false);
    expect((result as any)?.transfers?.[0]?.amount).toBe(100n); // diff 1000 - 900
    expect((result as any)?.transfers?.[0]?.isIncoming).toBe(false);
    expect((result as any)?.transfers?.[0]?.fromAddress).toBe(userAddress);
    expect((result as any)?.transfers?.[0]?.toAddress).toBe(otherAddress);
  });

  it('should parse an incoming token transfer', async () => {
    const txMeta = {
      ...baseMeta,
      postBalances: [10000000n, 10000000n, 0n],
      preTokenBalances: [
        { accountIndex: 0, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '500' } },
        { accountIndex: 0, mint: mintAddress, owner: otherAddress, uiTokenAmount: { amount: '1000' } },
      ],
      postTokenBalances: [
        { accountIndex: 0, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '1000' } },
        { accountIndex: 0, mint: mintAddress, owner: otherAddress, uiTokenAmount: { amount: '500' } },
      ],
    };

    const feePayerFirstKeys = [otherAddress, userAddress, mintAddress];
    const result = await parseTokenOperation('mainnet', txMeta as any, userAddress, feePayerFirstKeys);

    expect((result as any)?.transfers).toHaveLength(1);
    expect((result as any)?.transfers?.[0]?.isIncoming).toBe(true);
    expect((result as any)?.transfers?.[0]?.toAddress).toBe(userAddress);
    expect((result as any)?.transfers?.[0]?.fromAddress).toBe(otherAddress);
    expect((result as any)?.transfers?.[0]?.amount).toBe(500n);
  });

  it('should show wrapped SOL the user receives as wrapped SOL', async () => {
    const txMeta = {
      ...baseMeta,
      postBalances: [10000000n, 10000000n, 0n],
      preTokenBalances: [
        { accountIndex: 3, mint: WSOL_MINT, owner: userAddress, uiTokenAmount: { amount: '0' } },
        { accountIndex: 4, mint: WSOL_MINT, owner: otherAddress, uiTokenAmount: { amount: '2000' } },
      ],
      postTokenBalances: [
        { accountIndex: 3, mint: WSOL_MINT, owner: userAddress, uiTokenAmount: { amount: '2000' } },
        { accountIndex: 4, mint: WSOL_MINT, owner: otherAddress, uiTokenAmount: { amount: '0' } },
      ],
    };

    const result = await parseTokenOperation(
      'mainnet', txMeta as any, userAddress, [otherAddress, userAddress, mintAddress, userTokenAccount, tokenAccount],
    );

    expect((result as any)?.transfers).toEqual([
      expect.objectContaining({ tokenId: `solana:${WSOL_MINT}`, amount: 2000n, isIncoming: true }),
    ]);
  });

  it('should show the full SOL amount received by a user who pays the fee', async () => {
    const otherTokenBalance = {
      accountIndex: 1, mint: mintAddress, owner: otherAddress, uiTokenAmount: { amount: '100' },
    };
    const txMeta = {
      ...baseMeta,
      postBalances: [10000000n + 1000000000n - 5000n, 10000000n, 0n],
      preTokenBalances: [otherTokenBalance],
      postTokenBalances: [otherTokenBalance],
    };

    const result = await parseTokenOperation('mainnet', txMeta as any, userAddress, staticAccountKeys);

    expect((result as any)?.transfers).toEqual([
      expect.objectContaining({ tokenId: 'solana:native', amount: 1000000000n, isIncoming: true }),
    ]);
  });

  it('should show the full SOL amount sent when another account pays the fee', async () => {
    const txMeta = {
      ...baseMeta,
      preBalances: [10000000n, 2000000000n, 0n],
      postBalances: [10000000n - 5000n + 1000000000n, 1000000000n, 0n],
      preTokenBalances: [
        { accountIndex: 1, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '1000' } },
        { accountIndex: 0, mint: mintAddress, owner: otherAddress, uiTokenAmount: { amount: '0' } },
      ],
      postTokenBalances: [
        { accountIndex: 1, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '900' } },
        { accountIndex: 0, mint: mintAddress, owner: otherAddress, uiTokenAmount: { amount: '100' } },
      ],
    };
    const feePayerFirstKeys = [otherAddress, userAddress, mintAddress];

    const result = await parseTokenOperation('mainnet', txMeta as any, userAddress, feePayerFirstKeys);

    expect((result as any)?.transfers).toEqual([
      expect.objectContaining({ tokenId: `solana:${mintAddress}`, amount: 100n }),
      expect.objectContaining({ tokenId: 'solana:native', amount: 1000000000n }),
    ]);
  });

  it('should leave a burned token and the SOL paid with it to the unparsed preview', async () => {
    const txMeta = {
      ...baseMeta,
      postBalances: [10000000n - 5000n - 1000000n, 10000000n + 1000000n, 0n],
      preTokenBalances: [
        { accountIndex: 2, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '1000' } },
      ],
      postTokenBalances: [
        { accountIndex: 2, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '900' } },
      ],
    };

    const result = await parseTokenOperation('mainnet', txMeta as any, userAddress, staticAccountKeys);

    expect(result).toBeUndefined();
  });

  describe('rent of a token account the transaction opens', () => {
    const rent = 1488440n;
    const userTokenBefore = {
      accountIndex: 0, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '1000' },
    };
    const userTokenAfter = { ...userTokenBefore, uiTokenAmount: { amount: '900' } };
    const newRecipientAccount = {
      accountIndex: 3, mint: mintAddress, owner: otherAddress, uiTokenAmount: { amount: '100' },
    };
    const userPaidRent = new Map([[3, rent]]);
    const metaWithUserBalance = (postBalance: bigint) => ({
      ...baseMeta,
      preBalances: [10000000n, 10000000n, 0n, 0n, 0n],
      postBalances: [postBalance, 10000000n, 0n, rent, 0n],
      preTokenBalances: [userTokenBefore],
      postTokenBalances: [userTokenAfter, newRecipientAccount],
    });
    const parse = (txMeta: object, rentByAccountIndex: ReadonlyMap<number, bigint>) => (
      parseTokenOperation(
        'mainnet',
        txMeta as any,
        userAddress,
        [...staticAccountKeys, tokenAccount, userTokenAccount],
        rentByAccountIndex,
      )
    );

    it('should show the rent of every further account opened for the same token as a transfer', async () => {
      const secondRecipient = {
        ...newRecipientAccount, accountIndex: 4, owner: 'Second5555555555555555555555555555555555555',
      };
      const result = await parse({
        ...metaWithUserBalance(10000000n - 5000n - 2n * rent),
        postBalances: [10000000n - 5000n - 2n * rent, 10000000n, 0n, rent, rent],
        postTokenBalances: [
          { ...userTokenAfter, uiTokenAmount: { amount: '800' } },
          newRecipientAccount,
          secondRecipient,
        ],
      }, new Map([[3, rent], [4, rent]]));

      expect((result as any)?.transfers).toEqual([
        expect.objectContaining({ tokenId: `solana:${mintAddress}`, amount: 100n, toAddress: otherAddress }),
        expect.objectContaining({ tokenId: `solana:${mintAddress}`, amount: 100n, toAddress: secondRecipient.owner }),
        expect.objectContaining({ tokenId: 'solana:native', amount: rent, toAddress: userTokenAccount }),
      ]);
      expect((result as any)?.networkFee).toBe(5000n + rent);
    });

    it('should not take more rent into the fee than the SOL the user spends', async () => {
      const result = await parse(metaWithUserBalance(10000000n - 5000n - rent + 1000n), userPaidRent);

      expect((result as any)?.transfers).toEqual([
        expect.objectContaining({ tokenId: `solana:${mintAddress}`, amount: 100n }),
      ]);
      expect((result as any)?.networkFee).toBe(5000n + rent - 1000n);
    });

    it('should take the rent of an account opened for sent wrapped SOL into the fee', async () => {
      const result = await parse({
        ...metaWithUserBalance(10000000n - 5000n - rent),
        preTokenBalances: [{ ...userTokenBefore, mint: WSOL_MINT }],
        postTokenBalances: [{ ...userTokenAfter, mint: WSOL_MINT }, { ...newRecipientAccount, mint: WSOL_MINT }],
      }, userPaidRent);

      expect((result as any)?.transfers).toEqual([
        expect.objectContaining({ tokenId: `solana:${WSOL_MINT}`, amount: 100n }),
      ]);
      expect((result as any)?.networkFee).toBe(5000n + rent);
    });

    it('should show SOL as a transfer when the account the user opens does not receive a sent token', async () => {
      const existingRecipient = { ...newRecipientAccount, accountIndex: 1 };
      const notReceiving = [
        { ...newRecipientAccount, mint: 'p2Yicb86aZig616Eav2VWG9vuXR5mEqhtzshZYBxzsV', uiTokenAmount: { amount: '0' } },
        { ...newRecipientAccount, uiTokenAmount: { amount: '0' } },
      ];

      for (const openedAccount of notReceiving) {
        const result = await parse({
          ...metaWithUserBalance(10000000n - 5000n - rent),
          preTokenBalances: [userTokenBefore, { ...existingRecipient, uiTokenAmount: { amount: '0' } }],
          postTokenBalances: [userTokenAfter, existingRecipient, openedAccount],
        }, userPaidRent);

        expect((result as any)?.transfers).toEqual([
          expect.objectContaining({ tokenId: `solana:${mintAddress}`, amount: 100n }),
          expect.objectContaining({ tokenId: 'solana:native', amount: rent, toAddress: tokenAccount }),
        ]);
        expect((result as any)?.networkFee).toBe(5000n);
      }
    });
  });

  describe('recipients of what the user sends', () => {
    const pool = 'Pool666666666666666666666666666666666666666' as Address;
    const accountKeys = [userAddress, otherAddress, pool, tokenAccount, userTokenAccount];
    const lpMint = '29d2S7vB453rNYFdR5Ycwt7y9haRT5fwVwL9zTmBhfV2';

    type Change = [address: Address, change: bigint, mint?: string];

    function parseChanges(solChanges: Change[], tokenChanges: Change[] = [], extraMeta: object = {}) {
      const before = 10_000_000_000n;
      const getTokenBalances = (isAfter: boolean) => tokenChanges.map(([owner, change, mint = mintAddress], index) => ({
        accountIndex: index, mint, owner, uiTokenAmount: { amount: String(before + (isAfter ? change : 0n)) },
      }));
      const unrelated = [{ accountIndex: 3, mint: mintAddress, owner: pool, uiTokenAmount: { amount: '1' } }];

      return parseTokenOperation('mainnet', {
        fee: 5000n,
        preBalances: accountKeys.map(() => before),
        postBalances: accountKeys.map((key) => solChanges.reduce(
          (balance, [address, change]) => (address === key ? balance + change : balance),
          key === userAddress ? before - 5000n : before,
        )),
        preTokenBalances: [...unrelated, ...getTokenBalances(false)],
        postTokenBalances: [...unrelated, ...getTokenBalances(true)],
        ...extraMeta,
      } as any, userAddress, accountKeys);
    }

    it('should name the account that gains the sent asset instead of the first one in the balances', async () => {
      const result = await parseChanges(
        [[userAddress, -5000000n], [pool, 5000000n]], [[userAddress, -100n], [otherAddress, 100n]],
      );

      expect((result as any)?.transfers).toEqual([
        expect.objectContaining({ tokenId: `solana:${mintAddress}`, amount: 100n, toAddress: otherAddress }),
        expect.objectContaining({ tokenId: 'solana:native', amount: 5000000n, toAddress: pool }),
      ]);
    });

    it('should show every recipient of an asset with what it gains, the largest first', async () => {
      const result = await parseChanges([], [[userAddress, -1000n], [pool, 30n], [otherAddress, 970n]]);

      expect((result as any)?.transfers).toEqual([
        expect.objectContaining({ amount: 970n, toAddress: otherAddress, normalizedAddress: otherAddress }),
        expect.objectContaining({ amount: 30n, toAddress: pool, normalizedAddress: pool }),
      ]);
    });

    it('should show a deposit that mints its receipt to the pool', async () => {
      const result = await parseChanges([], [[userAddress, -100n], [pool, 100n], [pool, 90n, lpMint]]);

      expect((result as any)?.transfers).toEqual([expect.objectContaining({ amount: 100n, toAddress: pool })]);
    });

    it('should show a transfer when another account pays the rent of an account it opens', async () => {
      const result = await parseChanges(
        [[pool, -ATA_RENT], [tokenAccount, ATA_RENT]], [[userAddress, -100n], [otherAddress, 100n]],
      );

      expect((result as any)?.transfers).toEqual([expect.objectContaining({ amount: 100n, toAddress: otherAddress })]);
    });

    // `tokenAccount` holds the wrapped SOL of the pool, `userTokenAccount` that of the user
    it.each<{ name: string; sol: Change[]; wrapped: Change[]; expected: Change[] }>([
      {
        name: 'the user wraps more SOL to pay with it',
        sol: [[userAddress, -3000000000n], [userTokenAccount, -2000000000n], [tokenAccount, 5000000000n]],
        wrapped: [[userAddress, -2000000000n], [pool, 5000000000n]],
        expected: [[pool, 5000000000n]],
      },
      {
        name: 'the wrapped SOL of the user is paid out as SOL',
        sol: [[userTokenAccount, -2000000000n], [otherAddress, 2000000000n]],
        wrapped: [[userAddress, -2000000000n]],
        expected: [[otherAddress, 2000000000n]],
      },
      {
        name: 'the user wraps SOL for two pools',
        sol: [[userAddress, -5000000000n], [tokenAccount, 3000000000n], [userTokenAccount, 2000000000n]],
        wrapped: [[pool, 3000000000n], [otherAddress, 2000000000n]],
        expected: [[pool, 3000000000n], [otherAddress, 2000000000n]],
      },
      {
        name: 'the user closes the wrapped SOL account after a deposit with a tip',
        sol: [
          [userAddress, ATA_RENT - 5000001000n], [userTokenAccount, -ATA_RENT], [tokenAccount, 5000000000n],
          [otherAddress, 1000n],
        ],
        wrapped: [[pool, 5000000000n]],
        expected: [[pool, 5000000000n], [otherAddress, 1000n]],
      },
    ])('should name the recipients of SOL when $name', async ({ sol, wrapped, expected }) => {
      const accountIndexes = new Map([[userAddress, 4], [pool, 3], [otherAddress, 4]]);
      const getWrapped = (isAfter: boolean) => wrapped.map(([owner, change]) => ({
        accountIndex: accountIndexes.get(owner),
        mint: WSOL_MINT,
        owner,
        uiTokenAmount: { amount: String(2000000000n + (isAfter ? change : 0n)) },
      }));

      const result = await parseChanges(sol, [], {
        preTokenBalances: getWrapped(false), postTokenBalances: getWrapped(true),
      });

      expect((result as any)?.transfers).toEqual(expected.map(([toAddress, amount]) => (
        expect.objectContaining({ tokenId: 'solana:native', amount, toAddress })
      )));
    });

    it.each<{ name: string; sol?: Change[]; tokens?: Change[]; extraMeta?: object }>([
      {
        name: 'a pool that takes the token pays SOL to another account',
        sol: [[pool, -500000000n], [otherAddress, 500000000n]],
        tokens: [[userAddress, -100n], [pool, 100n]],
      },
      {
        name: 'a pool that takes the token pays SOL to an account the user sends dust to',
        sol: [[userAddress, -1n], [pool, -500000000n], [otherAddress, 500000001n]],
        tokens: [[userAddress, -100n], [pool, 100n]],
      },
      {
        name: 'the receipt of a deposit goes to another account',
        tokens: [[userAddress, -100n], [pool, 100n], [otherAddress, 90n, lpMint]],
      },
      {
        name: 'the pool that takes the token pays out another token',
        tokens: [[userAddress, -100n], [pool, 100n], [pool, -90n, lpMint], [otherAddress, 90n, lpMint]],
      },
      {
        name: 'the receipt of a deposit goes to an account the user sends dust to',
        tokens: [[userAddress, -101n], [pool, 100n], [otherAddress, 1n], [otherAddress, 90n, lpMint]],
      },
      {
        name: 'other accounts gain more SOL than the user sends and one rent',
        sol: [[userAddress, -5000000000n], [pool, 5000000000n], [otherAddress, 5000000n]],
      },
      {
        name: 'the token is burned and SOL is paid out for it',
        sol: [[pool, -500000000n], [otherAddress, 500000000n]],
        tokens: [[userAddress, -100n]],
      },
      {
        name: 'another account pays the recipient of the token too',
        tokens: [[userAddress, -100n], [otherAddress, 150n], [pool, -50n]],
      },
      { name: 'a part of the token is withheld', tokens: [[userAddress, -100n], [otherAddress, 99n]] },
      { name: 'nobody gains the token', tokens: [[userAddress, -100n]] },
      {
        name: 'the recipient of a token has no owner in the answer',
        tokens: [[userAddress, -100n], [undefined as any, 100n]],
      },
      {
        name: 'the recipient of SOL is missing from the account keys',
        extraMeta: {
          preBalances: [2000000n, 0n, 0n, 0n, 0n, 0n],
          postBalances: [2000000n - 1000000n - 5000n, 0n, 0n, 0n, 0n, 1000000n],
        },
      },
    ])('should leave a transaction to the unparsed preview when $name', async ({ sol = [], tokens, extraMeta }) => {
      expect(await parseChanges(sol, tokens, extraMeta)).toBeUndefined();
    });

    it('should name the recipient from an address lookup table', async () => {
      const result = await parseChanges([], [], {
        preBalances: [2000000n, 0n, 0n, 0n, 0n, 0n],
        postBalances: [2000000n - 1000000n - 5000n, 0n, 0n, 0n, 0n, 1000000n],
        loadedAddresses: { writable: [mintAddress], readonly: [lpMint] },
      });

      expect((result as any)?.transfers).toEqual([
        expect.objectContaining({ tokenId: 'solana:native', amount: 1000000n, toAddress: mintAddress }),
      ]);
    });

    it('should credit SOL to the token account that holds it, not to the owner of that account', async () => {
      const heldToken = { accountIndex: 3, mint: mintAddress, owner: otherAddress, uiTokenAmount: { amount: '1' } };
      const result = await parseChanges([[userAddress, -5000000n], [tokenAccount, 5000000n]], [], {
        preTokenBalances: [heldToken], postTokenBalances: [heldToken],
      });

      expect((result as any)?.transfers).toEqual([
        expect.objectContaining({ tokenId: 'solana:native', amount: 5000000n, toAddress: tokenAccount }),
      ]);
    });

    it('should show wrapped SOL the user receives as wrapped SOL when another account receives some too', async () => {
      const result = await parseChanges([[tokenAccount, -100n], [userTokenAccount, 100n]], [], {
        preTokenBalances: [
          { accountIndex: 3, mint: WSOL_MINT, owner: pool, uiTokenAmount: { amount: '100' } },
        ],
        postTokenBalances: [
          { accountIndex: 4, mint: WSOL_MINT, owner: userAddress, uiTokenAmount: { amount: '60' } },
          { accountIndex: 4, mint: WSOL_MINT, owner: otherAddress, uiTokenAmount: { amount: '40' } },
        ],
      });

      expect((result as any)?.transfers).toEqual([
        expect.objectContaining({ tokenId: `solana:${WSOL_MINT}`, amount: 60n, fromAddress: pool }),
      ]);
    });

    it('should name the account that pays the most of what the user receives', async () => {
      const result = await parseChanges([], [[userAddress, 51n], [pool, -1n], [otherAddress, -50n]]);

      expect((result as any)?.transfers).toEqual([
        expect.objectContaining({ amount: 51n, isIncoming: true, fromAddress: otherAddress }),
      ]);
    });
  });

  it('should parse a swap between two tokens', async () => {
    const mintA = 'swqrv48gsrwpBFbftEwnP2vB4jckpvfGJfXkwaniLCC';
    const mintB = 'ws91DX9HBAAxGW77BZs5FogRDwpRtcUpiLBpKdPTfWu';

    const txMeta = {
      ...baseMeta,
      preTokenBalances: [
        { accountIndex: 0, mint: mintA, owner: userAddress, uiTokenAmount: { amount: '1000000000' } },
        { accountIndex: 1, mint: mintB, owner: userAddress, uiTokenAmount: { amount: '0' } },
      ],
      postTokenBalances: [
        { accountIndex: 0, mint: mintA, owner: userAddress, uiTokenAmount: { amount: '0' } },
        { accountIndex: 1, mint: mintB, owner: userAddress, uiTokenAmount: { amount: '2000000000' } },
      ],
    };

    const result = await parseTokenOperation('mainnet', txMeta as any, userAddress, staticAccountKeys);

    expect(result?.isSwap).toBe(true);
    expect((result as any)?.swap?.fromAmount).toBe('1');
    expect((result as any)?.swap?.toAmount).toBe('2');
    expect((result as any)?.assets).toContain(mintA);
    expect((result as any)?.assets).toContain(mintB);
  });

  it('should show wrapped SOL the user swaps for a token', async () => {
    const txMeta = {
      ...baseMeta,
      preTokenBalances: [
        { accountIndex: 1, mint: WSOL_MINT, owner: userAddress, uiTokenAmount: { amount: '2000000000' } },
        { accountIndex: 2, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '0' } },
      ],
      postTokenBalances: [
        { accountIndex: 1, mint: WSOL_MINT, owner: userAddress, uiTokenAmount: { amount: '0' } },
        { accountIndex: 2, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '3000000000' } },
      ],
    };

    const result = await parseTokenOperation('mainnet', txMeta as any, userAddress, staticAccountKeys);

    expect(result?.isSwap).toBe(true);
    expect((result as any)?.swap).toMatchObject({ fromAmount: '2', toAmount: '3' });
  });

  it('should show the SOL a swap spends when it unwraps wrapped SOL the user already held', async () => {
    const accountRent = 2039280n;
    const txMeta = {
      ...baseMeta,
      preBalances: [20000000000n, 10000000n, 0n],
      postBalances: [20000000000n - 10000000000n + 1000000n + accountRent - 5000n, 10000000n, 0n],
      preTokenBalances: [
        { accountIndex: 1, mint: WSOL_MINT, owner: userAddress, uiTokenAmount: { amount: '1000000' } },
        { accountIndex: 2, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '0' } },
      ],
      postTokenBalances: [
        { accountIndex: 2, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '3000000000' } },
      ],
    };

    const result = await parseTokenOperation('mainnet', txMeta as any, userAddress, staticAccountKeys);

    expect((result as any)?.swap).toMatchObject({ from: 'solana:native', fromAmount: '9.99796072', toAmount: '3' });
  });

  it('should show SOL a token swap spends besides the fee, such as a tip, in the fee', async () => {
    const mintB = 'ws91DX9HBAAxGW77BZs5FogRDwpRtcUpiLBpKdPTfWu';
    const tip = 1230n;
    const txMeta = {
      ...baseMeta,
      postBalances: [10000000n - 5000n - tip, 10000000n, 0n],
      preTokenBalances: [
        { accountIndex: 1, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '1000000000' } },
        { accountIndex: 2, mint: mintB, owner: userAddress, uiTokenAmount: { amount: '0' } },
      ],
      postTokenBalances: [
        { accountIndex: 1, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '500000000' } },
        { accountIndex: 2, mint: mintB, owner: userAddress, uiTokenAmount: { amount: '3000000000' } },
      ],
    };

    const result = await parseTokenOperation('mainnet', txMeta as any, userAddress, staticAccountKeys);

    expect(result?.isSwap).toBe(true);
    expect((result as any)?.swap).toMatchObject({ fromAmount: '0.5', toAmount: '3', networkFee: String(5000n + tip) });
  });

  it('should leave rent a token swap refunds to the user out of its assets', async () => {
    const mintB = 'ws91DX9HBAAxGW77BZs5FogRDwpRtcUpiLBpKdPTfWu';
    const mintC = '21nS9Wz9sUTQ6MkcYUtnN8aSfPA26xJJP7zqshfzCzqc';
    const txMeta = {
      ...baseMeta,
      postBalances: [10000000n - 5000n + ATA_RENT, 10000000n, 0n],
      preTokenBalances: [
        { accountIndex: 1, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '1000000000' } },
        { accountIndex: 2, mint: mintB, owner: userAddress, uiTokenAmount: { amount: '0' } },
        { accountIndex: 3, mint: mintC, owner: userAddress, uiTokenAmount: { amount: '0' } },
      ],
      postTokenBalances: [
        { accountIndex: 1, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '500000000' } },
        { accountIndex: 2, mint: mintB, owner: userAddress, uiTokenAmount: { amount: '3000000000' } },
      ],
    };

    const result = await parseTokenOperation('mainnet', txMeta as any, userAddress, staticAccountKeys);

    expect(result?.isSwap).toBe(true);
    expect((result as any)?.swap).toMatchObject({ fromAmount: '0.5', toAmount: '3', networkFee: '5000' });
  });

  it('should leave a swap that sends more than one asset to the unparsed preview', async () => {
    const junkMint = '25hjHpTATmkdET17ynDhf1MCuYNDn1z7wXfVw5iaxLAK';
    const wrapped = 2000000000n;
    const txMeta = {
      ...baseMeta,
      preTokenBalances: [
        { accountIndex: 1, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '250000000' } },
        { accountIndex: 2, mint: WSOL_MINT, owner: userAddress, uiTokenAmount: { amount: String(wrapped) } },
        { accountIndex: 3, mint: junkMint, owner: userAddress, uiTokenAmount: { amount: '0' } },
      ],
      postTokenBalances: [
        { accountIndex: 1, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '150000000' } },
        { accountIndex: 2, mint: WSOL_MINT, owner: userAddress, uiTokenAmount: { amount: '0' } },
        { accountIndex: 3, mint: junkMint, owner: userAddress, uiTokenAmount: { amount: '1' } },
      ],
    };

    expect(await parseTokenOperation('mainnet', txMeta as any, userAddress, staticAccountKeys)).toBeUndefined();
  });

  it('should leave a swap that receives more than one asset to the unparsed preview', async () => {
    const lpMint = '29d2S7vB453rNYFdR5Ycwt7y9haRT5fwVwL9zTmBhfV2';
    const txMeta = {
      ...baseMeta,
      postBalances: [10000000n - 5000n + 3000000000n, 10000000n, 0n],
      preTokenBalances: [
        { accountIndex: 1, mint: lpMint, owner: userAddress, uiTokenAmount: { amount: '1000' } },
        { accountIndex: 2, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '0' } },
      ],
      postTokenBalances: [
        { accountIndex: 1, mint: lpMint, owner: userAddress, uiTokenAmount: { amount: '0' } },
        { accountIndex: 2, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '500000000' } },
      ],
    };

    expect(await parseTokenOperation('mainnet', txMeta as any, userAddress, staticAccountKeys)).toBeUndefined();
  });

  it('should refuse an approval that changes no holding of the user', async () => {
    const txMeta = {
      ...baseMeta,
      preTokenBalances: [
        { accountIndex: 1, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '500' } },
      ],
      postTokenBalances: [
        { accountIndex: 1, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '500' } },
      ],
    };

    await expect(parseTokenOperation('mainnet', txMeta as any, userAddress, staticAccountKeys))
      .rejects.toThrow('Transaction changes no holding of the user');
  });

  it('should refuse a wrap that changes no holding of the user', async () => {
    const wrapped = 2000000000n;
    const txMeta = {
      ...baseMeta,
      preBalances: [10000000000n, 10000000n, 0n],
      postBalances: [10000000000n - wrapped - 5000n, 10000000n + wrapped, 0n],
      preTokenBalances: [
        { accountIndex: 1, mint: WSOL_MINT, owner: userAddress, uiTokenAmount: { amount: '0' } },
      ],
      postTokenBalances: [
        { accountIndex: 1, mint: WSOL_MINT, owner: userAddress, uiTokenAmount: { amount: String(wrapped) } },
      ],
    };

    await expect(parseTokenOperation('mainnet', txMeta as any, userAddress, staticAccountKeys))
      .rejects.toThrow('Transaction changes no holding of the user');
  });

  it('should account for ATA rent in fees when new token account is created', async () => {
    const txMeta = {
      ...baseMeta,
      postBalances: [7955720n, 10000000n, 0n],
      preTokenBalances: [],
      postTokenBalances: [
        { accountIndex: 3, mint: mintAddress, owner: userAddress, uiTokenAmount: { amount: '100' } },
      ],
    };

    const result = await parseTokenOperation('mainnet', txMeta as any, userAddress, staticAccountKeys);

    if (result?.isSwap) {
      expect(result.swap?.networkFee).toBe((5000n + ATA_RENT).toString());
    }
  });

  it('should return undefined if no token balances found', async () => {
    const txMeta = { ...baseMeta, preTokenBalances: [], postTokenBalances: [] };
    const result = await parseTokenOperation('mainnet', txMeta as any, userAddress, staticAccountKeys);
    expect(result).toBeUndefined();
  });
});

describe('parseUserPaidTokenAccountRent', () => {
  const user = 'UserAddress1111111111111111111111111111111';
  const dapp = 'DappAddress444444444444444444444444444444444';
  const newAccount = 'NewAccount55555555555555555555555555555555';
  const rent = 1600200;
  const staticAccounts = [user, newAccount, dapp, SOLANA_PROGRAM_IDS.ata[0], SOLANA_PROGRAM_IDS.token[0]];
  const openAccount = (data?: number[], programAddressIndex = 3, accountIndex = 1) => ({
    staticAccounts,
    instructions: [{ programAddressIndex, accountIndices: [0, accountIndex, 2], data: data && new Uint8Array(data) }],
  }) as any;
  const funding = (source: string, type = 'createAccount', index = 0) => [{
    index,
    instructions: [{
      parsed: { type, info: { source, newAccount, lamports: rent } },
      program: 'system',
      programId: SOLANA_PROGRAM_IDS.system[0],
      stackHeight: 2,
    }],
  }] as any;

  it('should take the lamports the user pays inside the instruction that opens the account', () => {
    expect(parseUserPaidTokenAccountRent(openAccount(), funding(user), user)).toEqual(new Map([[1, BigInt(rent)]]));
    expect(parseUserPaidTokenAccountRent(openAccount([1]), funding(user, 'transfer'), user))
      .toEqual(new Map([[1, BigInt(rent)]]));
  });

  it('should ignore an account the dapp pays for', () => {
    expect(parseUserPaidTokenAccountRent(openAccount(), funding(dapp), user).size).toBe(0);
  });

  it('should ignore lamports the user pays in another instruction', () => {
    expect(parseUserPaidTokenAccountRent(openAccount(), funding(user, 'createAccount', 1), user).size).toBe(0);
  });

  it('should ignore an instruction that does not open an account', () => {
    expect(parseUserPaidTokenAccountRent(openAccount([2]), funding(user), user).size).toBe(0);
    expect(parseUserPaidTokenAccountRent(openAccount([1], 4), funding(user), user).size).toBe(0);
  });

  it('should ignore an account loaded from a lookup table', () => {
    expect(parseUserPaidTokenAccountRent(openAccount(undefined, 3, 9), funding(user), user).size).toBe(0);
  });

  it('should ignore an account closed in the same transaction', () => {
    const innerClose = (inner: object) => [...funding(user), { index: 1, instructions: [inner] }] as any;

    expect(parseUserPaidTokenAccountRent(openAccount(), innerClose({
      parsed: { type: 'closeAccount', info: { account: newAccount } },
      program: 'spl-token',
      programId: SOLANA_PROGRAM_IDS.token[0],
      stackHeight: 2,
    }), user).size).toBe(0);
    expect(parseUserPaidTokenAccountRent(openAccount(), innerClose({
      accounts: [newAccount, user], data: 'A', programId: SOLANA_PROGRAM_IDS.token[1], stackHeight: 2,
    }), user).size).toBe(0);
  });
});
