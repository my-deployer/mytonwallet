import { getCanSaveSeveralFiles, shareFiles } from './share';

// The device a test runs on is set in `mockEnvironment`, which the mocked module keeps: other modules read it on import
jest.mock('./windowEnvironment', () => {
  const environment = { IS_IOS: false, IS_TOUCH_ENV: false };

  return Object.defineProperties({ ...jest.requireActual('./windowEnvironment'), mockEnvironment: environment }, {
    IS_IOS: { get: () => environment.IS_IOS },
    IS_TOUCH_ENV: { get: () => environment.IS_TOUCH_ENV },
  });
});
jest.mock('./schedulers', () => ({ ...jest.requireActual('./schedulers'), pause: () => Promise.resolve() }));

const { mockEnvironment } = jest.requireMock<{
  mockEnvironment: { IS_IOS: boolean; IS_TOUCH_ENV: boolean };
}>('./windowEnvironment');

const PICTURES = [1, 2, 3].map((index) => new File(['picture'], `${index}.jpg`, { type: 'image/jpeg' }));

describe('shareFiles', () => {
  const open = jest.fn();
  const clickLink = jest.fn();
  let share: jest.Mock | undefined;
  let canShare: jest.Mock | undefined;

  beforeEach(() => {
    open.mockClear();
    clickLink.mockClear();
    share = undefined;
    canShare = undefined;
    Object.assign(mockEnvironment, { IS_IOS: false, IS_TOUCH_ENV: false });
    Object.assign(URL, { createObjectURL: () => 'blob:picture', revokeObjectURL: jest.fn() });
    Object.defineProperty(navigator, 'share', { configurable: true, get: () => share });
    Object.defineProperty(navigator, 'canShare', { configurable: true, get: () => canShare });
    jest.spyOn(window, 'open').mockImplementation(open);
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(clickLink);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('gives all the files to the sharing UI of a touch device', async () => {
    Object.assign(mockEnvironment, { IS_IOS: true, IS_TOUCH_ENV: true });
    share = jest.fn().mockResolvedValue(undefined);
    canShare = jest.fn(() => true);

    await expect(shareFiles(PICTURES, 'My year')).resolves.toBe(true);
    expect(share).toHaveBeenCalledWith({ files: PICTURES, title: 'My year' });
    expect(open).not.toHaveBeenCalled();
  });

  it('downloads every file where there is no sharing UI', async () => {
    await expect(shareFiles(PICTURES)).resolves.toBe(true);
    expect(clickLink).toHaveBeenCalledTimes(3);
  });

  it('opens a single file on iOS with no sharing UI for files', async () => {
    Object.assign(mockEnvironment, { IS_IOS: true, IS_TOUCH_ENV: true });

    await expect(shareFiles([PICTURES[0]])).resolves.toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('gives several files nowhere on iOS with no sharing UI for files, as all but one would be blocked', async () => {
    Object.assign(mockEnvironment, { IS_IOS: true, IS_TOUCH_ENV: true });

    await expect(shareFiles(PICTURES)).resolves.toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it('gives several files nowhere on iOS when the sharing UI refuses to open', async () => {
    Object.assign(mockEnvironment, { IS_IOS: true, IS_TOUCH_ENV: true });
    share = jest.fn().mockRejectedValue(Object.assign(new Error('No user gesture'), { name: 'NotAllowedError' }));
    canShare = jest.fn(() => true);

    await expect(shareFiles(PICTURES)).resolves.toBe(false);
    expect(open).not.toHaveBeenCalled();
  });
});

describe('getCanSaveSeveralFiles', () => {
  let share: jest.Mock | undefined;
  let canShare: jest.Mock | undefined;

  beforeEach(() => {
    share = undefined;
    canShare = undefined;
    Object.assign(mockEnvironment, { IS_IOS: false, IS_TOUCH_ENV: false });
    Object.defineProperty(navigator, 'share', { configurable: true, get: () => share });
    Object.defineProperty(navigator, 'canShare', { configurable: true, get: () => canShare });
  });

  it('is so wherever files are downloaded', () => {
    expect(getCanSaveSeveralFiles('image/jpeg')).toBe(true);
  });

  it('is so on iOS only with a sharing UI that takes files', () => {
    Object.assign(mockEnvironment, { IS_IOS: true, IS_TOUCH_ENV: true });
    expect(getCanSaveSeveralFiles('image/jpeg')).toBe(false);

    share = jest.fn();
    canShare = jest.fn(() => false);
    expect(getCanSaveSeveralFiles('image/jpeg')).toBe(false);

    canShare = jest.fn(() => true);
    expect(getCanSaveSeveralFiles('image/jpeg')).toBe(true);
  });
});
