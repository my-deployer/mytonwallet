import type { WorkshopAnswer, WorkshopOrder } from './workshop';

jest.mock('./slices', () => ({ giveWay: () => Promise.resolve() }));

const make = jest.fn((side: number) => Promise.resolve({ area: side * side }));

class FakeWorker {
  onmessage?: (e: { data: WorkshopAnswer }) => void;
  onerror?: NoneToVoidFunction;
  readonly orders: WorkshopOrder[] = [];
  readonly terminate = jest.fn();

  postMessage(order: WorkshopOrder) {
    this.orders.push(order);
  }

  answer(index: number, parts?: unknown) {
    this.onmessage!({ data: { id: this.orders[index].id, parts } });
  }
}

let workshop: typeof import('./workshop');
let workers: FakeWorker[];
let makeSquare: typeof make;

beforeEach(async () => {
  jest.useFakeTimers();
  jest.resetModules();
  make.mockClear();
  workers = [];
  workshop = await import('./workshop');
  makeSquare = workshop.inWorkshop('square', make) as typeof make;
});

afterEach(() => {
  jest.useRealTimers();
});

function openWorkshop() {
  workshop.openWorkshop(() => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker as unknown as Worker;
  });
}

it('makes the parts on the spot without a worker', async () => {
  expect(await makeSquare(3)).toEqual({ area: 9 });
});

it('makes them on the spot where a worker cannot start', async () => {
  workshop.openWorkshop(() => {
    throw new Error('Blocked');
  });

  expect(await makeSquare(3)).toEqual({ area: 9 });
});

it('gets each order what the worker has made for it', async () => {
  openWorkshop();
  const [first, second] = [makeSquare(3), makeSquare(4)];
  expect(workers[0].orders).toEqual([
    { id: expect.any(Number), name: 'square', args: [3] }, { id: expect.any(Number), name: 'square', args: [4] },
  ]);

  workers[0].answer(1, { area: 16 });
  workers[0].answer(0, { area: 9 });

  expect(await Promise.all([first, second])).toEqual([{ area: 9 }, { area: 16 }]);
  expect(make).not.toHaveBeenCalled();
});

it('makes on the spot what the worker could not', async () => {
  openWorkshop();
  const parts = makeSquare(3);
  workers[0].answer(0);

  expect(await parts).toEqual({ area: 9 });
});

it('makes everything on the spot once the worker has broken down', async () => {
  openWorkshop();
  const parts = makeSquare(3);
  workers[0].onerror!();

  expect(await parts).toEqual({ area: 9 });
  expect(await makeSquare(4)).toEqual({ area: 16 });
  expect(workers).toHaveLength(1);
  expect(workers[0].terminate).toHaveBeenCalled();
});

it('makes the parts on the spot when the worker does not come for long', async () => {
  openWorkshop();
  const parts = makeSquare(3);
  jest.advanceTimersByTime(4000);

  expect(await parts).toEqual({ area: 9 });
  expect(workers[0].terminate).toHaveBeenCalled();
});

it('waits longer for a worker that has come, as the parts may take it long', async () => {
  openWorkshop();
  const parts = makeSquare(3);
  workers[0].onmessage!({ data: {} });
  jest.advanceTimersByTime(10_000);
  expect(workers[0].terminate).not.toHaveBeenCalled();
  workers[0].answer(0, { area: 9 });

  expect(await parts).toEqual({ area: 9 });
  expect(make).not.toHaveBeenCalled();
});

it('makes the parts on the spot once a worker that has come falls silent, and starts another later', async () => {
  openWorkshop();
  const [first, second] = [makeSquare(3), makeSquare(4)];
  workers[0].onmessage!({ data: {} });
  jest.advanceTimersByTime(10_000);
  workers[0].answer(0, { area: 9 });
  jest.advanceTimersByTime(10_000);
  expect(workers[0].terminate).not.toHaveBeenCalled();

  jest.advanceTimersByTime(5000);
  expect(await Promise.all([first, second])).toEqual([{ area: 9 }, { area: 16 }]);
  expect(make.mock.calls).toEqual([[4]]);
  expect(workers[0].terminate).toHaveBeenCalled();

  openWorkshop();
  expect(workers).toHaveLength(2);
});

it('does not wait for ever for what it orders from a worker that has been idle', async () => {
  openWorkshop();
  workers[0].onmessage!({ data: {} });
  jest.advanceTimersByTime(4000);
  const parts = makeSquare(3);
  jest.advanceTimersByTime(15_000);

  expect(await parts).toEqual({ area: 9 });
});

it('closes the worker once nothing has been ordered for a while, and starts it for the next order', async () => {
  openWorkshop();
  const parts = makeSquare(3);
  workers[0].onmessage!({ data: {} });
  jest.advanceTimersByTime(6000);
  expect(workers[0].terminate).not.toHaveBeenCalled();

  workers[0].answer(0, { area: 9 });
  await parts;
  jest.runOnlyPendingTimers();
  expect(workers[0].terminate).toHaveBeenCalled();

  void makeSquare(4);
  expect(workers).toHaveLength(2);
  expect(workers[1].orders).toHaveLength(1);
});

it('fills an order in the worker and hands over the memory of its meshes', async () => {
  const vertices = new Float32Array([1, 2]);
  const mesh = { vertices, indices: new Uint32Array([0]) };
  workshop.inWorkshop('pair', () => Promise.resolve({ meshes: [mesh, mesh], count: 2 }));

  const send = jest.fn();
  await workshop.fillOrder({ id: 7, name: 'pair', args: [] }, send);

  expect(send.mock.calls).toEqual([
    [{ id: 7, parts: { meshes: [mesh, mesh], count: 2 } }, [mesh.vertices.buffer, mesh.indices.buffer]],
  ]);
});

it('answers without parts an order that fails', async () => {
  workshop.inWorkshop('broken', () => Promise.reject(new Error('Broken')));

  const send = jest.fn();
  await workshop.fillOrder({ id: 7, name: 'broken', args: [] }, send);

  expect(send.mock.calls).toEqual([[{ id: 7 }, []]]);
});

it('answers without parts an order whose parts cannot leave the worker', async () => {
  workshop.inWorkshop('stuck', () => Promise.resolve({ count: 1 }));
  const send = jest.fn().mockImplementationOnce(() => {
    throw new Error('DataCloneError');
  });
  await workshop.fillOrder({ id: 7, name: 'stuck', args: [] }, send);

  expect(send).toHaveBeenLastCalledWith({ id: 7 }, []);
});
