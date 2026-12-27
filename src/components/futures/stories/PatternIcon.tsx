import React from '../../../lib/teact/teact';

import type { PatternIconName } from './helpers/storyBackground';

// 24 × 24 line icons in the stroke of the app's icons
const PATTERN_LINE_ICONS: Record<Exclude<PatternIconName, 'alert' | 'percent'>, string> = {
  up: 'M3 16.5l5.5-5.5 4 4L21 6.5m0 0h-6m6 0v6',
  down: 'M3 7.5l5.5 5.5 4-4L21 17.5m0 0h-6m6 0v-6',
  infinity: 'M12 12c-2.1-2.8-4.1-4.2-6-4.2a4.2 4.2 0 1 0 0 8.4c1.9 0 3.9-1.4 6-4.2zm0 0c2.1 2.8 4.1 4.2 6 4.2'
    + 'a4.2 4.2 0 1 0 0-8.4c-1.9 0-3.9 1.4-6 4.2z',
  times: 'M5.5 5.5l13 13M18.5 5.5l-13 13',
};

/** An icon of a story's background pattern, drawn in a 24 × 24 box. The banner on the Futures home draws it too, so it
 * stays apart from the story scenes, which load only once the stories open */
export function renderPatternIcon(name: PatternIconName) {
  switch (name) {
    case 'alert':
      // A lone stroke carries less ink than the other glyphs, so the mark is taller and heavier to read as the same size
      return (
        <>
          <path d="M12 2.8v12" stroke-width="2.8" />
          <circle cx="12" cy="20.2" r="1.75" fill="#FFFFFF" stroke="none" />
        </>
      );
    case 'percent':
      return (
        <>
          <path d="M19 5L5 19" />
          <circle cx="6.8" cy="6.8" r="2.7" />
          <circle cx="17.2" cy="17.2" r="2.7" />
        </>
      );
    default:
      return <path d={PATTERN_LINE_ICONS[name]} />;
  }
}
