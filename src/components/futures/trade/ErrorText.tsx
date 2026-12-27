import React, { memo } from '../../../lib/teact/teact';
import { withGlobal } from '../../../global';

import type { PerpsCurrency, PerpsErrorDetails } from '../../../global/types';

import { selectPerpsCurrency } from '../../../global/selectors';
import { getPerpsErrorText } from '../helpers/formatPerps';

import useLang from '../../../hooks/useLang';

import styles from './TradeModal.module.scss';

interface OwnProps {
  error: string;
  details?: PerpsErrorDetails;
}

interface StateProps {
  currency: PerpsCurrency;
}

function ErrorText({ error, details, currency }: OwnProps & StateProps) {
  const lang = useLang();

  return <p className={styles.errorText}>{getPerpsErrorText(lang, currency, error, details)}</p>;
}

export default memo(withGlobal<OwnProps>((global): StateProps => ({
  currency: selectPerpsCurrency(global),
}))(ErrorText));
