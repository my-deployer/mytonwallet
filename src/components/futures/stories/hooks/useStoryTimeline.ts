import { useLayoutEffect, useRef } from '../../../../lib/teact/teact';

import type { MotionTrack, StoryMotion } from '../helpers/storyMotion';

import { buildKeyframes, STORY_DURATION_MS, STORY_DURATION_S } from '../helpers/storyMotion';

import useLastCallback from '../../../../hooks/useLastCallback';

const ANIMATION_OPTIONS: KeyframeAnimationOptions = { duration: STORY_DURATION_MS, fill: 'both' };

/**
 * The scene's animations as one timeline from its first frame: they pause together and, when motion is off, all stand
 * at their last frame. `start` is called once the scene is laid out, in the measure phase, and returns the writes that
 * start the animations. `getTime` tells where the timeline stands, in seconds.
 */
export default function useStoryTimeline(isPaused: boolean, isStatic: boolean) {
  const tracksRef = useRef(new Map<Element, MotionTrack>());
  const animationsRef = useRef<Animation[]>([]);

  const motion: StoryMotion = useLastCallback((track: MotionTrack) => (element?: Element) => {
    if (element) tracksRef.current.set(element, track);
  });

  const applyPlayback = useLastCallback(() => {
    animationsRef.current.forEach((animation) => {
      if (isStatic) {
        animation.pause();
        animation.currentTime = STORY_DURATION_MS;
      } else if (isPaused) {
        animation.pause();
      } else if (animation.playState === 'paused') {
        animation.play();
      }
    });
  });

  // Tracks that follow measured text read the layout here
  const start = useLastCallback(() => {
    const keyframesByElement = Array.from(tracksRef.current, ([element, track]) => (
      [element, buildKeyframes(typeof track === 'function' ? track() : track)] as const
    ));

    return () => {
      animationsRef.current = keyframesByElement.map(([element, keyframes]) => (
        element.animate(keyframes, ANIMATION_OPTIONS)
      ));
      applyPlayback();
    };
  });

  const getTime = useLastCallback(() => {
    if (isStatic) return STORY_DURATION_S;

    return Number(animationsRef.current[0]?.currentTime ?? 0) / 1000;
  });

  useLayoutEffect(() => () => {
    animationsRef.current.forEach((animation) => animation.cancel());
    animationsRef.current = [];
  }, []);

  useLayoutEffect(() => {
    applyPlayback();
  }, [isPaused, isStatic, applyPlayback]);

  return { motion, start, getTime };
}
