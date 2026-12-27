import React, { memo, useMemo } from '../../../../lib/teact/teact';
import { withGlobal } from '../../../../global';

import type { PerpsState } from '../../../../global/types';
import type { MotionStop } from '../helpers/storyMotion';
import type { SceneProps, StoryMarket } from './StoryParts';

import { findMarketByTickers } from '../../../../global/helpers/perps';
import buildClassName from '../../../../util/buildClassName';
import buildStyle from '../../../../util/buildStyle';
import { formatPercent, formatSignedPercent } from '../../../../util/formatNumber';
import { buildFadeInStops, SHARED_EASE_OUT } from '../helpers/storyMotion';

import useLang from '../../../../hooks/useLang';
import useLastCallback from '../../../../hooks/useLastCallback';

import {
  CARD_LOOK, GlassSurface, GROUP_WIDTH, StoryGroup, SURFACE_GAP,
} from './StoryParts';

import styles from './Scene.module.scss';

import bitcoinLogoUrl from '../../../../assets/blockchain/chain_bitcoin.svg';
import bnbLogoUrl from '../../../../assets/blockchain/chain_bnb.svg';
import ethereumLogoUrl from '../../../../assets/blockchain/chain_ethereum.svg';
import hyperliquidLogoUrl from '../../../../assets/blockchain/chain_hyperliquid.svg';
import solanaLogoUrl from '../../../../assets/blockchain/chain_solana.svg';
import gramLogoUrl from '../../../../assets/futures/stories/gram.svg';

// Token names are the same in every language. Each tile is a market of the catalogue, by its tickers there: Gram trades
// as GRAM, on a builder's book, or as TON.
const FINALE_MARKETS = [
  { name: 'Bitcoin', logoUrl: bitcoinLogoUrl, tickers: ['BTC'] },
  { name: 'Ethereum', logoUrl: ethereumLogoUrl, tickers: ['ETH'] },
  { name: 'Solana', logoUrl: solanaLogoUrl, tickers: ['SOL'] },
  { name: 'Gram', logoUrl: gramLogoUrl, tickers: ['GRAM', 'TON'] },
  { name: 'Hyperliquid', logoUrl: hyperliquidLogoUrl, tickers: ['HYPE'] },
  { name: 'BNB', logoUrl: bnbLogoUrl, tickers: ['BNB'] },
];
// The market rows show a smaller change as no change, which has no direction to show
const ZERO_CHANGE_THRESHOLD = 0.05;
const COLUMN_COUNT = 3;
const DIVIDER_HEIGHT = 22;
const GRID_TOP = DIVIDER_HEIGHT + SURFACE_GAP;
const TILE_SIZE = (GROUP_WIDTH - (COLUMN_COUNT - 1) * SURFACE_GAP) / COLUMN_COUNT;
const GRID_HEIGHT = 2 * TILE_SIZE + SURFACE_GAP;
export const FINALE_GROUP_HEIGHT = GRID_TOP + GRID_HEIGHT;

// The scene's own beats leave a moment after the hand-off from the previous page
const TIMELINE_SHIFT = 0.6;
const DIVIDER_STOPS = buildFadeInStops(0.2 + TIMELINE_SHIFT, 0.25, SHARED_EASE_OUT);
const TILE_IN_AT = 0.35 + TIMELINE_SHIFT;
const TILE_STAGGER = 0.06;
const TILE_IN_DURATION = 0.3;

interface StateProps {
  catalogue?: PerpsState['market'];
  liveContextById?: PerpsState['liveContextById'];
}

function FinaleScene({
  motion, isRtl, handoff, controls, catalogue, liveContextById,
}: SceneProps & StateProps) {
  const lang = useLang();
  const assets = useMemo(() => (
    FINALE_MARKETS.map(({ tickers }) => findMarketByTickers(catalogue?.assets, tickers))
  ), [catalogue]);

  const handleTileClick = useLastCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    controls!.onMarketSelect(e.currentTarget.dataset.assetId!);
  });

  return (
    <StoryGroup motion={motion} height={FINALE_GROUP_HEIGHT} noEntrance={Boolean(handoff)}>
      <div ref={motion(DIVIDER_STOPS)} className={styles.marketDivider}>
        <span className={styles.marketDividerLine} />
        <span>{lang('Futures Market')}</span>
        <span className={styles.marketDividerLine} />
      </div>
      {/* The whole grid turns into the onboarding banner's Bitcoin card as the stories close into the banner */}
      <div
        className={styles.finaleGrid}
        style={buildStyle(`top: ${GRID_TOP}px`, `width: ${GROUP_WIDTH}px`, `height: ${GRID_HEIGHT}px`)}
        data-story-part="card"
        data-story-unlike
      >
        {FINALE_MARKETS.map(({ name, logoUrl }, i) => {
          const column = i % COLUMN_COUNT;
          const x = column * (TILE_SIZE + SURFACE_GAP);
          const asset = assets[i];
          const change = asset && (liveContextById?.[asset.id] ?? asset.context).percentChange24h;
          const market = asset && change !== undefined ? { assetId: asset.id, change } : undefined;
          const label = market && hasChangeDirection(market.change)
            ? `${name} ${formatSignedPercent(market.change)}`
            : name;

          return (
            <GlassSurface
              x={isRtl ? GROUP_WIDTH - x - TILE_SIZE : x}
              y={Math.floor(i / COLUMN_COUNT) * (TILE_SIZE + SURFACE_GAP)}
              width={TILE_SIZE}
              height={TILE_SIZE}
              look={CARD_LOOK}
              elementRef={motion(buildTileStops(TILE_IN_AT + TILE_STAGGER * i))}
            >
              {market ? (
                <button
                  type="button"
                  className={buildClassName(styles.tileContent, styles.storyControl, styles.tileButton)}
                  data-asset-id={market.assetId}
                  aria-label={label}
                  onClick={handleTileClick}
                >
                  {renderTile(name, logoUrl, market)}
                </button>
              ) : (
                <div className={styles.tileContent}>{renderTile(name, logoUrl)}</div>
              )}
            </GlassSurface>
          );
        })}
      </div>
    </StoryGroup>
  );
}

// The change as the market rows show it, in the stories' own colors
function renderTile(name: string, logoUrl: string, market?: StoryMarket) {
  const change = market?.change;
  const hasDirection = change !== undefined && hasChangeDirection(change);
  const isRising = hasDirection && change >= 0;

  return (
    <>
      <img src={logoUrl} alt="" className={styles.tileLogo} />
      <span className={styles.tileName}>{name}</span>
      {hasDirection && (
        <span className={buildClassName(styles.tileChange, isRising ? styles.rising : styles.falling)}>
          <i className={isRising ? 'icon-arrow-up' : 'icon-arrow-down'} aria-hidden />
          {formatPercent(Math.abs(change))}
        </span>
      )}
    </>
  );
}

export default memo(withGlobal<SceneProps>(
  (global): StateProps => ({ catalogue: global.perps.market, liveContextById: global.perps.liveContextById }),
  (_, { controls, isFrozen }) => Boolean(controls?.isOpen && !isFrozen),
)(FinaleScene));

function hasChangeDirection(change: number) {
  return Math.abs(change) >= ZERO_CHANGE_THRESHOLD;
}

function buildTileStops(start: number): MotionStop[] {
  return [
    [0, { opacity: 0, transform: 'scale(0.9)' }],
    [start, { opacity: 0, transform: 'scale(0.9)' }, SHARED_EASE_OUT],
    [start + TILE_IN_DURATION, { opacity: 1, transform: 'scale(1)' }],
  ];
}
