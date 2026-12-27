import React, { type ElementRef, memo } from '../../../../lib/teact/teact';

import type { ApiBackendConfig } from '../../../../api/types/backend';
import type { CardController } from '../../../../util/card/types';
import type { DropdownItem } from '../../../ui/Dropdown';

import buildClassName from '../../../../util/buildClassName';

import NewYearGarlandAsync from '../../../mintCard/NewYearGarlandAsync';
import ValentineDecoration from '../../../mintCard/ValentineDecoration';
import WithContextMenu from '../../../ui/WithContextMenu';

import styles from './Card.module.scss';

interface OwnProps {
  animationLevel: number;
  isPaused?: boolean;
  isLightCard?: boolean;
  controller: CardController;
  seasonalTheme?: ApiBackendConfig['seasonalTheme'];
  isSeasonalThemingDisabled?: boolean;
  seasonalContextMenuItems: DropdownItem<'disable'>[];
  onDisableSeasonalTheming: NoneToVoidFunction;
}

function SeasonalTheming({
  animationLevel,
  isPaused,
  isLightCard,
  controller,
  seasonalTheme,
  isSeasonalThemingDisabled,
  seasonalContextMenuItems,
  onDisableSeasonalTheming,
}: OwnProps) {
  if (isSeasonalThemingDisabled || !seasonalTheme) {
    return undefined;
  }

  if (seasonalTheme === 'newYear') {
    return (
      <WithContextMenu
        layout={{
          isCenteredHorizontally: false,
          doNotCoverTrigger: false,
        }}
        items={seasonalContextMenuItems}
        onItemClick={onDisableSeasonalTheming}
      >
        {(menuProps, isMenuOpen) => (
          <div
            ref={menuProps.ref as ElementRef<HTMLDivElement>}
            onMouseDown={menuProps.onMouseDown}
            onContextMenu={menuProps.onContextMenu}
            className={buildClassName(styles.seasonalGarland, menuProps.className)}
          >
            <NewYearGarlandAsync
              animationLevel={animationLevel}
              isPaused={isPaused}
              isLightCard={isLightCard}
              isMenuOpen={isMenuOpen}
              controller={controller}
            />
          </div>
        )}
      </WithContextMenu>
    );
  }

  if (seasonalTheme === 'valentine') {
    return (
      <WithContextMenu
        layout={{
          isCenteredHorizontally: false,
          doNotCoverTrigger: false,
        }}
        items={seasonalContextMenuItems}
        onItemClick={onDisableSeasonalTheming}
      >
        {(menuProps) => (
          <div
            ref={menuProps.ref as ElementRef<HTMLDivElement>}
            onMouseDown={menuProps.onMouseDown}
            onContextMenu={menuProps.onContextMenu}
            className={buildClassName(styles.seasonalValentine, menuProps.className)}
          >
            <ValentineDecoration animationLevel={animationLevel} />
          </div>
        )}
      </WithContextMenu>
    );
  }

  return undefined;
}

export default memo(SeasonalTheming);
