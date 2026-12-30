import { logDebugError } from '../../../util/logs';
import { giveWay } from './slices';

/** What the worker is asked to make */
export interface WorkshopOrder {
  id: number;
  name: string;
  args: unknown[];
}

/** It has no parts where the worker could not make them, and no order that it answers as the worker comes */
export interface WorkshopAnswer {
  id?: number;
  parts?: unknown;
}

/** What comes from a worker as it is there: neither functions nor objects with methods do */
type Plain<Value> = Value extends (...args: never[]) => unknown ? never
  : Value extends Float32Array | Uint32Array ? Value
    : Value extends object ? { [Key in keyof Value]: Plain<Value[Key]> } : Value;

type Make = (...args: any[]) => Promise<unknown>;

/** In milliseconds. A worker silent for so long may never come, as over a network that has stopped answering. */
const START_PERIOD = 4000;
/** In milliseconds. No parts take a weak phone so long, so the browser has stopped the worker, which it does not tell. */
const ANSWER_PERIOD = 15_000;
/** In milliseconds. The pages order their parts one after another, with only the loading of a logo in between. */
const IDLE_PERIOD = 5000;

const makes = new Map<string, Make>();
const waiting = new Map<number, (parts?: unknown) => void>();
let lastId = 0;
let startWorker: (() => Worker) | undefined;
let worker: Worker | undefined;
let watching: number | undefined;
let closing: number | undefined;

/**
 * Has `make` run in a worker, as the meshes take so long to make that the page would move in jerks beside it. It runs
 * on the spot where there is no worker.
 */
export function inWorkshop<Args extends unknown[], Parts>(
  name: string, make: (...args: Args) => Promise<Parts & Plain<Parts>>,
) {
  makes.set(name, make);

  return async (...args: Args) => {
    const parts = await orderParts(name, args) ?? await make(...args);
    // What the page does with them would add to the work that the answer has found going on
    await giveWay();

    return parts as Parts;
  };
}

/** Starts the worker ahead of the first order */
export function openWorkshop(start: () => Worker) {
  startWorker = start;
  getWorker();
}

/** Makes in the worker what the page has ordered. The memory goes to the page instead of being copied. */
export async function fillOrder(
  { id, name, args }: WorkshopOrder, send: (answer: WorkshopAnswer, memory: Transferable[]) => void,
) {
  try {
    const parts = await makes.get(name)!(...args);
    send({ id, parts }, [...findMemory(parts)]);
  } catch (err: unknown) {
    logDebugError('fillOrder', err);
    send({ id }, []);
  }
}

function orderParts(name: string, args: unknown[]) {
  const currentWorker = getWorker();
  if (!currentWorker) return undefined;

  return new Promise<unknown>((resolve) => {
    lastId++;
    waiting.set(lastId, resolve);
    if (!watching) watch(ANSWER_PERIOD);
    currentWorker.postMessage({ id: lastId, name, args } satisfies WorkshopOrder);
  });
}

function getWorker() {
  if (worker || !startWorker) return worker;

  try {
    worker = startWorker();
  } catch (err: unknown) {
    logDebugError('openWorkshop', err);
    startWorker = undefined;
    return undefined;
  }

  worker.onmessage = ({ data: { id, parts } }: MessageEvent<WorkshopAnswer>) => {
    if (id !== undefined) {
      waiting.get(id)?.(parts);
      waiting.delete(id);
    }
    if (waiting.size) watch(ANSWER_PERIOD);
    else stopWatching();
    closeWhenIdle();
  };
  worker.onerror = worker.onmessageerror = giveUpWorker;
  watch(START_PERIOD);
  closeWhenIdle();

  return worker;
}

/** Gives up the worker that stays silent for so long */
function watch(period: number) {
  stopWatching();
  watching = window.setTimeout(giveUpWorker, period);
}

function stopWatching() {
  window.clearTimeout(watching);
  watching = undefined;
}

function closeWhenIdle() {
  window.clearTimeout(closing);
  closing = window.setTimeout(() => {
    if (!waiting.size) closeWorker();
  }, IDLE_PERIOD);
}

function giveUpWorker() {
  startWorker = undefined;
  closeWorker();
  waiting.forEach((resolve) => resolve());
  waiting.clear();
}

function closeWorker() {
  stopWatching();
  worker?.terminate();
  worker = undefined;
}

function findMemory(parts: unknown, memory = new Set<ArrayBuffer>()) {
  if (ArrayBuffer.isView(parts)) memory.add(parts.buffer as ArrayBuffer);
  else if (parts && typeof parts === 'object') Object.values(parts).forEach((part) => findMemory(part, memory));

  return memory;
}
