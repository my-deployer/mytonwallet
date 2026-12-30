import type { GlassArtwork, GlassBoard, GlassMoment } from '../glass/artwork';
import type { GlassFonts } from '../glass/typesetter';

import { RecapStudio } from './studio';

let mockIsDone = true;
const mockRenderer = {
  getIsReady: jest.fn(),
  markWork: () => () => mockIsDone,
  prepare: jest.fn(),
  draw: jest.fn(),
  destroy: jest.fn(),
};

jest.mock('../../../util/logs', () => ({ logDebugError: jest.fn() }));
jest.mock('../workshop.worker?worker', () => ({ __esModule: true, default: jest.fn() }), { virtual: true });
jest.mock('../glass/typesetter', () => ({ GlassTypesetter: class {} }));
jest.mock('../glass/renderer', () => ({ GlassRenderer: jest.fn(() => ({ ...mockRenderer })) }));

beforeEach(() => {
  jest.useFakeTimers();
  mockRenderer.getIsReady.mockReset().mockReturnValue(true);
  mockIsDone = true;
  mockRenderer.prepare.mockReset();
  mockRenderer.draw.mockReset();
});

it('does not hold up the page while the driver compiles', () => {
  mockRenderer.getIsReady.mockReturnValue(false);
  const studio = createStudio();

  expect(studio.getIsReady()).toBe(false);
  expect(mockRenderer.prepare).not.toHaveBeenCalled();
  expect(studio.canDraw).toBe(true);
});

it('gets ready for the first frame once the driver is done', () => {
  const studio = createStudio();

  expect(studio.getIsReady()).toBe(true);
  expect(mockRenderer.prepare).toHaveBeenCalled();
});

it('has the pages shown without pictures on a device that does not take the shaders', () => {
  mockRenderer.prepare.mockImplementation(() => {
    throw new Error('Shader body failed');
  });
  const studio = createStudio();
  studio.onContextChange = jest.fn();

  expect(studio.getIsReady()).toBe(false);
  expect(studio.canDraw).toBe(false);
  expect(studio.onContextChange).toHaveBeenCalledTimes(1);
});

it('is warm once the device has done its first work', async () => {
  mockRenderer.getIsReady.mockReturnValue(false);
  mockIsDone = false;
  const onWarm = jest.fn();
  void createStudio().warmUp().then(onWarm);
  await jest.advanceTimersByTimeAsync(100);
  expect(mockRenderer.draw).not.toHaveBeenCalled();

  mockRenderer.getIsReady.mockReturnValue(true);
  await jest.advanceTimersByTimeAsync(100);
  expect(mockRenderer.prepare).toHaveBeenCalled();
  expect(onWarm).not.toHaveBeenCalled();

  mockIsDone = true;
  await jest.advanceTimersByTimeAsync(10);
  expect(mockRenderer.draw).toHaveBeenCalled();
  expect(onWarm).toHaveBeenCalled();
});

it('keeps the user waiting for a slow device no longer than a second', async () => {
  mockRenderer.getIsReady.mockReturnValue(false);
  const onWarm = jest.fn();
  void createStudio().warmUp().then(onWarm);
  await jest.advanceTimersByTimeAsync(900);
  expect(onWarm).not.toHaveBeenCalled();

  await jest.advanceTimersByTimeAsync(200);
  expect(onWarm).toHaveBeenCalled();
});

it('waits for the work sent to the device, but not past the deadline', async () => {
  const studio = createStudio();
  mockIsDone = false;
  const deadline = performance.now() + 500;
  const onDone = jest.fn();
  void studio.finishWork(() => performance.now() >= deadline).then(onDone);
  await jest.advanceTimersByTimeAsync(400);
  expect(onDone).not.toHaveBeenCalled();

  await jest.advanceTimersByTimeAsync(200);
  expect(onDone).toHaveBeenCalled();
});

it('does not have a page drawn that its first work would wipe', async () => {
  mockRenderer.getIsReady.mockReturnValue(false);
  const studio = createStudio();
  void studio.warmUp();
  await jest.advanceTimersByTimeAsync(3);
  mockRenderer.getIsReady.mockReturnValue(true);
  expect(studio.getIsReady()).toBe(false);

  await jest.advanceTimersByTimeAsync(10);
  expect(mockRenderer.draw).toHaveBeenCalled();
  expect(studio.getIsReady()).toBe(true);
});

it('has the pages drawn late on a device that was not ready in time', async () => {
  mockRenderer.getIsReady.mockReturnValue(false);
  const studio = createStudio();
  void studio.warmUp();
  await jest.advanceTimersByTimeAsync(1100);
  mockRenderer.getIsReady.mockReturnValue(true);

  expect(studio.getIsReady()).toBe(true);
});

it('makes the device ready once', async () => {
  const studio = createStudio();
  await studio.warmUp();
  const drawCount = mockRenderer.draw.mock.calls.length;
  await Promise.all([studio.warmUp(), studio.warmUp()]);

  expect(drawCount).toBeGreaterThan(0);
  expect(mockRenderer.draw).toHaveBeenCalledTimes(drawCount);
});

