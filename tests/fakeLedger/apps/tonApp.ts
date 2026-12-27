import type { Builder, Cell } from '@ton/core';
import { Address, beginCell, BitReader, BitString } from '@ton/core';
import { sha256_sync, sign } from '@ton/crypto';
import { WalletContractV4 } from '@ton/ton';
import { KNOWN_JETTONS } from '@ton-community/ton-ledger';

import type { FakeLedgerApp, FakeLedgerContext } from '../types';

import { ApduError, readPath, SW_INCORRECT_DATA, SW_INS_NOT_SUPPORTED } from '../apdu';

/*
 * The protocol: https://github.com/LedgerHQ/app-ton/blob/develop/doc/COMMANDS.md and MESSAGES.md. The device builds
 * the wallet's message from the fields it takes, signs its hash, and answers the signature and the hash.
 */

const CLA = 0xe0;
const INS_VERSION = 0x03;
const INS_ADDRESS = 0x05;
const INS_SIGN_TX = 0x06;
const INS_SETTINGS = 0x0a;
const P1_DISPLAY = 0x01;
const P2_FIRST = 0x01;
const P2_MORE = 0x02;
const VERSION = [2, 8, 1];
const SETTINGS_BLIND_SIGNING = 0x01;
const SW_BLIND_SIGNING_DISABLED = 0xbd00;
const DEFAULT_SUBWALLET_ID = 698983191;
const HINT_COMMENT = 0x00;
const HINT_JETTON_TRANSFER = 0x01;
const HINT_NFT_TRANSFER = 0x02;
const HINT_STAKE_DEPOSIT = 0x07;
const JETTON_TRANSFER_OP = 0x0f8a7ea5;
const NFT_TRANSFER_OP = 0x5fcc3d14;
const STAKE_DEPOSIT_OP = 0x47d54391;
/** The flags of a jetton transfer's hint */
const HAS_QUERY_ID = 0x01;
const HAS_KNOWN_JETTON = 0x02;
const MAX_COMMENT_LENGTH = 120;
const MASTERCHAIN_BYTE = 0xff;

type CellRef = { hash: Buffer; depth: number };
type Hint = { type: number; data: Buffer };
type HintReader = ReturnType<typeof createHintReader>;

export function createTonApp(): FakeLedgerApp {
  let signPath: number[] | undefined;
  let signChunks: Buffer[] = [];

  return {
    cla: CLA,
    version: VERSION.join('.'),
    async handle({ ins, p1, p2, data }, context) {
      switch (ins) {
        case INS_VERSION:
          return Buffer.from(VERSION);

        case INS_SETTINGS:
          return Buffer.from([context.isBlindSigningEnabled ? SETTINGS_BLIND_SIGNING : 0]);

        case INS_ADDRESS: {
          const { path } = readPath(data);
          const { publicKey } = await context.keys.getEd25519KeyPair(path);

          if (p1 === P1_DISPLAY) {
            await context.confirm('address', { address: getWalletAddress(publicKey) });
          }

          return publicKey;
        }

        case INS_SIGN_TX: {
          if (p2 & P2_FIRST) {
            signPath = readPath(data).path;
            signChunks = [];
            return Buffer.alloc(0);
          }

          if (!signPath) throw new ApduError(SW_INCORRECT_DATA);
          signChunks.push(data);
          if (p2 & P2_MORE) return Buffer.alloc(0);

          const path = signPath;
          signPath = undefined;
          return signTransaction(path, Buffer.concat(signChunks), context);
        }

        default:
          throw new ApduError(SW_INS_NOT_SUPPORTED);
      }
    },
  };
}

async function signTransaction(path: number[], pkg: Buffer, context: FakeLedgerContext) {
  const transaction = parseTransaction(pkg);
  const hintDetails = transaction.hint && readHint(transaction.hint, transaction.payload!);

  if (transaction.payload && !transaction.hint && !context.isBlindSigningEnabled) {
    throw new ApduError(SW_BLIND_SIGNING_DISABLED);
  }

  await context.confirm('transaction', {
    to: transaction.to.toString({ bounceable: transaction.bounce }),
    amount: transaction.amount.toString(),
    ...hintDetails,
  });

  const { secretKey } = await context.keys.getEd25519KeyPair(path);
  const hash = hashTransfer(transaction);

  return Buffer.concat([Buffer.from([64]), sign(hash, secretKey), Buffer.from([32]), hash]);
}

