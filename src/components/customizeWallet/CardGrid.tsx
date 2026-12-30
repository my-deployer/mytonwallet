import React, { memo } from '../../lib/teact/teact';

import type { ApiBaseCurrency, ApiNft } from '../../api/types';
import type { FullBalance } from '../../util/calculateFullBalance';

import { DEFAULT_CARD_ADDRESS } from './constants';

import useLastCallback from '../../hooks/useLastCallback';

import NftCardItem from './NftCardItem';

import styles from './CardGrid.module.scss';

interface OwnProps {
  cards: ApiNft[];
  selectedAddress?: string;
  onCardSelect: (address: string) => void;
  balance?: FullBalance;
  baseCurrency?: ApiBaseCurrency;
}

function CardGrid({
  cards, selectedAddress, onCardSelect, balance, baseCurrency,
}: OwnProps) {
  const handleCardClick = useLastCallback((address: string) => {
    onCardSelect(address);
  });

  return (
    <div className={styles.grid}>
      <NftCardItem
        key="default"
        isSelected={selectedAddress === DEFAULT_CARD_ADDRESS}
        balance={balance}
        baseCurrency={baseCurrency}
        onClick={handleCardClick}
      />
      {cards.map((card) => (
        <NftCardItem
          key={card.address}
          card={card}
          isSelected={card.address === selectedAddress}
          balance={balance}
          baseCurrency={baseCurrency}
          onClick={handleCardClick}
        />
      ))}
    </div>
  );
}

export default memo(CardGrid);
