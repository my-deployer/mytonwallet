import type { ApduCommand } from './apdu';
import type FakeLedgerKeys from './FakeLedgerKeys';

export type FakeLedgerAppName = 'TON' | 'Ethereum' | 'Solana' | 'Tron' | 'Bitcoin';

/** What the person does when the device asks them: approve, reject, or nothing yet, which holds the request */
export type FakeLedgerAnswer = 'approve' | 'reject' | 'wait';

export type FakeLedgerState = {
  /** The app open on the device, or the dashboard */
  app: FakeLedgerAppName | 'Dashboard';
  isLocked: boolean;
  /** A disconnected device answers nothing, as one that is off, out of range or unplugged */
  isConnected: boolean;
  answer: FakeLedgerAnswer;
  /** The app setting that lets it sign what it can't show */
  isBlindSigningEnabled: boolean;
  /** The device holds another recovery phrase, as a device the account wasn't imported from */
  isOtherDevice: boolean;
};

/** What the device showed for the person to approve or reject, and what they did */
export type FakeLedgerConfirmation = {
  app: FakeLedgerAppName;
  kind: 'address' | 'transaction' | 'message';
  details: Record<string, string>;
  isApproved: boolean;
};

/** What the device shows while it waits for the person's answer */
export type FakeLedgerPendingRequest = Omit<FakeLedgerConfirmation, 'isApproved'>;

export type FakeLedgerContext = {
  keys: FakeLedgerKeys;
  isBlindSigningEnabled: boolean;
  /** Shows the request on the device. Resolves once the person approves it, and throws `SW_DENY` if they reject it. */
  confirm: (kind: FakeLedgerConfirmation['kind'], details: Record<string, string>) => Promise<void>;
};

export type FakeLedgerApp = {
  cla: number;
  version: string;
  /** Answers one command with its data, or throws an `ApduError` with the status word */
  handle: (command: ApduCommand, context: FakeLedgerContext) => Promise<Buffer>;
};
