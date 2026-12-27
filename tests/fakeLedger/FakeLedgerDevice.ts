import type {
  FakeLedgerApp,
  FakeLedgerAppName,
  FakeLedgerConfirmation,
  FakeLedgerContext,
  FakeLedgerPendingRequest,
  FakeLedgerState,
} from './types';

import { createBitcoinApp } from './apps/bitcoinApp';
import { createEthereumApp } from './apps/ethereumApp';
import { createSolanaApp } from './apps/solanaApp';
import { createTonApp } from './apps/tonApp';
import { createTronApp } from './apps/tronApp';
import {
  ApduError,
  buildResponse,
  parseApdu,
  SW_APP_NOT_OPEN,
  SW_CLA_NOT_SUPPORTED,
  SW_DENY,
  SW_LOCKED_DEVICE,
} from './apdu';

import FakeLedgerKeys from './FakeLedgerKeys';

/**
 * The recovery phrases of the fake devices. They are public test phrases: nothing is ever sent to their wallets, and
 * a signed transfer goes only as far as the broadcast guard.
 */
export const FAKE_LEDGER_PHRASE = 'gain unknown delay just much name piano bunker pepper sight equal flavor '
  + 'erupt rug crouch collect tank glide cash dismiss carpet goddess purpose tenant';
const OTHER_FAKE_LEDGER_PHRASE = 'deny bulk trade lab route planet cute spot quiz stem question era '
  + 'motion inform model jacket unusual abstract wreck write initial firm way dad';

/** The name that the dashboard answers for itself */
const DASHBOARD_NAME = 'BOLOS';
const DASHBOARD_VERSION = '2.4.2';
const CLA_SYSTEM = 0xb0;
const INS_GET_APP_AND_VERSION = 0x01;

const APP_FACTORIES: Record<FakeLedgerAppName, () => FakeLedgerApp> = {
  TON: createTonApp,
  Ethereum: createEthereumApp,
  Solana: createSolanaApp,
  Tron: createTronApp,
  Bitcoin: createBitcoinApp,
};

export const FAKE_LEDGER_APP_NAMES = Object.keys(APP_FACTORIES) as FakeLedgerAppName[];

const DEFAULT_STATE: FakeLedgerState = {
  app: 'TON',
  isLocked: false,
  isConnected: true,
  answer: 'approve',
  isBlindSigningEnabled: false,
  isOtherDevice: false,
};

export class FakeLedgerDisconnectedError extends Error {
  constructor() {
    super('The fake Ledger is disconnected');
  }
}

/**
 * A Ledger device that answers APDUs as the real apps do, signing with keys of a recovery phrase in memory. A test
 * opens apps, locks the device, approves or rejects requests and disconnects it through `update`.
 */
export default class FakeLedgerDevice {
  private currentState: FakeLedgerState = { ...DEFAULT_STATE };

  private readonly keys: FakeLedgerKeys;

  private readonly otherKeys: FakeLedgerKeys;

  private openApp?: FakeLedgerApp;

  private openAppName?: FakeLedgerState['app'];

  private readonly confirmationList: FakeLedgerConfirmation[] = [];

  private pendingRequest?: FakeLedgerPendingRequest;

  /** Ends the request the device holds as a disconnect does, so that nothing is approved after a reset */
  private cancelPendingRequest?: () => void;

  private readonly stateListeners = new Set<() => void>();

  /** The device takes one command at a time */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(phrase = FAKE_LEDGER_PHRASE, otherPhrase = OTHER_FAKE_LEDGER_PHRASE) {
    this.keys = new FakeLedgerKeys(phrase);
    this.otherKeys = new FakeLedgerKeys(otherPhrase);
  }

  get state(): FakeLedgerState {
    return { ...this.currentState };
  }

  get confirmations() {
    return [...this.confirmationList];
  }

  /** The request the device shows while it waits for the person's answer */
  get pending(): FakeLedgerPendingRequest | undefined {
    return this.pendingRequest && { ...this.pendingRequest };
  }

