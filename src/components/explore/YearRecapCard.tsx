import type { ElementRef } from '../../lib/teact/teact';
import React, { memo } from '../../lib/teact/teact';

import { APP_ICON_URL } from '../../config';
import buildClassName from '../../util/buildClassName';
import { vibrate } from '../../util/haptics';

import useLang from '../../hooks/useLang';

import Image from '../ui/Image';
import LoadingDots from '../ui/LoadingDots';

import siteStyles from './Site.module.scss';
import styles from './SiteFeatured.module.scss';

interface OwnProps {
  /** The stories grow out of the card */
  ref: ElementRef<HTMLDivElement>;
  year: number;
  pictureUrl: string;
  isOpening?: boolean;
  /** The stories take so long to open that the card shows it */
  isLongOpening?: boolean;
  className?: string;
  onClick: NoneToVoidFunction;
}

function YearRecapCard({
  ref, year, pictureUrl, isOpening, isLongOpening, className, onClick,
}: OwnProps) {
  const lang = useLang();

  function handleClick() {
    if (isOpening) return;

    vibrate();
    onClick();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.code === 'Enter' || e.code === 'Space') {
      e.preventDefault();
      handleClick();
    }
  }

  return (
    <div
      ref={ref}
      className={buildClassName(styles.itemWrapper, className)}
      tabIndex={-1}
      role="button"
      aria-busy={isOpening || undefined}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
    >
      <div className={buildClassName(styles.item, styles.extended)}>
        <Image url={pictureUrl} className={styles.imageWrapper} imageClassName={styles.image} />

        <div className={buildClassName(styles.infoWrapper, styles.recapInfoWrapper)}>
          <div className={buildClassName(siteStyles.item, siteStyles.embedded)}>
            <Image
              url={APP_ICON_URL}
              className={siteStyles.imageWrapper}
              imageClassName={siteStyles.image}
              forceLoaded
            >
              <LoadingDots isActive={isLongOpening} className={styles.loadingDots} />
            </Image>

            <div className={siteStyles.infoWrapper}>
              <b className={siteStyles.title}>{lang('$year_recap_banner_title', { year: String(year) })}</b>
              <div className={siteStyles.description}>{lang('$year_recap_banner_text')}</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default memo(YearRecapCard);
