import React, { memo } from '../../../../lib/teact/teact';
import { withGlobal } from '../../../../global';

import type { ApiChain } from '../../../../api/types';

import { selectOtherKeyWarningChain } from '../../../../global/selectors';
import buildClassName from '../../../../util/buildClassName';
import { getChainTitle } from '../../../../util/chain';

import useCurrentOrPrev from '../../../../hooks/useCurrentOrPrev';
import { useDeviceScreen } from '../../../../hooks/useDeviceScreen';
import useLang from '../../../../hooks/useLang';
import useShowTransition from '../../../../hooks/useShowTransition';

import styles from './Warnings.module.scss';

type StateProps = { chain?: ApiChain };

function OtherKeyWarning({ chain }: StateProps) {
  const { isLandscape } = useDeviceScreen();
  const lang = useLang();
  const renderedChain = useCurrentOrPrev(chain, true);

  const { shouldRender, ref } = useShowTransition({
    isOpen: Boolean(chain),
    noMountTransition: true,
    withShouldRender: true,
  });

  if (!shouldRender) return undefined;

  return (
    <div
      ref={ref}
      className={buildClassName(styles.wrapper, styles.wrapperStatic, isLandscape && styles.wrapper_landscape)}
    >
      {lang('Another Key Can Spend Your Funds')}
      <p className={styles.text}>
        {lang('$other_key_warning_text', { chain: getChainTitle(renderedChain!) })}
      </p>
    </div>
  );
}

export default memo(withGlobal((global): StateProps => ({
  chain: global.currentAccountId ? selectOtherKeyWarningChain(global, global.currentAccountId) : undefined,
}))(OtherKeyWarning));
