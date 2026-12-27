import React, { type ElementRef, memo, useEffect, useLayoutEffect, useRef } from '../../lib/teact/teact';

import type { DropdownItem } from './Dropdown';

import { requestForcedReflow } from '../../lib/fasterdom/fasterdom';
import animateHorizontalScroll from '../../util/animateHorizontalScroll';
import buildClassName from '../../util/buildClassName';
import buildStyle from '../../util/buildStyle';
import { getTabShift } from '../../util/tabReorder';
import { IS_ANDROID, IS_IOS } from '../../util/windowEnvironment';

import useEffectWithPrevDeps from '../../hooks/useEffectWithPrevDeps';
import useHorizontalScroll from '../../hooks/useHorizontalScroll';
import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';
import { useStateRef } from '../../hooks/useStateRef';
import useTabReorder from '../../hooks/useTabReorder';
import useWindowSize from '../../hooks/useWindowSize';

import Tab from './Tab';

import styles from './TabList.module.scss';

export type TabWithProperties<T extends string | number = number> = {
  id: T;
  icon?: string;
  title: string;
  className?: string;
  testId?: string;
  menuItems?: DropdownItem[];
  menuClassName?: string;
  menuPositionX?: 'left' | 'right';
  onMenuItemClick?: (value: string) => void;
};

type OwnProps<T extends string | number> = {
  isActive?: boolean;
  tabs: readonly TabWithProperties<T>[];
  activeTab: number;
  className?: string;
  overlayClassName?: string;
  /** Makes the tabs a list that the keyboard and screen readers reach, as a reorderable list always is */
  isKeyboardNavigable?: boolean;
  getIsKeyboardEnabled?: () => boolean;
  onSwitchTab: (id: T) => void;
  onActiveTabClick?: NoneToVoidFunction;
  onReorder?: (id: T, targetId: T) => void;
};

const TAB_SCROLL_THRESHOLD_PX = 16;
// Should match duration from `--slide-transition` CSS variable
const SCROLL_DURATION = IS_IOS ? 450 : IS_ANDROID ? 400 : 300;
const CLIP_PATH_CONTAINER_CLASS_NAME = 'clip-path-container';

function TabList<T extends string | number>({
  isActive, tabs, activeTab, className, overlayClassName, isKeyboardNavigable, getIsKeyboardEnabled,
  onSwitchTab, onActiveTabClick, onReorder,
}: OwnProps<T>) {
  const lang = useLang();
  const containerRef = useRef<HTMLDivElement>();
  const clipPathContainerRef = useRef<HTMLDivElement>();
  const { width: appWidth } = useWindowSize();
  const isReorderable = Boolean(onReorder);
  const isFocusable = isReorderable || isKeyboardNavigable;

  const tabsAtLift = useRef(tabs);
  const {
    drag, isSettling, isEasingBack, consumeDragEndClick, cancelDrag, pointerHandlers,
  } = useTabReorder({
    rootRef: containerRef,
    tabClassName: styles.reorderableTab,
    axis: 'x',
    onLift: () => {
      tabsAtLift.current = tabs;
    },
    onReorder: onReorder && ((fromIndex, toIndex) => {
      const lifted = tabsAtLift.current;
      onReorder(lifted[fromIndex].id, lifted[toIndex].id);
    }),
  });

  const tabIdsKey = tabs.map(({ id }) => id).join();
  useEffect(() => {
    cancelDrag();
  }, [tabIdsKey, cancelDrag]);

  const handleSwitchTab = useLastCallback((tabId: T) => {
    if (!consumeDragEndClick()) onSwitchTab(tabId);
  });

  const handleActiveTabClick = useLastCallback(() => {
    if (!consumeDragEndClick()) onActiveTabClick?.();
  });

  const focusAfterReorder = useRef<number>();
  const handleKeyDown = useLastCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (drag || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (e.shiftKey && !onReorder) return;
    if (getIsKeyboardEnabled?.() === false) return;

    const step = (e.key === 'ArrowRight') !== Boolean(lang.isRtl) ? 1 : -1;
    const nextIndex = activeTab + step;
    if (!tabs[nextIndex]) return;

    e.preventDefault();

    if (e.shiftKey) {
      focusAfterReorder.current = nextIndex;
      onReorder!(tabs[activeTab].id, tabs[nextIndex].id);
      return;
    }

    onSwitchTab(tabs[nextIndex].id);
  });

  const activeTabShift = getTabShift(activeTab, drag);
  const isActiveTabDragged = drag?.fromIndex === activeTab;

  const fullClassName = buildClassName(
    styles.container,
    'no-scrollbar',
    className,
  );

  useHorizontalScroll({
    containerRef,
    shouldPreventDefault: true,
  });

  const isSettlingRef = useStateRef(isSettling);
  useActiveTabCentering(containerRef, activeTab, isSettlingRef, isActive);

  useEffect(() => {
    const shouldRestoreFocus = focusAfterReorder.current === activeTab && document.activeElement === document.body;
    focusAfterReorder.current = undefined;

    const container = containerRef.current!;
    if (isFocusable && (shouldRestoreFocus || document.activeElement?.parentElement === container)) {
      const tab = container.children[activeTab] as HTMLElement;
      tab.focus({ preventScroll: true });
    }
  }, [activeTab, tabs, isFocusable]);

  // The highlight moves in the frame that moves the tabs, measured once this render has placed them
  useLayoutEffect(() => {
    const container = clipPathContainerRef.current;
    const activeTabElement = container?.childNodes[activeTab] as HTMLElement | undefined;
    if (!container || !activeTabElement) return;

    requestForcedReflow(() => {
      const clipPath = calculateClipPath(activeTabElement, container, activeTabShift, isActiveTabDragged);

      return () => {
        container.style.clipPath = clipPath;
      };
    });
    // When the following dependencies change, `clipPath` must be updated
  }, [isActive, activeTab, activeTabShift, isActiveTabDragged, tabs, lang, appWidth]);

  function renderTab(tab: TabWithProperties<T>, i: number, isOverlay?: boolean) {
    const isDragged = drag?.fromIndex === i;
    const shift = getTabShift(i, drag);

    return (
      <Tab
        key={tab.title}
        title={tab.title}
        isActive={i === activeTab}
        isReorderable={isReorderable && !isOverlay}
        isFocusable={isFocusable && !isOverlay}
        className={buildClassName(
          tab.className,
          isOverlay && i === activeTab && 'current-tab',
          isReorderable && styles.movable,
          isReorderable && !isOverlay && styles.reorderableTab,
          isReorderable && !isSettling && !isDragged && styles.shifting,
          isDragged && styles.dragged,
        )}
        style={shift ? buildStyle(`--tab-shift: ${shift}px`) : undefined}
        testId={isOverlay ? undefined : tab.testId}
        menuItems={tab.menuItems}
        menuClassName={tab.menuClassName}
        menuPositionX={tab.menuPositionX}
        clickArg={tab.id}
        icon={tab.icon}
        onMenuItemClick={tab.onMenuItemClick}
        onActiveClick={handleActiveTabClick}
        onClick={handleSwitchTab}
      />
    );
  }

  return (
    <div
      ref={containerRef}
      className={fullClassName}
      role={isFocusable ? 'tablist' : undefined}
      onKeyDown={isFocusable ? handleKeyDown : undefined}
      {...(isReorderable && pointerHandlers)}
    >
      {tabs.map((tab, i) => renderTab(tab, i))}

      <div
        ref={clipPathContainerRef}
        className={buildClassName(
          styles.clipPathContainer,
          isReorderable && styles.passThrough,
          ((drag && !isActiveTabDragged) || isEasingBack) && styles.shiftsWithTabs,
          (isActiveTabDragged || isSettling) && styles.followsDrag,
          overlayClassName,
          CLIP_PATH_CONTAINER_CLASS_NAME,
        )}
        aria-hidden
      >
        {tabs.map((tab, i) => renderTab(tab, i, true))}
      </div>
    </div>
  );
}

