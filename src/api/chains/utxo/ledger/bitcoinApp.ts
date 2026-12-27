import { sha256 } from '@noble/hashes/sha256';

import type { MerkleizedMap } from './merkle';

import { ledgerTransport } from '../../../common/ledger';
import { bytesToHex } from '../../../common/utils';
import { decodeVarint, encodeVarint, hashLeaf, merkleizeMap, MerkleTree } from './merkle';

/*
 * The protocol of the Ledger Bitcoin app, version 2.1 and later:
 * https://github.com/LedgerHQ/app-bitcoin-new/blob/master/doc/bitcoin.md
 */

const CLA_BITCOIN = 0xe1;
const CLA_FRAMEWORK = 0xf8;
const PROTOCOL_VERSION = 1;

const INS_GET_EXTENDED_PUBKEY = 0x00;
const INS_GET_WALLET_ADDRESS = 0x03;
const INS_SIGN_PSBT = 0x04;
const INS_GET_MASTER_FINGERPRINT = 0x05;
const INS_CONTINUE_INTERRUPTED = 0x01;

const SW_OK = 0x9000;
/** The app asks the client for data in the middle of a command */
const SW_INTERRUPTED_EXECUTION = 0xe000;

const COMMAND_YIELD = 0x10;
const COMMAND_GET_PREIMAGE = 0x40;
const COMMAND_GET_MERKLE_LEAF_PROOF = 0x41;
const COMMAND_GET_MERKLE_LEAF_INDEX = 0x42;
const COMMAND_GET_MORE_ELEMENTS = 0xa0;

/** A response to the app fits one APDU */
const MAX_RESPONSE_LENGTH = 255;
const HASH_LENGTH = 32;

/** A wallet policy that the app accepts without registration, such as `tr(@0/**)` with one key of a standard path */
export type DefaultWalletPolicy = {
  descriptorTemplate: string;
  /** Each key is `[<fingerprint>/<path>]<xpub>`, e.g. `[f5acc2fd/86'/0'/0']xpub6…` */
  keys: string[];
};

/** The maps of a PSBT version 2, each keyed by the hex of its key type and key data */
export type PsbtV2Maps = {
  global: Map<string, Buffer>;
  inputs: Map<string, Buffer>[];
  outputs: Map<string, Buffer>[];
};

export async function getMasterFingerprint() {
  return makeRequest(INS_GET_MASTER_FINGERPRINT, Buffer.alloc(0));
}

/** The app gives the extended public key of a standard path without asking the user */
export async function getExtendedPubkey(path: number[]) {
  const response = await makeRequest(INS_GET_EXTENDED_PUBKEY, Buffer.concat([
    Buffer.from([0]), // Don't show it on the device
    serializePath(path),
  ]));
  return response.toString('ascii');
}

export async function getWalletAddress(
  policy: DefaultWalletPolicy,
  isChange: boolean,
  addressIndex: number,
  shouldDisplay: boolean,
) {
  const interpreter = new ClientCommandInterpreter();
  interpreter.addWalletPolicy(policy);

  const addressIndexBuffer = Buffer.alloc(4);
  addressIndexBuffer.writeUInt32BE(addressIndex);

  const response = await makeRequest(INS_GET_WALLET_ADDRESS, Buffer.concat([
    Buffer.from([shouldDisplay ? 1 : 0]),
    getWalletPolicyId(policy),
    Buffer.alloc(HASH_LENGTH), // No HMAC for a default wallet policy
    Buffer.from([isChange ? 1 : 0]),
    addressIndexBuffer,
  ]), interpreter);

  return response.toString('ascii');
}

/**
 * Shows the transaction on the device and, once the user approves it, returns the signatures by input index.
 * The app signs only the inputs whose key derivation matches the policy's key.
 */
