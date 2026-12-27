import type { Address } from '@solana/kit';
import {
  getAddressDecoder,
  getAddressEncoder,
  getBase58Encoder,
  getProgramDerivedAddress,
  getU64Decoder,
  getU64Encoder,
} from '@solana/kit';

import type { SolanaNftMove, SolanaParsedInstruction, SolanaParsedTransaction } from '../types';

import { SOLANA_PROGRAM_IDS } from '../constants';

const CORE_PROGRAM_ID = SOLANA_PROGRAM_IDS.nft[1];
const BUBBLEGUM_PROGRAM_ID = SOLANA_PROGRAM_IDS.nft[2];
const NOOP_PROGRAM_IDS = [
  'noopb9bkMVfRPU8AsbpTUg8AQkHtKwMYZiFUjNRtMmV',
  'mnoopTCrg4p8ry25e4bcWA9XZjbNjMTfgYVGGEdRsf3', // Bubblegum v2
];

// Bubblegum logs a leaf through the noop program as account compression application data: the event tags,
// the length of the data and then a leaf schema event, where the asset and its owner follow three tag bytes
const APPLICATION_DATA_TAGS = [1, 0];
const LEAF_SCHEMA_EVENT_OFFSET = 6;
const LEAF_SCHEMA_EVENT_TAG = 1;
const LEAF_ASSET_OFFSET = 9;
const LEAF_OWNER_OFFSET = 41;
const ADDRESS_LENGTH = 32;

const DISCRIMINATOR_LENGTH = 8;
// The account that owned a leaf before a Bubblegum transfer, by the discriminator of the instruction
const PREVIOUS_OWNER_INDEX_BY_TRANSFER: Record<string, number> = {
  '163,52,200,231,140,3,69,186': 1, // `transfer`
  '119,40,6,235,234,221,248,49': 3, // `transfer_v2`
};
const BUBBLEGUM_MINT_DISCRIMINATORS = [
  '145,98,192,118,184,147,118,104', // `mint_v1`
  '153,18,178,47,197,158,86,15', // `mint_to_collection_v1`
  '120,121,23,146,173,110,199,205', // `mint_v2`
];
// `burn` logs no leaf, so its asset is derived from the tree and the nonce of the leaf
const BUBBLEGUM_BURN_DISCRIMINATOR = '116,110,29,56,107,219,42,93';
const BURN_NONCE_OFFSET = 104;
const BURN_OWNER_INDEX = 1;
const BURN_TREE_INDEX = 3;

const CORE_BURN_V1 = 12;
const CORE_TRANSFER_V1 = 14;

/**
 * Finds the NFTs a transaction moves: compressed NFTs by the leaves Bubblegum logs, MPL Core assets by their
 * instructions and SPL NFTs by their token transfers. A failed transaction moves nothing.
 */
export async function getNftMoves(tx: Omit<SolanaParsedTransaction, 'nftMoves'>): Promise<SolanaNftMove[]> {
  if (tx.transactionStatus === 'ERROR') {
    return [];
  }

  const instructionMoves = await Promise.all(
    tx.instructions.map((_, index) => decodeInstructionMove(tx.instructions, index)),
  );
  const transferMoves = tx.tokenTransfers
    .filter(getIsNftTransfer)
    .map(({ mint, fromUserAccount, toUserAccount }) => ({
      address: mint,
      fromAddress: fromUserAccount ?? undefined,
      toAddress: toUserAccount ?? undefined,
    }));

  return [...instructionMoves.filter((move) => move !== undefined), ...transferMoves];
}

/**
 * Parsed Events gives every token without decimals an unknown standard, NFTs and fungible tokens alike, so an NFT is
 * told apart by the single unit it moves
 */
export function getIsNftTransfer(
  { tokenStandard, decimals, rawTokenAmount }: SolanaParsedTransaction['tokenTransfers'][number],
) {
  return tokenStandard !== 'Fungible' && decimals === 0 && rawTokenAmount === 1;
}

