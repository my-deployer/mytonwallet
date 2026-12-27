export const mockLang = { isRtl: false };
export const mockEnvironment = { isTouch: false };

jest.mock('../../hooks/useLang', () => ({
  __esModule: true,
  default: () => Object.assign((key: string) => key, { code: 'en', isRtl: mockLang.isRtl }),
}));

jest.mock('../../util/windowEnvironment', () => ({
  ...jest.requireActual('../../util/windowEnvironment'),
  get IS_TOUCH_ENV() {
    return mockEnvironment.isTouch;
  },
}));
