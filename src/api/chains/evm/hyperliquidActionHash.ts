import { concat, getBytes, keccak256, toBeHex, toUtf8Bytes } from 'ethers';

const INTEGER_SIZES = [1, 2, 4, 8];

/** The `connectionId` Hyperliquid derives from an L1 action without a vault or an expiry. Key order is significant. */
export function hashHyperliquidL1Action(action: Record<string, unknown>, nonce: number): string {
  return keccak256(concat([encodeMsgpack(action), integerBytes(nonce, 8), new Uint8Array([0])]));
}

function encodeMsgpack(value: unknown): Uint8Array {
  if (typeof value === 'boolean') return new Uint8Array([value ? 0xc3 : 0xc2]);
  if (typeof value === 'number') return encodeInteger(value);
  if (typeof value === 'string') return encodeString(value);

  if (typeof value === 'object' && value) {
    const isArray = Array.isArray(value);
    const items: unknown[] = isArray ? value : Object.entries(value).flat();
    const count = isArray ? items.length : items.length / 2;
    if (count > 15) throw new Error('Hyperliquid action has too many entries');

    return getBytes(concat([new Uint8Array([(isArray ? 0x90 : 0x80) + count]), ...items.map(encodeMsgpack)]));
  }

  throw new Error(`Hyperliquid action has an unsupported ${typeof value} value`);
}

function encodeString(value: string): Uint8Array {
  const bytes = toUtf8Bytes(value);
  if (bytes.length > 0xff) throw new Error('Hyperliquid action has too long a string');

  return new Uint8Array([...(bytes.length < 32 ? [0xa0 + bytes.length] : [0xd9, bytes.length]), ...bytes]);
}

function encodeInteger(value: number): Uint8Array {
  if (!Number.isSafeInteger(value)) throw new Error('Hyperliquid action numbers must be safe integers');
  if (value >= -32 && value < 128) return integerBytes(value, 1);

  const sizeIndex = INTEGER_SIZES.findIndex((size) => (
    value < 0 ? value >= -(2 ** (8 * size - 1)) : value < 2 ** (8 * size)
  ));
  const prefix = (value < 0 ? 0xd0 : 0xcc) + sizeIndex;
  return new Uint8Array([prefix, ...integerBytes(value, INTEGER_SIZES[sizeIndex])]);
}

function integerBytes(value: number, size: number): Uint8Array {
  return getBytes(toBeHex(BigInt.asUintN(8 * size, BigInt(value)), size));
}
