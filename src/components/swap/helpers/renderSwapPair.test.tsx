import React from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';

import { getTranslation } from '../../../util/langProvider';
import renderSwapPair from './renderSwapPair';

describe('renderSwapPair', () => {
  function getText(isRtl: boolean, symbolIn: string, symbolOut: string) {
    const lang = Object.assign(getTranslation.bind(undefined), { isRtl });
    const root = document.createElement('div');
    const pair = renderSwapPair(lang, symbolIn, symbolOut);
    TeactDOM.render(<span>{pair}</span>, root);

    return root.textContent;
  }

  it('reads the pair from left to right in a right-to-left language', () => {
    expect(getText(true, 'عملة', '$WIF')).toBe('Swap \u2066\u2066عملة\u2069 \u00A0\u2066$WIF\u2069\u2069');
  });

  it('reads two Arabic symbols from left to right in a left-to-right language', () => {
    expect(getText(false, 'عملة', 'نقد')).toBe('Swap \u2066عملة\u2069 \u00A0\u2066نقد\u2069');
  });

  it('adds no invisible marks to Latin symbols in a left-to-right language', () => {
    expect(getText(false, 'TON', '$WIF')).toBe('Swap TON \u00A0$WIF');
  });
});