it('sends the device its first work in pieces, each only once the page is at rest', async () => {
  let isAtRest = true;
  const waitForRest = async () => {
    while (!isAtRest) await new Promise((resolve) => setTimeout(resolve, 5));
  };
  mockRenderer.draw.mockImplementation(() => {
    isAtRest = false;
  });
  const onWarm = jest.fn();
  void createStudio().warmUp(waitForRest).then(onWarm);

  // The page moves for longer than the user would wait for the device after a tap
  for (let count = 1; count < 6; count++) {
    await jest.advanceTimersByTimeAsync(2000);
    expect(mockRenderer.draw).toHaveBeenCalledTimes(count);
    isAtRest = true;
  }
  await jest.advanceTimersByTimeAsync(100);
  expect(mockRenderer.draw).toHaveBeenCalledTimes(6);
  expect(onWarm).toHaveBeenCalled();
});

it('keeps the user who comes in the middle of its first work waiting no longer than a second', async () => {
  mockIsDone = false;
  const studio = createStudio();
  void studio.warmUp(() => undefined);
  await jest.advanceTimersByTimeAsync(300);
  const onWarm = jest.fn();
  void studio.warmUp().then(onWarm);
  await jest.advanceTimersByTimeAsync(900);
  expect(onWarm).not.toHaveBeenCalled();

  await jest.advanceTimersByTimeAsync(200);
  expect(onWarm).toHaveBeenCalled();
  expect(studio.getIsReady()).toBe(true);
});

it('makes the device ready anew once it has given back what it had taken away', async () => {
  const studio = createStudio();
  await studio.warmUp();
  studio.canvas.dispatchEvent(new Event('webglcontextlost'));
  studio.canvas.dispatchEvent(new Event('webglcontextrestored'));
  mockRenderer.draw.mockClear();
  await studio.warmUp();

  expect(mockRenderer.draw).toHaveBeenCalled();
});

it('leaves the first work on what it has been given back to those who come for it then', async () => {
  let resume: NoneToVoidFunction | undefined;
  const studio = createStudio();
  void studio.warmUp(() => (resume ? undefined : new Promise((resolve) => {
    resume = resolve;
  })));
  await jest.advanceTimersByTimeAsync(10);
  studio.canvas.dispatchEvent(new Event('webglcontextlost'));
  studio.canvas.dispatchEvent(new Event('webglcontextrestored'));
  mockIsDone = false;
  void studio.warmUp();
  resume!();
  await jest.advanceTimersByTimeAsync(500);
  expect(studio.getIsReady()).toBe(false);

  mockIsDone = true;
  await jest.advanceTimersByTimeAsync(100);
  expect(mockRenderer.draw).toHaveBeenCalledTimes(6);
  expect(studio.getIsReady()).toBe(true);
});

it('stops its first work when it is destroyed', async () => {
  let resume!: NoneToVoidFunction;
  const studio = createStudio();
  studio.onContextChange = jest.fn();
  const warmingUp = studio.warmUp(() => new Promise((resolve) => {
    resume = resolve;
  }));
  await jest.advanceTimersByTimeAsync(10);
  studio.destroy();
  resume();
  await warmingUp;

  expect(mockRenderer.draw).not.toHaveBeenCalled();
  expect(studio.onContextChange).not.toHaveBeenCalled();
});

it('has the pages shown without pictures on a device that fails its first work', async () => {
  mockRenderer.draw.mockImplementation(() => {
    throw new Error('Out of memory');
  });
  const studio = createStudio();
  studio.onContextChange = jest.fn();
  await studio.warmUp();

  expect(studio.canDraw).toBe(false);
  expect(studio.onContextChange).toHaveBeenCalledTimes(1);
});

it('does not wait for a device that cannot draw', async () => {
  mockRenderer.prepare.mockImplementation(() => {
    throw new Error('Shader body failed');
  });
  const onWarm = jest.fn();
  void createStudio().warmUp().then(onWarm);
  await jest.advanceTimersByTimeAsync(10);

  expect(onWarm).toHaveBeenCalled();
});

it('is done with a device that fails in the middle of the stories', () => {
  const studio = createStudio();
  studio.onContextChange = jest.fn();
  expect(drawPage(studio)).toBe(true);
  expect(studio.canDraw).toBe(true);

  mockRenderer.draw.mockImplementation(() => {
    throw new Error('Out of memory');
  });
  expect(drawPage(studio)).toBe(false);
  expect(studio.canDraw).toBe(false);
  expect(studio.onContextChange).toHaveBeenCalledTimes(1);

  expect(drawPage(studio)).toBe(false);
});

function drawPage(studio: RecapStudio) {
  return studio.draw(
    { createFrame: jest.fn() } as unknown as GlassArtwork,
    {} as GlassMoment,
    { getStage: jest.fn() } as unknown as GlassBoard,
  );
}

function createStudio() {
  return new RecapStudio(Promise.resolve({} as GlassFonts), false);
}