  /** Calls the listener on each change of the state or of the pending request, until the returned function is called */
  subscribe(listener: () => void) {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  update(patch: Partial<FakeLedgerState>) {
    this.currentState = { ...this.currentState, ...patch };
    this.notify();
  }

  reset() {
    this.cancelPendingRequest?.();
    this.confirmationList.length = 0;
    this.currentState = { ...DEFAULT_STATE };
    this.openApp = undefined;
    this.openAppName = undefined;
    this.notify();
  }

  /**
   * Answers one APDU with the response data and the status word. Throws `FakeLedgerDisconnectedError`, also when the
   * signal aborts, as the host that sent the APDU went away.
   */
  exchange(apdu: Buffer, signal?: AbortSignal): Promise<Buffer> {
    const result = this.queue.then(() => this.answer(apdu, signal));
    this.queue = result.catch(() => undefined);
    return result;
  }

  private notify() {
    [...this.stateListeners].forEach((listener) => listener());
  }

  private async answer(apdu: Buffer, signal?: AbortSignal) {
    if (!this.currentState.isConnected || signal?.aborted) {
      throw new FakeLedgerDisconnectedError();
    }

    try {
      return buildResponse(await this.handle(apdu, signal));
    } catch (err) {
      if (err instanceof ApduError) {
        return buildResponse(Buffer.alloc(0), err.statusWord);
      }

      throw err;
    }
  }

  private async handle(apdu: Buffer, signal?: AbortSignal) {
    const command = parseApdu(apdu);

    if (this.currentState.isLocked) {
      throw new ApduError(SW_LOCKED_DEVICE);
    }

    const app = this.getOpenApp();

    if (command.cla === CLA_SYSTEM && command.ins === INS_GET_APP_AND_VERSION) {
      return app
        ? buildAppAndVersion(this.currentState.app, app.version)
        : buildAppAndVersion(DASHBOARD_NAME, DASHBOARD_VERSION);
    }

    if (!app) {
      throw new ApduError(SW_APP_NOT_OPEN);
    }

    if (command.cla !== app.cla) {
      throw new ApduError(SW_CLA_NOT_SUPPORTED);
    }

    return app.handle(command, this.buildContext(signal));
  }

  /** An app starts afresh each time it is opened, without the chunks of a command sent to it before */
  private getOpenApp() {
    const { app } = this.currentState;

    if (app !== this.openAppName) {
      this.openAppName = app;
      this.openApp = app === 'Dashboard' ? undefined : APP_FACTORIES[app]();
    }

    return this.openApp;
  }

  private buildContext(signal?: AbortSignal): FakeLedgerContext {
    const { app, isOtherDevice, isBlindSigningEnabled } = this.currentState;

    return {
      keys: isOtherDevice ? this.otherKeys : this.keys,
      isBlindSigningEnabled,
      confirm: async (kind, details) => {
        const request = { app: app as FakeLedgerAppName, kind, details };
        const isApproved = await this.waitForAnswer(request, signal);
        this.confirmationList.push({ ...request, isApproved });

        if (!isApproved) {
          throw new ApduError(SW_DENY);
        }
      },
    };
  }

  /**
   * Holds the request while the answer is `wait`. Throws `FakeLedgerDisconnectedError` if the device disconnects, is
   * reset or the signal aborts, and the request is then not listed in the confirmations.
   */
  private waitForAnswer(request: FakeLedgerPendingRequest, signal?: AbortSignal) {
    return new Promise<boolean>((resolve, reject) => {
      let isDone = false;
      const finish = (settle: () => void) => {
        if (isDone) return;
        isDone = true;
        unsubscribe();
        signal?.removeEventListener('abort', cancel);
        this.pendingRequest = undefined;
        this.cancelPendingRequest = undefined;
        settle();
        this.notify();
      };
      const cancel = () => finish(() => reject(new FakeLedgerDisconnectedError()));
      const check = () => {
        const { answer, isConnected } = this.currentState;

        if (!isConnected) {
          cancel();
        } else if (answer !== 'wait') {
          finish(() => resolve(answer === 'approve'));
        }
      };
      const unsubscribe = this.subscribe(check);

      signal?.addEventListener('abort', cancel);
      this.pendingRequest = request;
      this.cancelPendingRequest = cancel;

      if (signal?.aborted) {
        cancel();
      } else {
        this.notify();
      }
    });
  }
}

function buildAppAndVersion(name: string, version: string) {
  const nameBuffer = Buffer.from(name, 'ascii');
  const versionBuffer = Buffer.from(version, 'ascii');
  const flags = Buffer.from([0]);

  return Buffer.concat([
    Buffer.from([1, nameBuffer.length]),
    nameBuffer,
    Buffer.from([versionBuffer.length]),
    versionBuffer,
    Buffer.from([flags.length]),
    flags,
  ]);
}
