import type { UiAddon } from '../addons';
import type { NavigationTab } from '../global/types';

import { getDefaultNavigationTabOrder, resolveNavigationTabOrder } from './navigationTabOrder';

describe('resolveNavigationTabOrder', () => {
  it('keeps the stored order, drops unknown and repeated tabs and appends the missing ones', () => {
    const stored = ['agent', 'portfolio', 'wallet', 'agent'] as NavigationTab[];

    expect(resolveNavigationTabOrder(stored, true))
      .toEqual(['agent', 'wallet', 'market', 'news', 'futures', 'explore', 'settings']);
  });

  it('hides Futures even when a stored order puts it first', () => {
    expect(resolveNavigationTabOrder(['futures', 'wallet']))
      .toEqual(['wallet', 'market', 'news', 'agent', 'explore', 'settings']);
  });

  it('puts News right after Market in an order stored before it, and keeps it where the user moved it', () => {
    expect(resolveNavigationTabOrder(['agent', 'market', 'wallet', 'explore', 'settings']))
      .toEqual(['agent', 'market', 'news', 'wallet', 'explore', 'settings']);
    expect(resolveNavigationTabOrder(['news', 'agent', 'market', 'wallet', 'explore', 'settings']))
      .toEqual(['news', 'agent', 'market', 'wallet', 'explore', 'settings']);
  });

  it('falls back to the default order', () => {
    expect(resolveNavigationTabOrder(undefined, true, true))
      .toEqual(getDefaultNavigationTabOrder());
  });

  it('puts an addon tab after the first of its anchors, once the configuration turns it on', () => {
    const addonTab = 'extra' as NavigationTab;
    const mockAddons = (isPerpsSupported: boolean) => {
      jest.doMock('../config', () => ({ ...jest.requireActual('../config'), IS_PERPS_SUPPORTED: isPerpsSupported }));
      jest.doMock('../addons', () => {
        const addon = { id: addonTab, tab: { anchors: ['futures', 'news', 'market'] } };
        return { getUiAddon: () => addon };
      });
      return jest.requireActual<typeof import('./navigationTabOrder')>('./navigationTabOrder');
    };

    jest.isolateModules(() => {
      const withFutures = mockAddons(true);

      expect(withFutures.resolveNavigationTabOrder(
        ['settings', 'futures', 'market', 'wallet', 'explore', 'agent'], true, true,
      )).toEqual(['settings', 'futures', addonTab, 'market', 'news', 'wallet', 'explore', 'agent']);
      expect(withFutures.resolveNavigationTabOrder(
        ['settings', 'futures', 'market', 'wallet', 'explore', 'agent'], true,
      )).toEqual(['settings', 'futures', 'market', 'news', 'wallet', 'explore', 'agent']);
    });
    jest.isolateModules(() => {
      const withoutFutures = mockAddons(false);

      expect(withoutFutures.resolveNavigationTabOrder(
        ['settings', 'market', 'wallet', 'explore', 'agent'], false, true,
      )).toEqual(['settings', 'market', 'news', addonTab, 'wallet', 'explore', 'agent']);
    });
  });

  it('leaves out the tab of an addon its build leaves out, even once the configuration turns it on', () => {
    jest.dontMock('../addons');
    jest.dontMock('../config');
    jest.isolateModules(() => {
      const { setUiAddons } = jest.requireActual<typeof import('../addons')>('../addons');
      setUiAddons([{ id: 'extra', isBuilt: false, tab: { anchors: ['market'] } } as unknown as UiAddon]);
      const { resolveNavigationTabOrder: resolve, getDefaultNavigationTabOrder: getDefault } = jest
        .requireActual<typeof import('./navigationTabOrder')>('./navigationTabOrder');

      expect(getDefault()).not.toContain('extra');
      expect(resolve(['wallet', 'market', 'settings'], true, true)).not.toContain('extra');
    });
  });
});
