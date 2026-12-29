import React, { memo } from '../../lib/teact/teact';

import { APP_TERMS_OF_USE_URL } from '../../config';
import { ANIMATED_STICKERS_PATHS } from '../ui/helpers/animatedAssets';

import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';

import ConsentSheet from '../common/ConsentSheet';
import AnimatedIconWithPreview from '../ui/AnimatedIconWithPreview';

import styles from './RiskDisclosureSheet.module.scss';

const ICON_SIZE = 88;

interface OwnProps {
  isOpen: boolean;
  onConfirm: NoneToVoidFunction;
  onClose: NoneToVoidFunction;
}

function RiskDisclosureSheet({ isOpen, onConfirm, onClose }: OwnProps) {
  const lang = useLang();

  const handleConfirm = useLastCallback(() => {
    if (isOpen) onConfirm();
  });

  return (
    <ConsentSheet
      isOpen={isOpen}
      title={lang('PerpsRiskDisclosure')}
      dialogClassName={styles.dialog}
      footnote={lang('$perps_risk_disclosure_consent', {
        terms: (
          <a href={APP_TERMS_OF_USE_URL} target="_blank" rel="noopener noreferrer">
            {lang('$perps_risk_disclosure_terms')}
          </a>
        ),
      })}
      buttonText={lang('Agree and Continue')}
      onConfirm={handleConfirm}
      onClose={onClose}
    >
      <div className={styles.warning}>
        <AnimatedIconWithPreview
          size={ICON_SIZE}
          play={isOpen}
          tgsUrl={ANIMATED_STICKERS_PATHS.warning}
          previewUrl={ANIMATED_STICKERS_PATHS.warningPreview}
          nonInteractive
        />
        <p className={styles.description}>{lang('PerpsRiskDisclosureDescription')}</p>
      </div>
    </ConsentSheet>
  );
}

export default memo(RiskDisclosureSheet);