function parseTransaction(pkg: Buffer) {
  let offset = 0;
  const readUint8 = () => pkg[offset++];
  const readUint16 = () => {
    offset += 2;
    return pkg.readUInt16BE(offset - 2);
  };
  const readUint32 = () => {
    offset += 4;
    return pkg.readUInt32BE(offset - 4);
  };
  const readBytes = (length: number) => {
    offset += length;
    return pkg.subarray(offset - length, offset);
  };
  const readCellRef = (): CellRef | undefined => {
    if (!readUint8()) return undefined;
    const depth = readUint16();
    return { depth, hash: readBytes(32) };
  };

  let subwalletId = DEFAULT_SUBWALLET_ID;
  let shouldIncludeWalletOp = true;

  if (readUint8() === 1) {
    subwalletId = readUint32();
    const flags = readUint8();
    shouldIncludeWalletOp = Boolean(flags & 0x01);

    // The fake doesn't sign extra currencies, which the wallet never sends with Ledger
    if (flags & 0x02) throw new ApduError(SW_INCORRECT_DATA);
  }

  const seqno = readUint32();
  const timeout = readUint32();
  const amountLength = readUint8();
  const amount = amountLength ? BigInt(`0x${readBytes(amountLength).toString('hex')}`) : 0n;
  const workchain = readUint8();
  const to = new Address(workchain === MASTERCHAIN_BYTE ? -1 : workchain, Buffer.from(readBytes(32)));
  const bounce = readUint8() === 1;
  const sendMode = readUint8();
  const stateInit = readCellRef();
  const payload = readCellRef();
  let hint: Hint | undefined;

  if (payload && readUint8() === 1) {
    const type = readUint32();
    hint = { type, data: readBytes(readUint16()) };
  }

  return {
    subwalletId, shouldIncludeWalletOp, seqno, timeout, amount, to, bounce, sendMode, stateInit, payload, hint,
  };
}

/**
 * The app shows a payload only from its hint, which it checks against the payload's hash. The fake rebuilds the hints
 * of a comment, of a jetton or NFT transfer without payloads of its own and of a Tonstakers deposit, and refuses the
 * others instead of signing what it can't check.
 */
function readHint(hint: Hint, payload: CellRef): Record<string, string> {
  const { cell, details } = readHintCell(hint);

  if (!cell.hash().equals(payload.hash)) {
    throw new ApduError(SW_INCORRECT_DATA);
  }

  return details;
}

function readHintCell({ type, data }: Hint): { cell: Cell; details: Record<string, string> } {
  switch (type) {
    case HINT_COMMENT:
      return readComment(data);
    case HINT_JETTON_TRANSFER:
      return readWholeHint(data, readJettonTransfer);
    case HINT_NFT_TRANSFER:
      return readWholeHint(data, readNftTransfer);
    case HINT_STAKE_DEPOSIT:
      return readWholeHint(data, readStakeDeposit);
    default:
      throw new ApduError(SW_INCORRECT_DATA);
  }
}

/** Refuses a hint that is too short, malformed or has bytes after its last field */
function readWholeHint<T>(data: Buffer, read: (reader: HintReader) => T) {
  const reader = createHintReader(data);

  try {
    const result = read(reader);
    if (reader.getIsConsumed()) return result;
  } catch {
    // Refused below
  }

  throw new ApduError(SW_INCORRECT_DATA);
}

function readComment(data: Buffer) {
  const isPrintable = data.every((byte) => byte >= 0x20 && byte < 0x7f);

  if (data.length > MAX_COMMENT_LENGTH || !isPrintable) {
    throw new ApduError(SW_INCORRECT_DATA);
  }

  return {
    cell: beginCell().storeUint(0, 32).storeBuffer(data).endCell(),
    details: { comment: data.toString('ascii') },
  };
}

function readJettonTransfer(reader: HintReader) {
  const flags = reader.loadUint8();
  const queryId = flags & HAS_QUERY_ID ? reader.loadUint64() : 0n;
  // The hint names a jetton by its index in the list that the app and its client share, then its workchain
  const jetton = flags & HAS_KNOWN_JETTON ? KNOWN_JETTONS[reader.loadUint16()] : undefined;
  if (flags & HAS_KNOWN_JETTON) {
    if (!jetton) throw new ApduError(SW_INCORRECT_DATA);
    reader.loadUint8();
  }
  const amount = reader.loadCoins();
  const destination = reader.loadAddress();
  const responseDestination = reader.loadAddress();
  const forwardAmount = reader.loadForwardAmount();

  return {
    cell: beginCell()
      .storeUint(JETTON_TRANSFER_OP, 32)
      .storeUint(queryId, 64)
      .storeCoins(amount)
      .storeAddress(destination)
      .storeAddress(responseDestination)
      .storeBit(false)
      .storeCoins(forwardAmount)
      .storeBit(false)
      .endCell(),
    details: {
      ...(jetton && { jetton: jetton.symbol }),
      jettonAmount: amount.toString(),
      recipient: destination.toString({ bounceable: false }),
    },
  };
}