export default memo(TabList);

function calculateClipPath(activeElement: HTMLElement, container: HTMLElement, shift: number, isDragged: boolean) {
  const { paddingTop, paddingBottom } = getComputedStyle(activeElement);
  const {
    offsetLeft,
    offsetWidth,
  } = activeElement;

  const clipLeft = offsetLeft + shift;
  const clipRight = clipLeft + offsetWidth;
  const rightPosition = Number(100 - (clipRight / container.offsetWidth) * 100).toFixed(3);
  const leftPosition = Number((clipLeft / container.offsetWidth) * 100).toFixed(3);

  const right = isDragged ? `calc(${rightPosition}% - var(--tab-drag-offset, 0px))` : `${rightPosition}%`;
  const left = isDragged ? `calc(${leftPosition}% + var(--tab-drag-offset, 0px))` : `${leftPosition}%`;

  return `inset(${parseInt(paddingTop)}px ${right} ${parseInt(paddingBottom)}px ${left} round 1rem)`;
}

// Scroll container to place active tab in the center
function useActiveTabCentering(
  containerRef: ElementRef<HTMLDivElement>,
  activeTab: number,
  isSettlingRef: ElementRef<boolean>,
  isActive?: boolean,
) {
  useEffectWithPrevDeps(([prevActiveTab, prevIsActive]) => {
    const container = containerRef.current;
    // A dropped tab moves the active one without switching to it, and the list stays where the drag left it
    if (!container || isSettlingRef.current) return;

    const { scrollWidth, offsetWidth, scrollLeft } = container;
    if (scrollWidth <= offsetWidth) {
      return;
    }

    const activeTabElement = container.childNodes[activeTab] as HTMLElement | null;
    if (!activeTabElement) {
      return;
    }

    // Use viewport rects so the math is direction-agnostic: in RTL `scrollLeft` is negative and
    // `offsetLeft` semantics vary across browsers
    const containerRect = container.getBoundingClientRect();
    const tabRect = activeTabElement.getBoundingClientRect();
    const offsetFromCenter = (tabRect.left + tabRect.width / 2) - (containerRect.left + containerRect.width / 2);

    // Prevent scrolling by only a couple of pixels, which doesn't look smooth
    if (Math.abs(offsetFromCenter) < TAB_SCROLL_THRESHOLD_PX) {
      return;
    }

    // A list that appears on screen is already centered on the active tab. Only switching tabs in a visible list
    // animates the scroll.
    const isFirstShow = prevActiveTab === undefined || (isActive && !prevIsActive);

    void animateHorizontalScroll(container, scrollLeft + offsetFromCenter, isFirstShow ? 0 : SCROLL_DURATION);
  }, [activeTab, isActive, containerRef, isSettlingRef]);
}
