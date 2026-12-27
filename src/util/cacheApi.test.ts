describe('clearLegacyCaches', () => {
  const originalCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');

  afterEach(() => {
    jest.resetModules();
    if (originalCaches) Object.defineProperty(globalThis, 'caches', originalCaches);
    else Reflect.deleteProperty(globalThis, 'caches');
  });

  it('deletes the caches from before the rename of the brand and keeps the others', async () => {
    const names = new Set([
      'mtw-image', 'mtw-lang-', 'mtw-lang-452', 'mtw-lang-453', 'mywallet-image', 'mywallet-lang-453', 'explorer-image',
    ]);
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: {
        keys: () => Promise.resolve([...names]),
        delete: (name: string) => Promise.resolve(names.delete(name)),
      },
    });
    const { clearLegacyCaches } = await import('./cacheApi');

    await clearLegacyCaches();

    expect([...names]).toEqual(['mywallet-image', 'mywallet-lang-453', 'explorer-image']);
  });
});
