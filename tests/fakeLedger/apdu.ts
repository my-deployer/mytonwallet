export const SW_OK = 0x9000;
/** Every app answers it when the user rejects the request on the device */
export const SW_DENY = 0x6985;
export const SW_LOCKED_DEVICE = 0x5515;
export const SW_INCORRECT_DATA = 0x6a80;
export const SW_INS_NOT_SUPPORTED = 0x6d00;
export const SW_CLA_NOT_SUPPORTED = 0x6e00;
/** The dashboard answers it to the commands of an app */
export const SW_APP_NOT_OPEN = 0x6e01;

export type ApduCommand = {
  cla: number;
  ins: number;
  p1: number;
  p2: number;
  data: Buffer;
};

/** A status word that the app answers instead of data */
export class ApduError extends Error {
  constructor(readonly statusWord: number) {
    super(`Status word 0x${statusWord.toString(16)}`);
  }
}

export function parseApdu(apdu: Buffer): ApduCommand {
  if (apdu.length < 5 || apdu.length !== 5 + apdu[4]) {
    throw new ApduError(SW_INCORRECT_DATA);
  }

  return { cla: apdu[0], ins: apdu[1], p1: apdu[2], p2: apdu[3], data: apdu.subarray(5) };
}

export function buildResponse(data: Buffer, statusWord = SW_OK) {
  const statusBuffer = Buffer.alloc(2);
  statusBuffer.writeUInt16BE(statusWord);
  return Buffer.concat([data, statusBuffer]);
}

/** Ethers takes bytes only as a `Uint8Array` of its own realm, which a `Buffer` may not be, or as hex */
export function toHex(bytes: Uint8Array) {
  return `0x${Buffer.from(bytes).toString('hex')}`;
}

/** Reads a path serialized as the apps take it: the number of levels, then each level, and returns what follows */
export function readPath(data: Buffer) {
  const levelCount = data[0];
  const end = 1 + levelCount * 4;

  if (!levelCount || data.length < end) {
    throw new ApduError(SW_INCORRECT_DATA);
  }

  const path = Array.from({ length: levelCount }, (_, i) => data.readUInt32BE(1 + i * 4));
  return { path, rest: data.subarray(end) };
}
