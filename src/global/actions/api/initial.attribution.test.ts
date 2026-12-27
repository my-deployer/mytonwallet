import './initial';

import type { GlobalState } from '../../types';

import * as config from '../../../config';
import * as environment from '../../../util/windowEnvironment';
import { callApi, initApi } from '../../../api';
import { addActionHandler, getGlobal } from '../../index';
import { INITIAL_STATE } from '../../initialState';

jest.mock('../../../api', () => ({ callApi: jest.fn(), initApi: jest.fn() }));
jest.mock('../../helpers/auth', () => ({ removeTemporaryAccount: jest.fn() }));
jest.mock('../../index', () => ({
  addActionHandler: jest.fn(), getGlobal: jest.fn(), setGlobal: jest.fn(),
}));

afterEach(() => {
  jest.restoreAllMocks();
  window.history.replaceState({}, '', '/');
});

describe('shell launch attribution', () => {
  async function launch(query: string, hasAccounts = false, platform = 'electron') {
    jest.replaceProperty(config, 'IS_EXTENSION', platform === 'extension');
    jest.replaceProperty(environment, 'IS_ELECTRON', platform === 'electron');
    jest.replaceProperty(environment, 'IS_WEB', false);
    jest.mocked(callApi).mockResolvedValue(undefined);
    jest.mocked(initApi).mockReset();
    const global = {
      ...INITIAL_STATE,
      isDerivationsSynced: true,
      ...(hasAccounts && { accounts: { byId: { '0-mainnet': { type: 'view', byChain: {} } } } }),
    } as GlobalState;
    jest.mocked(getGlobal).mockReturnValue(global);
    window.history.replaceState({}, '', `/index.html${query}`);
    const handler = jest.mocked(addActionHandler).mock.calls
      .find(([action]) => action === 'initApi')![1] as (state: GlobalState, actions: AnyLiteral) => unknown;
    await handler(global, { apiUpdate: jest.fn() });
    return jest.mocked(initApi).mock.calls[0][1];
  }

  it('ignores an unverified extension popup query even without accounts', async () => {
    const args = await launch('?utm_source=partner&attribution_referrer=news.example', false, 'extension');
    expect(args.channel).toBeUndefined();
    expect(args.referrerDomain).toBeUndefined();
  });

  it('passes only a normalized outer source and bounded campaign metadata', async () => {
    const args = await launch('?utm_source=Partner&utm_campaign=launch&utm_content=x%00y&uri=wc%3Aprivate');
    expect(args).toMatchObject({ channel: 'partner', attributionKind: 'utm', utmCampaign: 'launch' });
    expect(args.utmContent).toBeUndefined();
    expect(JSON.stringify(args)).not.toContain('private');
  });

  it('accepts a transported external hostname without reading browser history or cookies', async () => {
    const cookie = jest.spyOn(document, 'cookie', 'get');
    const referrer = jest.spyOn(document, 'referrer', 'get');
    expect(await launch('?attribution_referrer=News.Example')).toMatchObject({
      channel: '', attributionKind: 'referrer', referrerDomain: 'news.example',
    });
    expect(cookie).not.toHaveBeenCalled();
    expect(referrer).not.toHaveBeenCalled();
  });

  it('ignores a startup tag when an account already exists', async () => {
    const args = await launch('?utm_source=partner', true);
    expect(args.channel).toBeUndefined();
  });

  it.each(['', '?r=partner', '?attribution_referrer=get.mywallet.io', '?utm_source=bad%20value',
    '?utm_source=tc&utm_source=other', '?uri=wc%3Ax%3Futm_source%3Dpartner'])(
    'does not manufacture a source for %s', async (query) => {
      const args = await launch(query);
      expect(args.channel).toBeUndefined();
      expect(args.referrerDomain).toBeUndefined();
    },
  );
});
