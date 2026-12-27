import { Address, Builder, Cell } from '@ton/core';

import type { TokenTransferBodyParams } from '../types';

import { bigintRandom, bigintReviver } from '../../../../util/bigint';
import { JettonOpCode } from '../constants';

export const TON_MAX_COMMENT_BYTES = 127;

export function cloneDeep<T>(value: T): T {
  return JSON.parse(JSON.stringify(value), bigintReviver);
}

export function generateQueryId() {
  return bigintRandom(8);
}

/**
 * Writes a cell to the builder in the `Either Cell ^Cell` TL-B format.
 *
 * @see https://docs.ton.org/v3/documentation/data-formats/tlb/types#either How Either is stored
 */
export function storeInlineOrRefCell(builder: Builder, marginBits: number, cell?: Cell, noInline?: boolean) {
  if (
    cell
    && !noInline
    && cell.bits.length <= builder.availableBits - marginBits - 1 // 1 for `storeBit`
    && cell.refs.length <= builder.availableRefs
  ) {
    return builder
      .storeBit(0)
      .storeSlice(cell.beginParse(true));
  }

  return builder.storeMaybeRef(cell);
}

export function buildTokenTransferBody(params: TokenTransferBodyParams) {
  const {
    queryId,
    tokenAmount,
    toAddress,
    responseAddress,
    forwardAmount,
    forwardPayload,
    noInlineForwardPayload,
    customPayload,
  } = params;

  let builder = new Builder()
    .storeUint(JettonOpCode.Transfer, 32)
    .storeUint(queryId ?? generateQueryId(), 64)
    .storeCoins(tokenAmount)
    .storeAddress(Address.parse(toAddress))
    .storeAddress(Address.parse(responseAddress))
    .storeMaybeRef(customPayload)
    .storeCoins(forwardAmount ?? 0n);

  builder = storeInlineOrRefCell(builder, 0, forwardPayload, noInlineForwardPayload);

  return builder.endCell();
}

export function packBytesAsSnakeCell(bytes: Uint8Array): Cell {
  const bytesPerCell = TON_MAX_COMMENT_BYTES;
  const cellCount = Math.ceil(bytes.length / bytesPerCell);
  let headCell: Cell | undefined;

  for (let i = cellCount - 1; i >= 0; i--) {
    const cellOffset = i * bytesPerCell;
    const cellLength = Math.min(bytesPerCell, bytes.length - cellOffset);
    const cellBuffer = Buffer.from(bytes.buffer, bytes.byteOffset + cellOffset, cellLength); // This creates a buffer that references the input bytes instead of copying them

    const nextHeadCell = new Builder().storeBuffer(cellBuffer);
    if (headCell) {
      nextHeadCell.storeRef(headCell);
    }
    headCell = nextHeadCell.endCell();
  }

  return headCell ?? Cell.EMPTY;
}
