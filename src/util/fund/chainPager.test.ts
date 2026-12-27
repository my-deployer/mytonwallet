import '../../../tests/initFakeTimers';

import type { ApiChain } from '../../api/types';

import { scrollViewport } from '../../../tests/helpers/snapCarouselGestures';
import { getQrPose, startChainPager } from './chainPager';

describe('chain pager alignment', () => {
  it('keeps the current artwork for an absent chain and a jump refused during a drag', async () => {
    const chains: ApiChain[] = ['bitcoin', 'ton', 'tron'];
    const viewport = document.createElement('div');
    const artworkLayer = document.createElement('div');
    const onLeavingChainChange = jest.fn();
    Object.defineProperty(viewport, 'clientWidth', { value: 300 });

    chains.forEach(() => {
      viewport.append(document.createElement('div'));
      artworkLayer.append(document.createElement('div'));
    });

    const pager = startChainPager({
      viewport,
      artworkLayer,
      chains,
      startChain: 'tron',
      snapDisabledClassName: 'snapDisabled',
      getQrItem: () => undefined,
      getIsMotionDisabled: () => false,
      onSelectedChange: jest.fn(),
      onLeavingChainChange,
      onMovingChange: jest.fn(),
      onSettle: jest.fn(),
    });

    try {
      expect(pager.alignTo('tron')).toBe(true);
      pager.alignTo('ethereum');
      pager.startMouseDrag();
      scrollViewport(viewport, 550);
      expect(pager.alignTo('bitcoin')).toBe(false);

      await jest.advanceTimersByTimeAsync(100);
      expect(viewport.scrollLeft).toBe(550);
      expect(onLeavingChainChange).not.toHaveBeenCalled();
    } finally {
      pager.stop();
    }
  });
});

describe('getQrPose', () => {
  it('keeps the centered QR code at full size and opacity', () => {
    expect(getQrPose(0, '0px')).toEqual({
      transform: 'perspective(40rem) translateX(0px) rotateY(0deg) scale(1)',
      opacity: '1',
    });
  });

  it('turns the outgoing QR code and fades it halfway', () => {
    expect(getQrPose(-0.5, '40px')).toEqual({
      transform: 'perspective(40rem) translateX(40px) rotateY(5deg) scale(0.75)',
      opacity: '0.625',
    });
  });

  it('brings a distant QR code in from the right at half size', () => {
    expect(getQrPose(1, '16rem')).toEqual({
      transform: 'perspective(40rem) translateX(16rem) rotateY(-10deg) scale(0.5)',
      opacity: '0.25',
    });
  });
});
