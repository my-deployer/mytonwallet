/*
 * This file must be imported dynamically via import().
 * This is needed to reduce the app size when Ledger is not used.
 */

import { DisconnectedDeviceDuringOperation, StatusCodes, TransportStatusError } from '@ledgerhq/errors';
import Transport from '@ledgerhq/hw-transport';

import type { ApiLedgerDriver } from '../types';
import { ApiHardwareError } from '../types';

import { IS_AIR_APP } from '../../config';
import { callWindow } from '../../util/windowProvider/connector';

/**
 * Serialization format differs between web and native apps:
 *  - Native (AIR) apps: Use hex format (expected by native Ledger library implementations)
 *  - Web apps: Use base64 format (more efficient for browser message passing)
 */
const serializationFormat = IS_AIR_APP ? 'hex' : 'base64';

const BROKEN_CONNECTION_ERRORS = new Set([
  // This error occurs sometimes if the chains' Ledger app is closed during a data transmission with Ledger
  'DisconnectedDeviceDuringOperation',
  // One way to reproduce this error is:
  // 1. Use Ledger over Bluetooth (mobile app),
  // 2. Connect Ledger and open TON App,
  // 3. Start the connection in the UI, e.g. by sending a transaction,
  // 4. As soon as the checklist screen appears, exit TON App immediately,
  // 5. Start the connection in the UI again without entering TON App.
  // It happens only sometimes. The error message suggests reconnecting Ledger.
  'TransportRaceCondition',
]);

/**
 * A Ledger's Transport implementation that passes the data to the actual transfer object in the main browser thread
 * (src/util/ledger/index.ts) via postMessage (because actual Ledger transports don't work in worker threads).
 */
class WindowTransport extends Transport {
  /** Use `getDeviceModel()` instead */
  declare deviceModel: never;

  /** The thrown errors may unexpectedly have the default `Error` class. For reliability, check the `name` instead. */
  async exchange(apdu: Buffer) {
    const response = await callWindow('exchangeWithLedger', apdu.toString(serializationFormat));
    // A native app answers a failed exchange with no data, while a device always answers with a status word
    if (!response) throw new DisconnectedDeviceDuringOperation('The Ledger answered nothing');
    return Buffer.from(response, serializationFormat);
  }

  getDeviceModel() {
    return callWindow('getLedgerDeviceModel');
  }
}

/** Connection with Ledger (blockchain-agnostic) */
export const ledgerTransport = new WindowTransport();

export async function getLedgerDeviceInfo() {
  const deviceModel = await ledgerTransport.getDeviceModel();
  const driver: ApiLedgerDriver = 'HID';

  return {
    driver,
    deviceId: deviceModel?.id,
    deviceName: deviceModel?.productName,
  };
}

/** Every app answers it when the user rejects the request on the device */
const SW_DENY = 0x6985;
/** The apps answer them to every command while the device is locked */
const LOCKED_DEVICE_STATUS_CODES = new Set([StatusCodes.LOCKED_DEVICE, 0x530c]);
const HARDENED = 0x80000000;

/** Returns the name of the app open on the device. Every app and the dashboard answer this command. */
export async function getLedgerAppName() {
  const response = await ledgerTransport.send(0xb0, 0x01, 0x00, 0x00);
  // The first byte is the format of the response
  const nameLength = response[1];
  return response.subarray(2, 2 + nameLength).toString('ascii');
}

/**
 * Tells whether one of the apps is open on an unlocked device. `probe` sends any command of that app, which a locked
 * device refuses.
 */
export async function isLedgerAppOpen(
  appNames: string[],
  probe: () => Promise<unknown>,
): Promise<boolean | { error: ApiHardwareError }> {
  try {
    if (!appNames.includes(await getLedgerAppName())) {
      return false;
    }

    await probe();
    return true;
  } catch (err) {
    if (err instanceof TransportStatusError && LOCKED_DEVICE_STATUS_CODES.has(err.statusCode)) {
      return false;
    }

    return handleLedgerAppError(err);
  }
}

/** Serializes a path, such as `m/44'/60'/0'/0/0`, as the apps take it: the number of levels, then each level */
export function serializeLedgerPath(path: string) {
  const levels = path.split('/').slice(1).map((level) => (
    level.endsWith('\'') ? Number(level.slice(0, -1)) + HARDENED : Number(level)
  ));
  const buffer = Buffer.alloc(1 + levels.length * 4);
  buffer[0] = levels.length;
  levels.forEach((level, i) => buffer.writeUInt32BE(level, 1 + i * 4));
  return buffer;
}

/**
 * Returns the error of a rejection on the device, or of a transaction the app signs only with blind signing on.
 * Throws other unexpected errors, like `handleLedgerCommonError`.
 */
export function handleLedgerAppError(error: unknown, blindSigningStatusCodes: number[] = []) {
  if (error instanceof TransportStatusError) {
    if (error.statusCode === SW_DENY) {
      return { error: ApiHardwareError.RejectedByUser };
    }

    if (blindSigningStatusCodes.includes(error.statusCode)) {
      return { error: ApiHardwareError.BlindSigningNotEnabled };
    }
  }

  return handleLedgerCommonError(error);
}

function isLedgerConnectionBroken(error: unknown) {
  return error instanceof Error && BROKEN_CONNECTION_ERRORS.has(error.name);
}

/** Throws unexpected errors (i.e. caused by mistakes in the app code), and returns expected */
export function handleLedgerCommonError(error: unknown) {
  if (isLedgerConnectionBroken(error)) {
    return { error: ApiHardwareError.ConnectionBroken };
  }

  throw error;
}