function readNftTransfer(reader: HintReader) {
  const queryId = reader.loadUint8() ? reader.loadUint64() : 0n;
  const newOwner = reader.loadAddress();
  const responseDestination = reader.loadAddress();
  const forwardAmount = reader.loadForwardAmount();

  return {
    cell: beginCell()
      .storeUint(NFT_TRANSFER_OP, 32)
      .storeUint(queryId, 64)
      .storeAddress(newOwner)
      .storeAddress(responseDestination)
      .storeBit(false)
      .storeCoins(forwardAmount)
      .storeBit(false)
      .endCell(),
    details: { newOwner: newOwner.toString({ bounceable: false }) },
  };
}

function readStakeDeposit(reader: HintReader) {
  const queryId = reader.loadUint8() ? reader.loadUint64() : 0n;
  const appId = reader.loadUint8() ? reader.loadUint64() : undefined;
  const builder = beginCell().storeUint(STAKE_DEPOSIT_OP, 32).storeUint(queryId, 64);

  if (appId !== undefined) builder.storeUint(appId, 64);

  return { cell: builder.endCell(), details: { operation: 'stake' } };
}

function createHintReader(data: Buffer) {
  const reader = new BitReader(new BitString(data, 0, data.length * 8));
  const loadUint8 = () => reader.loadUint(8);
  const loadCoins = () => reader.loadUintBig(loadUint8() * 8);

  // The payloads of a transfer come only as hashes, which the fake doesn't show
  const loadAbsentPayload = () => {
    if (loadUint8()) throw new ApduError(SW_INCORRECT_DATA);
  };

  return {
    getIsConsumed: () => reader.remaining === 0,
    loadUint8,
    loadUint16: () => reader.loadUint(16),
    loadUint64: () => reader.loadUintBig(64),
    loadCoins,
    loadAddress: () => new Address(reader.loadInt(8), reader.loadBuffer(32)),
    /** Reads the amount from between the custom and the forward payloads, of which there must be none */
    loadForwardAmount: () => {
      loadAbsentPayload();
      const forwardAmount = loadCoins();
      loadAbsentPayload();
      return forwardAmount;
    },
  };
}

/** The hash of the wallet v4 message that the TON app builds, from the hashes of the cells it doesn't take */
function hashTransfer(transaction: ReturnType<typeof parseTransaction>) {
  const { stateInit, payload } = transaction;

  const order = beginCell()
    .storeBit(0)
    .storeBit(true)
    .storeBit(transaction.bounce)
    .storeBit(false)
    .storeAddress(undefined)
    .storeAddress(transaction.to)
    .storeCoins(transaction.amount)
    .storeBit(false)
    .storeCoins(0)
    .storeCoins(0)
    .storeUint(0, 64)
    .storeUint(0, 32)
    .storeBit(Boolean(stateInit));

  if (stateInit) {
    // The state init is always in a reference
    order.storeBit(true);
  }

  order.storeBit(Boolean(payload));

  const orderRef = hashCell(order, [stateInit, payload].filter((ref): ref is CellRef => Boolean(ref)));

  const transfer = beginCell()
    .storeUint(transaction.subwalletId, 32)
    .storeUint(transaction.timeout, 32)
    .storeUint(transaction.seqno, 32);

  if (transaction.shouldIncludeWalletOp) {
    transfer.storeUint(0, 8);
  }

  transfer.storeUint(transaction.sendMode, 8);

  return hashCell(transfer, [orderRef]).hash;
}

/** The representation hash of an ordinary cell: its descriptors, its data padded to bytes, then its references */
function hashCell(builder: Builder, refs: CellRef[]): CellRef {
  const { bits } = builder.endCell();
  const byteLength = Math.ceil(bits.length / 8);
  const data = Buffer.alloc(byteLength);

  for (let i = 0; i < bits.length; i++) {
    if (bits.at(i)) data[i >> 3] |= 0x80 >> (i & 7);
  }

  if (bits.length % 8) {
    data[bits.length >> 3] |= 0x80 >> (bits.length & 7);
  }

  const descriptors = Buffer.from([refs.length, Math.floor(bits.length / 8) + byteLength]);
  const depths = refs.map(({ depth }) => {
    const buffer = Buffer.alloc(2);
    buffer.writeUInt16BE(depth);
    return buffer;
  });

  return {
    hash: sha256_sync(Buffer.concat([descriptors, data, ...depths, ...refs.map(({ hash }) => hash)])),
    depth: refs.length ? Math.max(...refs.map(({ depth }) => depth)) + 1 : 0,
  };
}

function getWalletAddress(publicKey: Buffer) {
  return WalletContractV4.create({ workchain: 0, publicKey }).address.toString({ bounceable: false });
}