async function decodeInstructionMove(
  instructions: SolanaParsedInstruction[],
  index: number,
): Promise<SolanaNftMove | undefined> {
  const instruction = instructions[index];
  const { programId } = instruction;

  if (NOOP_PROGRAM_IDS.includes(programId)) {
    return decodeLeafMove(instructions, index);
  }

  if (programId === BUBBLEGUM_PROGRAM_ID && getDiscriminator(instruction) === BUBBLEGUM_BURN_DISCRIMINATOR) {
    return decodeBubblegumBurn(instruction);
  }

  if (programId === CORE_PROGRAM_ID) {
    return decodeCoreMove(instruction);
  }

  return undefined;
}

function decodeLeafMove(instructions: SolanaParsedInstruction[], index: number): SolanaNftMove | undefined {
  const data = getBase58Encoder().encode(instructions[index].rawData);
  const isLeafSchemaEvent = data.length >= LEAF_OWNER_OFFSET + ADDRESS_LENGTH
    && APPLICATION_DATA_TAGS.every((tag, tagIndex) => data[tagIndex] === tag)
    && data[LEAF_SCHEMA_EVENT_OFFSET] === LEAF_SCHEMA_EVENT_TAG;
  const emitter = findBubblegumCaller(instructions, index);
  if (!isLeafSchemaEvent || !emitter) {
    return undefined;
  }

  const address = getAddressDecoder().decode(data, LEAF_ASSET_OFFSET);
  const toAddress = getAddressDecoder().decode(data, LEAF_OWNER_OFFSET);
  const discriminator = getDiscriminator(emitter);
  if (BUBBLEGUM_MINT_DISCRIMINATORS.includes(discriminator)) {
    return { address, toAddress };
  }

  // Other instructions that log a leaf, such as delegation or metadata updates, keep its owner
  const previousOwnerIndex = PREVIOUS_OWNER_INDEX_BY_TRANSFER[discriminator];
  return previousOwnerIndex !== undefined
    ? { address, fromAddress: emitter.rawAccounts[previousOwnerIndex], toAddress }
    : undefined;
}

/** The noop program is called by the Bubblegum instruction that last ran within the same top-level instruction */
function findBubblegumCaller(instructions: SolanaParsedInstruction[], index: number) {
  const { instructionIndex } = instructions[index];

  for (let i = index - 1; i >= 0 && instructions[i].instructionIndex === instructionIndex; i--) {
    if (instructions[i].programId === BUBBLEGUM_PROGRAM_ID) {
      return instructions[i];
    }
  }

  return undefined;
}

async function decodeBubblegumBurn(instruction: SolanaParsedInstruction): Promise<SolanaNftMove> {
  const nonce = getU64Decoder().decode(getBase58Encoder().encode(instruction.rawData), BURN_NONCE_OFFSET);
  const [address] = await getProgramDerivedAddress({
    programAddress: BUBBLEGUM_PROGRAM_ID as Address,
    seeds: [
      'asset',
      getAddressEncoder().encode(instruction.rawAccounts[BURN_TREE_INDEX] as Address),
      getU64Encoder().encode(nonce),
    ],
  });

  return { address, fromAddress: instruction.rawAccounts[BURN_OWNER_INDEX] };
}

function decodeCoreMove(instruction: SolanaParsedInstruction): SolanaNftMove | undefined {
  const [kind] = getBase58Encoder().encode(instruction.rawData);
  if (kind !== CORE_TRANSFER_V1 && kind !== CORE_BURN_V1) {
    return undefined;
  }

  const [address, , payer, authority, newOwner] = instruction.rawAccounts;

  return {
    address,
    // The program itself stands in for an optional account that is not passed
    fromAddress: authority === CORE_PROGRAM_ID ? payer : authority,
    toAddress: kind === CORE_TRANSFER_V1 ? newOwner : undefined,
  };
}

function getDiscriminator(instruction: SolanaParsedInstruction) {
  return getBase58Encoder().encode(instruction.rawData).slice(0, DISCRIMINATOR_LENGTH).join(',');
}
