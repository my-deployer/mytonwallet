import '../../../tests/initFakeTimers';
import './testQrCodeMock';

import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';

import type { AccountType } from '../../global/types';

import { FUND_CONTENT_PROPS, setFundGlobal } from './testHelpers';

import Content from './Content';

describe('Fund address heading', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(1000);
    root.remove();
  });

  async function renderFund(type: AccountType) {
    setFundGlobal({ chains: ['ton', 'tron'], type });
    TeactDOM.render(<Content {...FUND_CONTENT_PROPS} />, root);
    await jest.advanceTimersByTimeAsync(100);
  }

  function getTextAboveAddress() {
    const field = Array.from(root.querySelectorAll('[title="Copy"]'))
      .find((element) => element.textContent === 'ton-address')!
      .parentElement!;

    return field.previousElementSibling?.textContent;
  }

  it('names the chain in a heading right above the address', async () => {
    await renderFund('mnemonic');

    expect(getTextAboveAddress()).toBe('My TON Address');
  });

  it('leaves out "My" on a view-only account', async () => {
    await renderFund('view');

    expect(getTextAboveAddress()).toBe('TON Address');
  });
});