export async function signPsbt(psbt: PsbtV2Maps, policy: DefaultWalletPolicy) {
  const globalMap = merkleizeMap(psbt.global);
  const inputMaps = psbt.inputs.map(merkleizeMap);
  const outputMaps = psbt.outputs.map(merkleizeMap);
  const inputCommitments = inputMaps.map((map) => map.commitment);
  const outputCommitments = outputMaps.map((map) => map.commitment);

  const interpreter = new ClientCommandInterpreter();
  interpreter.addWalletPolicy(policy);
  for (const map of [globalMap, ...inputMaps, ...outputMaps]) {
    interpreter.addMap(map);
  }
  interpreter.addList(inputCommitments);
  interpreter.addList(outputCommitments);

  await makeRequest(INS_SIGN_PSBT, Buffer.concat([
    globalMap.commitment,
    encodeVarint(psbt.inputs.length),
    new MerkleTree(inputCommitments.map(hashLeaf)).root,
    encodeVarint(psbt.outputs.length),
    new MerkleTree(outputCommitments.map(hashLeaf)).root,
    getWalletPolicyId(policy),
    Buffer.alloc(HASH_LENGTH), // No HMAC for a default wallet policy
  ]), interpreter);

  const signatures = new Map<number, Buffer>();

  for (const yielded of interpreter.yielded) {
    // <input index: varint> <public key length: 1 byte> <public key> <signature>
    const [inputIndex, inputIndexLength] = decodeVarint(yielded, 0);
    const publicKeyLength = yielded[inputIndexLength];
    signatures.set(inputIndex, yielded.subarray(inputIndexLength + 1 + publicKeyLength));
  }

  return signatures;
}

async function makeRequest(ins: number, data: Buffer, interpreter?: ClientCommandInterpreter) {
  const statusList = [SW_OK, SW_INTERRUPTED_EXECUTION];
  let response = await ledgerTransport.send(CLA_BITCOIN, ins, 0, PROTOCOL_VERSION, data, statusList);

  while (response.readUInt16BE(response.length - 2) === SW_INTERRUPTED_EXECUTION) {
    if (!interpreter) {
      throw new Error('The Ledger Bitcoin app asked for data the command does not provide');
    }

    const commandResponse = interpreter.execute(response.subarray(0, -2));
    response = await ledgerTransport.send(
      CLA_FRAMEWORK, INS_CONTINUE_INTERRUPTED, 0, 0, commandResponse, statusList,
    );
  }

  return response.subarray(0, -2);
}

function serializePath(path: number[]) {
  const buffer = Buffer.alloc(1 + path.length * 4);
  buffer[0] = path.length;
  path.forEach((element, i) => buffer.writeUInt32BE(element, 1 + i * 4));
  return buffer;
}

function serializeWalletPolicy({ descriptorTemplate, keys }: DefaultWalletPolicy) {
  const keyBuffers = keys.map((key) => Buffer.from(key, 'ascii'));

  return Buffer.concat([
    Buffer.from([2]), // Wallet policy version
    encodeVarint(0), // A default wallet policy has an empty name
    encodeVarint(descriptorTemplate.length),
    sha256(Buffer.from(descriptorTemplate, 'ascii')),
    encodeVarint(keys.length),
    new MerkleTree(keyBuffers.map(hashLeaf)).root,
  ]);
}

function getWalletPolicyId(policy: DefaultWalletPolicy) {
  return Buffer.from(sha256(serializeWalletPolicy(policy)));
}

/** Answers the requests the app makes in the middle of a command, from the data the command has registered */
class ClientCommandInterpreter {
  readonly yielded: Buffer[] = [];

  readonly #preimages = new Map<string, Buffer>();

  readonly #trees = new Map<string, MerkleTree>();

  /** What a response could not fit, for GET_MORE_ELEMENTS */
  #queue: Buffer[] = [];

  addWalletPolicy(policy: DefaultWalletPolicy) {
    this.#addPreimage(serializeWalletPolicy(policy));
    this.addList(policy.keys.map((key) => Buffer.from(key, 'ascii')));
    this.#addPreimage(Buffer.from(policy.descriptorTemplate, 'ascii'));
  }

  addMap(map: MerkleizedMap) {
    this.addList(map.keys);
    this.addList(map.values);
  }

  addList(elements: Buffer[]) {
    for (const element of elements) {
      this.#addPreimage(Buffer.concat([Buffer.from([0]), element]));
    }

    const tree = new MerkleTree(elements.map(hashLeaf));
    this.#trees.set(bytesToHex(tree.root), tree);
  }

