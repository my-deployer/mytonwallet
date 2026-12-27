import type { FC } from '../../../../lib/teact/teact';

import type { GlassShape, SceneProps } from '../scenes/StoryParts';
import type { PatternIconName, StoryPalette } from './storyBackground';
import type { MotionStop } from './storyMotion';

import { SCREEN_WIDTH } from './storyBackground';
import { SHARED_EASE_OUT } from './storyMotion';

import { DIRECTION_GROUP_HEIGHT, LongScene, ShortScene } from '../scenes/DirectionScene';
import FinaleScene, { FINALE_GROUP_HEIGHT } from '../scenes/FinaleScene';
import FundingScene, { FUNDING_GROUP_HEIGHT } from '../scenes/FundingScene';
import IntroScene, { INTRO_GROUP_HEIGHT } from '../scenes/IntroScene';
import LeverageScene, { LEVERAGE_GROUP_HEIGHT, LEVERAGE_PANEL_SHAPE } from '../scenes/LeverageScene';
import LiquidationScene, {
  LIQUIDATION_GRAY_STOPS, LIQUIDATION_GROUP_HEIGHT, LIQUIDATION_LAST_FILTER,
} from '../scenes/LiquidationScene';
import { CHART_CARD_SHAPE, HANDOFF_CARD_EXIT_DURATION, HANDOFF_EXIT_DURATION } from '../scenes/StoryParts';

export type StoryPageId = 'intro' | 'long' | 'short' | 'leverage' | 'liquidation' | 'funding' | 'finale';

/**
 * How a page takes over when the previous one runs out: it continues the same scene from where it is, or turns the
 * previous page's last frame into its own
 */
type StoryHandoffKind = 'continue' | 'frozen';

interface StoryPage {
  Scene: FC<SceneProps>;
  groupHeight: number;
  palette: StoryPalette;
  patternIcons: PatternIconName[];
  /** How strongly the white icons show, so they read the same on every background */
  patternOpacity: number;
  /** Motion of the background, beside the scene's own */
  backgroundStops?: MotionStop[];
  /** The filter the background ends with */
  lastBackgroundFilter?: string;
  handoff?: StoryHandoffKind;
  /** The page's card, which the next page's card turns from */
  card?: GlassShape;
  /** How the page's last frame leaves as the next page takes over */
  exitStops?: MotionStop[];
  exitOrigin?: string;
  /** The page's picture has controls the user can use */
  hasControls?: boolean;
}

const FADE_OUT_STOPS: MotionStop[] = [[0, { opacity: 1 }, SHARED_EASE_OUT], [HANDOFF_EXIT_DURATION, { opacity: 0 }]];

export const STORY_PAGES: Record<StoryPageId, StoryPage> = {
  intro: {
    Scene: IntroScene,
    groupHeight: INTRO_GROUP_HEIGHT,
    palette: 'blue',
    patternIcons: ['infinity', 'up', 'down'],
    patternOpacity: 0.37,
  },
  long: {
    Scene: LongScene,
    groupHeight: DIRECTION_GROUP_HEIGHT,
    palette: 'green',
    patternIcons: ['up'],
    patternOpacity: 0.625,
    handoff: 'continue',
  },
  short: {
    Scene: ShortScene,
    groupHeight: DIRECTION_GROUP_HEIGHT,
    palette: 'red',
    patternIcons: ['down'],
    patternOpacity: 0.618,
    handoff: 'continue',
    card: CHART_CARD_SHAPE,
    exitStops: FADE_OUT_STOPS,
  },
  leverage: {
    Scene: LeverageScene,
    groupHeight: LEVERAGE_GROUP_HEIGHT,
    palette: 'blue',
    patternIcons: ['times'],
    patternOpacity: 0.444,
    handoff: 'frozen',
    card: LEVERAGE_PANEL_SHAPE,
    exitStops: FADE_OUT_STOPS,
    hasControls: true,
  },
  liquidation: {
    Scene: LiquidationScene,
    groupHeight: LIQUIDATION_GROUP_HEIGHT,
    palette: 'red',
    patternIcons: ['alert'],
    patternOpacity: 0.402,
    backgroundStops: LIQUIDATION_GRAY_STOPS,
    lastBackgroundFilter: LIQUIDATION_LAST_FILTER,
    handoff: 'frozen',
    card: CHART_CARD_SHAPE,
    exitStops: FADE_OUT_STOPS,
  },
  funding: {
    Scene: FundingScene,
    groupHeight: FUNDING_GROUP_HEIGHT,
    palette: 'navy',
    patternIcons: ['percent'],
    patternOpacity: 0.216,
    handoff: 'frozen',
    exitStops: [
      [0, { opacity: 1, transform: 'scale(1)' }, SHARED_EASE_OUT],
      [HANDOFF_CARD_EXIT_DURATION, { opacity: 0, transform: 'scale(0.96)' }],
    ],
    // The card's center
    exitOrigin: `${SCREEN_WIDTH / 2}px ${FUNDING_GROUP_HEIGHT / 2}px`,
  },
  finale: {
    Scene: FinaleScene,
    groupHeight: FINALE_GROUP_HEIGHT,
    palette: 'blue',
    patternIcons: ['down', 'infinity', 'up'],
    patternOpacity: 0.37,
    handoff: 'frozen',
    hasControls: true,
  },
};
