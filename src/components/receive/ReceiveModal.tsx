import React, { memo } from '../../lib/teact/teact';
import { getActions, withGlobal } from '../../global';

import {
  selectCurrentAccountId,
  selectDefaultOnRampChain,
  selectIsHardwareAccount,
} from '../../global/selectors';
import buildClassName from '../../util/buildClassName';
import resolveSlideTransitionName from '../../util/resolveSlideTransitionName';

import useAccountSwitcherScreen, { AccountSwitcherScreen } from '../../hooks/useAccountSwitcherScreen';
import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';

import AccountSwitcherSlide from '../common/AccountSwitcherSlide';
import Modal from '../ui/Modal';
import Transition from '../ui/Transition';
import Content from './Content';

import modalStyles from '../ui/Modal.module.scss';
import commonStyles from './Common.module.scss';
import styles from './ReceiveModal.module.scss';

type StateProps = {
  isOpen?: boolean;
  isLedger?: boolean;
  isTestnet?: boolean;
  isSwapDisabled: boolean;
  isOnRampDisabled: boolean;
  currentAccountId?: string;
};

function ReceiveModal({
  isOpen,
  isTestnet,
  isLedger,
  isSwapDisabled,
  isOnRampDisabled,
  currentAccountId,
}: StateProps) {
  const { closeReceiveModal, switchAccount } = getActions();

  const lang = useLang();
  const {
    renderingKey, nextKey, updateNextKey, openSelector, closeSelector,
  } = useAccountSwitcherScreen(isOpen, currentAccountId);

  const isSwapAllowed = !isTestnet && !isLedger && !isSwapDisabled;
  const isOnRampAllowed = !isTestnet && !isOnRampDisabled;
  const modalTitle = lang(isSwapAllowed || isOnRampAllowed ? 'Fund' : 'Add');

  const handleSelectAccount = useLastCallback((accountId: string) => {
    switchAccount({ accountId });
  });

  function renderContent(isActive: boolean, isFrom: boolean, currentKey: AccountSwitcherScreen) {
    switch (currentKey) {
      case AccountSwitcherScreen.Main:
        return (
          <Content
            isOpen={isOpen && isActive}
            title={modalTitle}
            onAccountSwitcherClick={openSelector}
            onClose={closeReceiveModal}
          />
        );
      case AccountSwitcherScreen.Selector:
        return (
          <div className={buildClassName(styles.accountSelector, modalStyles.transition_stableScroll, 'custom-scroll')}>
            <AccountSwitcherSlide
              isActive={isActive}
              onAccountSelect={handleSelectAccount}
              onBack={closeSelector}
              onClose={closeReceiveModal}
            />
          </div>
        );
    }
  }

  return (
    <Modal
      ariaLabel={modalTitle}
      isOpen={isOpen}
      dialogClassName={commonStyles.modalDialog}
      contentClassName={styles.receiveModalContent}
      onClose={closeReceiveModal}
      onCloseAnimationEnd={updateNextKey}
    >
      <Transition
        name={resolveSlideTransitionName()}
        className={buildClassName(modalStyles.transition, 'custom-scroll')}
        slideClassName={modalStyles.transitionSlide}
        activeKey={renderingKey}
        nextKey={nextKey}
        onStop={updateNextKey}
      >
        {renderContent}
      </Transition>
    </Modal>
  );
}

export default memo(withGlobal((global): StateProps => {
  const { isSwapDisabled } = global.restrictions;
  const isLedger = selectIsHardwareAccount(global);

  return {
    isOpen: global.isReceiveModalOpen,
    isTestnet: global.settings.isTestnet,
    isSwapDisabled,
    // The title claims the modal can do more than receive, so it asks whether this account has a chain to buy on
    isOnRampDisabled: !selectDefaultOnRampChain(global),
    isLedger,
    currentAccountId: selectCurrentAccountId(global),
  };
})(ReceiveModal));
