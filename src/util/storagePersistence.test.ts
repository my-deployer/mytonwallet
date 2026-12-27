type FakeStorage = Partial<Pick<typeof navigator.storage, 'persist' | 'persisted'>>;
type Environment = { isWeb?: boolean; isExplorer?: boolean };

async function request(storage: FakeStorage | undefined, { isWeb = true, isExplorer = false }: Environment = {}) {
  Object.defineProperty(navigator, 'storage', { value: storage, configurable: true });
  jest.resetModules();
  jest.doMock('./windowEnvironment', () => ({ IS_WEB: isWeb }));
  jest.doMock('../config', () => ({ ...jest.requireActual('../config'), IS_EXPLORER: isExplorer }));

  await (await import('./storagePersistence')).requestPersistentStorage();
}

describe('requestPersistentStorage', () => {
  it('asks the browser to keep the storage of the site', async () => {
    const storage = { persisted: jest.fn(() => Promise.resolve(false)), persist: jest.fn(() => Promise.resolve(true)) };

    await request(storage);

    expect(storage.persist).toHaveBeenCalledTimes(1);
  });

  it('does not ask again once the storage is persistent', async () => {
    const storage = { persisted: jest.fn(() => Promise.resolve(true)), persist: jest.fn(() => Promise.resolve(true)) };

    await request(storage);

    expect(storage.persist).not.toHaveBeenCalled();
  });

  it.each([
    ['outside the web', { isWeb: false }],
    ['in Explorer', { isExplorer: true }],
  ])('does not ask %s', async (_, environment) => {
    const storage = { persisted: jest.fn(() => Promise.resolve(false)), persist: jest.fn(() => Promise.resolve(true)) };

    await request(storage, environment);

    expect(storage.persisted).not.toHaveBeenCalled();
    expect(storage.persist).not.toHaveBeenCalled();
  });

  it.each([
    ['has no storage manager', undefined],
    ['refuses the request', {
      persisted: () => Promise.resolve(false),
      persist: () => Promise.reject(new DOMException('Denied', 'NotAllowedError')),
    }],
  ])('goes on when the browser %s', async (_, storage) => {
    await expect(request(storage)).resolves.toBeUndefined();
  });
});
