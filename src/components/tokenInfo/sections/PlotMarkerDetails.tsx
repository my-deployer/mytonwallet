import React from '../../../lib/teact/teact';

import buildClassName from '../../../util/buildClassName';

import SensitiveData from '../../ui/SensitiveData';

import styles from './PlotMarkerDetails.module.scss';

export interface PlotMarkerDetailsRow {
  key: string;
  title: string;
  amount: string;
  amountTone?: 'positive' | 'negative';
}

interface OwnProps {
  rows: PlotMarkerDetailsRow[];
  isSensitiveDataHidden?: boolean;
}

const AMOUNT_MASK = { min: 4, max: 10, rows: 2, cellSize: 8 };

function PlotMarkerDetails({ rows, isSensitiveDataHidden }: OwnProps) {
  return (
    <>
      {rows.map(({ key, title, amount, amountTone }) => (
        <span key={key} className={styles.row}>
          <span className={styles.title}>{title}</span>
          <SensitiveData
            isActive={isSensitiveDataHidden}
            {...AMOUNT_MASK}
            seed={key}
            align="right"
            className={buildClassName(styles.amount, amountTone && styles[amountTone])}
            contentClassName={styles.amountText}
          >
            {amount}
          </SensitiveData>
        </span>
      ))}
    </>
  );
}

export default PlotMarkerDetails;