  execute(request: Buffer): Buffer {
    switch (request[0]) {
      case COMMAND_YIELD:
        this.yielded.push(Buffer.from(request.subarray(1)));
        return Buffer.alloc(0);

      case COMMAND_GET_PREIMAGE:
        return this.#getPreimage(request);

      case COMMAND_GET_MERKLE_LEAF_PROOF:
        return this.#getMerkleLeafProof(request);

      case COMMAND_GET_MERKLE_LEAF_INDEX:
        return this.#getMerkleLeafIndex(request);

      case COMMAND_GET_MORE_ELEMENTS:
        return this.#getMoreElements();

      default:
        throw new Error(`Unexpected Ledger Bitcoin app command ${request[0]}`);
    }
  }

  #addPreimage(preimage: Buffer) {
    this.#preimages.set(bytesToHex(sha256(preimage)), preimage);
  }

  #getPreimage(request: Buffer) {
    // <command> <reserved: 0> <hash>
    const preimage = this.#preimages.get(bytesToHex(request.subarray(2, 2 + HASH_LENGTH)));
    if (!preimage) throw new Error('The Ledger Bitcoin app asked for an unknown preimage');

    const lengthVarint = encodeVarint(preimage.length);
    const partLength = Math.min(MAX_RESPONSE_LENGTH - lengthVarint.length - 1, preimage.length);

    for (let i = partLength; i < preimage.length; i++) {
      this.#queue.push(preimage.subarray(i, i + 1));
    }

    return Buffer.concat([lengthVarint, Buffer.from([partLength]), preimage.subarray(0, partLength)]);
  }

  #getMerkleLeafProof(request: Buffer) {
    // <command> <root> <tree size: varint> <leaf index: varint>
    const tree = this.#getTree(request.subarray(1, 1 + HASH_LENGTH));
    const [treeSize, treeSizeLength] = decodeVarint(request, 1 + HASH_LENGTH);
    const [leafIndex] = decodeVarint(request, 1 + HASH_LENGTH + treeSizeLength);

    if (treeSize !== tree.size || leafIndex >= treeSize) {
      throw new Error('The Ledger Bitcoin app asked for a leaf out of the tree');
    }

    const proof = tree.getProof(leafIndex);
    const sentCount = Math.min(Math.floor((MAX_RESPONSE_LENGTH - HASH_LENGTH - 2) / HASH_LENGTH), proof.length);
    this.#queue.push(...proof.slice(sentCount).map((hash) => Buffer.from(hash)));

    return Buffer.concat([
      tree.getLeafHash(leafIndex),
      Buffer.from([proof.length, sentCount]),
      ...proof.slice(0, sentCount),
    ]);
  }

  #getMerkleLeafIndex(request: Buffer) {
    // <command> <root> <leaf hash>
    const tree = this.#getTree(request.subarray(1, 1 + HASH_LENGTH));
    const leafHash = bytesToHex(request.subarray(1 + HASH_LENGTH, 1 + 2 * HASH_LENGTH));

    for (let i = 0; i < tree.size; i++) {
      if (bytesToHex(tree.getLeafHash(i)) === leafHash) {
        return Buffer.concat([Buffer.from([1]), encodeVarint(i)]);
      }
    }

    return Buffer.concat([Buffer.from([0]), encodeVarint(0)]);
  }

  #getMoreElements() {
    if (!this.#queue.length) throw new Error('The Ledger Bitcoin app asked for more elements than there are');

    const elementLength = this.#queue[0].length;
    const count = Math.min(Math.floor((MAX_RESPONSE_LENGTH - 2) / elementLength), this.#queue.length);
    const elements = this.#queue.slice(0, count);
    this.#queue = this.#queue.slice(count);

    return Buffer.concat([Buffer.from([count, elementLength]), ...elements]);
  }

  #getTree(root: Buffer) {
    const tree = this.#trees.get(bytesToHex(root));
    if (!tree) throw new Error('The Ledger Bitcoin app asked for an unknown Merkle tree');
    return tree;
  }
}
