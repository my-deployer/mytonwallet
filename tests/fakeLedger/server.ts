import type { IncomingMessage, ServerResponse } from 'node:http';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import type { FakeLedgerState } from './types';

import FakeLedgerDevice, { FAKE_LEDGER_APP_NAMES, FakeLedgerDisconnectedError } from './FakeLedgerDevice';

export const FAKE_LEDGER_PORT = 8803;

const HOST = '127.0.0.1';
const MAX_BODY_LENGTH = 64 * 1024;
const MAX_PENDING_TIMEOUT = 30_000;
const ANSWERS: unknown[] = ['approve', 'reject', 'wait'];
const BOOLEAN_FIELDS = ['isLocked', 'isConnected', 'isBlindSigningEnabled', 'isOtherDevice'] as const;

/**
 * Serves a fake Ledger to the debug builds of the apps, which reach it through their E2E transport.
 *
 * - `POST /apdu` with `{ "data": "<hex>" }` answers `{ "data": "<hex of the response and its status word>" }`, as
 *   Speculos does, and 503 while the device is disconnected.
 * - `GET /device` gives the state and the request the device holds, if any (`pending`). `PUT /device` changes the
 *   fields it carries. `DELETE /device` resets the device and ends the request it holds as a disconnect does.
 * - `GET /pending?timeout=<ms>` answers `{ "pending": … }` once the device holds a request, `{}` after the timeout.
 * - `GET /confirmations` lists what the person approved or rejected on the device since the reset.
 *
 * `log` gets each state change and each APDU's class, instruction and status word, never its data.
 */
export function startFakeLedgerServer({
  port = FAKE_LEDGER_PORT,
  device = new FakeLedgerDevice(),
  log = (_message: string) => {},
} = {}) {
  const server = http.createServer((req, res) => {
    handleRequest(device, req, res, log).catch((err: unknown) => {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    });
  });

  return new Promise<{ port: number; device: FakeLedgerDevice; close: () => Promise<void> }>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => {
      resolve({
        port: (server.address() as AddressInfo).port,
        device,
        close: () => new Promise((resolveClose) => {
          server.closeAllConnections();
          server.close(() => resolveClose());
        }),
      });
    });
  });
}

async function handleRequest(
  device: FakeLedgerDevice,
  req: IncomingMessage,
  res: ServerResponse,
  log: (message: string) => void,
) {
  const url = new URL(req.url ?? '/', `http://${HOST}`);
  const route = `${req.method} ${url.pathname}`;

  switch (route) {
    case 'POST /apdu': {
      const data = (await readJson(req) as { data?: unknown } | undefined)?.data;

      if (typeof data !== 'string' || !/^([0-9a-f]{2})+$/i.test(data)) {
        sendJson(res, 400, { error: '`data` must be the APDU in hex' });
        return;
      }

      // The app stops waiting for a request held on the device when it closes the connection, as a host that goes away
      const abortController = new AbortController();
      res.on('close', () => {
        if (!res.writableFinished) abortController.abort();
      });

      const command = `APDU ${data.slice(0, 4)}`;

      try {
        const response = await device.exchange(Buffer.from(data, 'hex'), abortController.signal);
        log(`${command} -> ${response.subarray(-2).toString('hex')}`);
        sendJson(res, 200, { data: response.toString('hex') });
      } catch (err) {
        if (!(err instanceof FakeLedgerDisconnectedError)) throw err;
        log(`${command} -> disconnected`);
        sendJson(res, 503, { error: err.message });
      }
      return;
    }

    case 'GET /device':
      sendJson(res, 200, describeDevice(device));
      return;

    case 'GET /pending': {
      const timeout = Math.min(Number(url.searchParams.get('timeout')) || 0, MAX_PENDING_TIMEOUT);
      sendJson(res, 200, { pending: await waitForPending(device, timeout) });
      return;
    }

    case 'PUT /device': {
      const patch = await readJson(req);
      const error = validatePatch(patch);

      if (error) {
        sendJson(res, 400, { error });
        return;
      }

      log(`PUT /device ${JSON.stringify(patch)}`);
      device.update(patch as Partial<FakeLedgerState>);
      sendJson(res, 200, describeDevice(device));
      return;
    }

    case 'DELETE /device':
      log('DELETE /device');
      device.reset();
      sendJson(res, 200, describeDevice(device));
      return;

    case 'GET /confirmations':
      sendJson(res, 200, device.confirmations);
      return;

    default:
      sendJson(res, 404, { error: `No route ${route}` });
  }
}

function describeDevice(device: FakeLedgerDevice) {
  return { ...device.state, pending: device.pending };
}

function waitForPending(device: FakeLedgerDevice, timeout: number) {
  return new Promise<FakeLedgerDevice['pending']>((resolve) => {
    if (device.pending || !timeout) {
      resolve(device.pending);
      return;
    }

    const finish = () => {
      clearTimeout(timer);
      unsubscribe();
      resolve(device.pending);
    };
    const timer = setTimeout(finish, timeout);
    const unsubscribe = device.subscribe(() => {
      if (device.pending) finish();
    });
  });
}

function validatePatch(patch: unknown) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return 'The body must be an object of the fields to change';
  }

  for (const [key, value] of Object.entries(patch)) {
    if (key === 'app') {
      if (value !== 'Dashboard' && !(FAKE_LEDGER_APP_NAMES as unknown[]).includes(value)) {
        return `\`app\` must be Dashboard or one of ${FAKE_LEDGER_APP_NAMES.join(', ')}`;
      }
    } else if (key === 'answer') {
      if (!ANSWERS.includes(value)) return `\`answer\` must be one of ${ANSWERS.join(', ')}`;
    } else if ((BOOLEAN_FIELDS as readonly string[]).includes(key)) {
      if (typeof value !== 'boolean') return `\`${key}\` must be a boolean`;
    } else {
      return `Unknown field \`${key}\``;
    }
  }

  return undefined;
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let body = '';

  for await (const chunk of req) {
    body += chunk;
    if (body.length > MAX_BODY_LENGTH) throw new Error('The body is too long');
  }

  try {
    return body ? JSON.parse(body) : {};
  } catch {
    return undefined;
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  if (res.destroyed) return;
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}
