import { sha256 } from '@noble/hashes/sha256';

/*
 * The Merkle trees and Merkleized maps through which the Ledger Bitcoin app (version 2.1 and later) reads data it can't
 * hold in its memory: https://github.com/LedgerHQ/app-bitcoin-new/blob/master/doc/merkle.md
 */

type MerkleNode = {
  hash: Uint8Array;
  parent?: MerkleNode;
  left?: MerkleNode;
  right?: MerkleNode;
};

export function hashLeaf(data: Uint8Array) {
  return sha256(Buffer.concat([Buffer.from([0]), data]));
}

function hashNode(left: Uint8Array, right: Uint8Array) {
  return sha256(Buffer.concat([Buffer.from([1]), left, right]));
}

export class MerkleTree {
  readonly root: Uint8Array;

  readonly #leaves: MerkleNode[];

  constructor(leafHashes: Uint8Array[]) {
    const { root, leaves } = buildSubtree(leafHashes);
    this.root = root.hash;
    this.#leaves = leaves;
  }

  get size() {
    return this.#leaves.length;
  }

  getLeafHash(index: number) {
    return this.#leaves[index].hash;
  }

  /** The sibling hashes from the leaf up to the root */
  getProof(index: number) {
    const proof: Uint8Array[] = [];

    for (let node = this.#leaves[index]; node.parent; node = node.parent) {
      const { left, right } = node.parent;
      proof.push(node === left ? right!.hash : left!.hash);
    }

    return proof;
  }
}

function buildSubtree(leafHashes: Uint8Array[]): { root: MerkleNode; leaves: MerkleNode[] } {
  if (leafHashes.length === 0) {
    return { root: { hash: new Uint8Array(32) }, leaves: [] };
  }

  if (leafHashes.length === 1) {
    const leaf = { hash: leafHashes[0] };
    return { root: leaf, leaves: [leaf] };
  }

  const leftCount = getLargestPowerOf2Below(leafHashes.length);
  const left = buildSubtree(leafHashes.slice(0, leftCount));
  const right = buildSubtree(leafHashes.slice(leftCount));
  const root: MerkleNode = {
    hash: hashNode(left.root.hash, right.root.hash),
    left: left.root,
    right: right.root,
  };
  left.root.parent = root;
  right.root.parent = root;

  return { root, leaves: [...left.leaves, ...right.leaves] };
}

function getLargestPowerOf2Below(n: number) {
  let power = 1;

  while (power * 2 < n) {
    power *= 2;
  }

  return power;
}

/** A map as the app reads it: its keys and its values are two lists of the same order */
export type MerkleizedMap = {
  keys: Buffer[];
  values: Buffer[];
  commitment: Buffer;
};

/** Takes the map's keys as hex strings, as PSBT maps are keyed */
export function merkleizeMap(map: Map<string, Buffer>): MerkleizedMap {
  const sortedHexKeys = [...map.keys()].sort();
  const keys = sortedHexKeys.map((hexKey) => Buffer.from(hexKey, 'hex'));
  const values = sortedHexKeys.map((hexKey) => map.get(hexKey)!);

  return {
    keys,
    values,
    commitment: Buffer.concat([
      encodeVarint(keys.length),
      new MerkleTree(keys.map(hashLeaf)).root,
      new MerkleTree(values.map(hashLeaf)).root,
    ]),
  };
}

export function encodeVarint(value: number) {
  if (value < 0xfd) {
    return Buffer.from([value]);
  }

  if (value <= 0xffff) {
    const buffer = Buffer.alloc(3);
    buffer[0] = 0xfd;
    buffer.writeUInt16LE(value, 1);
    return buffer;
  }

  const buffer = Buffer.alloc(5);
  buffer[0] = 0xfe;
  buffer.writeUInt32LE(value, 1);
  return buffer;
}

/** Returns the value and the number of bytes it takes */
export function decodeVarint(data: Buffer, offset: number): [number, number] {
  const first = data[offset];

  if (first < 0xfd) return [first, 1];
  if (first === 0xfd) return [data.readUInt16LE(offset + 1), 3];
  if (first === 0xfe) return [data.readUInt32LE(offset + 1), 5];

  throw new Error('Varints above 32 bits are not expected');
}
