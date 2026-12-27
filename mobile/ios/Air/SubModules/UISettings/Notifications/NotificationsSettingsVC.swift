import Perception
import UIAgent
import UIComponents
import UIKit
import UserNotifications
import WalletContext
import WalletCore

public final class NotificationsSettingsVC: SettingsBaseVC {
    private enum Screen: Equatable {
        case main, picker, wallet(String)
    }

    private enum Section: Hashable {
        case permission, wallets, picker, identity, categories, news, digestTime, device, retry

        var header: String? {
            switch self {
            case .permission: lang("Notifications are disabled")
            case .retry: lang("Changes haven’t synced yet")
            default: nil
            }
        }
    }

    private enum Item: Hashable {
        case permission, master, account(String), manage, news, support, marketing, sounds, retry
        case newsMode(AgentNewsNotificationSettings.Mode), digestTime, timePicker
        case category(WalletNotificationGroup)
    }

    private var screen: Screen = .main
    private var authorization: UNAuthorizationStatus?
    private var showRetry = false
    private var retryDelay: Task<Void, Never>?
    private lazy var news = AgentDigestSettingsModel()
    private var newsMode: AgentNewsNotificationSettings.Mode = .off
    private var digestTime = ""
    private var showsTimePicker = false
    private lazy var collectionView = UICollectionView(frame: .zero, collectionViewLayout: makeLayout())
    private lazy var dataSource = makeDataSource()

    public override func viewDidLoad() {
        super.viewDidLoad()
        switch screen {
        case .main:
            title = lang("Notifications & Sounds")
            view.accessibilityIdentifier = "notifications_screen"
        case .picker:
            title = lang("Manage Wallets")
            view.accessibilityIdentifier = "notifications_wallet_picker"
        case .wallet:
            title = lang("Wallet Notifications")
            view.accessibilityIdentifier = "notifications_wallet_settings"
        }
        view.backgroundColor = .air.groupedBackground
        collectionView.backgroundColor = .clear
        collectionView.delegate = self
        collectionView.dataSource = dataSource
        collectionView.delaysContentTouches = false
        view.addStretchedToBounds(subview: collectionView)
        WalletCoreData.add(eventObserver: self)
        NotificationCenter.default.addObserver(
            self, selector: #selector(checkPermission), name: UIScene.didActivateNotification, object: nil
        )
        NotificationCenter.default.addObserver(
            self, selector: #selector(checkPermission), name: ConfigStore.futuresAvailabilityDidChange, object: nil
        )
        if screen == .main {
            observe { [weak self] in
                guard let self else { return }
                let mode = news.mode
                let time = news.formattedTime
                guard mode != newsMode || time != digestTime else { return }
                let changedChoice = newsMode != .off && mode != .off && time == digestTime
                if mode == .off { showsTimePicker = false }
                newsMode = mode
                digestTime = time
                if changedChoice {
                    updateNewsSelection()
                } else {
                    reload()
                }
            }
        } else {
            reload()
        }
    }

    public override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        if screen == .main { news.takeCallbacks() }
        checkPermission()
    }

    public override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if screen == .main { news.clearCallbacks() }
    }

    @objc private func checkPermission() {
        Task { [weak self] in
            let settings = await UNUserNotificationCenter.current().notificationSettings()
            self?.authorization = settings.authorizationStatus
            self?.reload()
        }
    }

    private func makeLayout() -> UICollectionViewLayout {
        UICollectionViewCompositionalLayout { [weak self] index, environment in
            guard let section = self?.dataSource.sectionIdentifier(for: index) else { return nil }
            var config = UICollectionLayoutListConfiguration(appearance: .insetGrouped)
            config.backgroundColor = .clear
            config.separatorConfiguration.topSeparatorInsets.trailing = NotificationChoiceCell.trailingInset
            config.separatorConfiguration.bottomSeparatorInsets.trailing = NotificationChoiceCell.trailingInset
            config.itemSeparatorHandler = { [weak self] path, separator in
                var separator = separator
                if case .account = self?.dataSource.itemIdentifier(for: path) {
                    separator.topSeparatorInsets.leading = WalletSettingsListCell.Layout.textLeading
                    separator.bottomSeparatorInsets.leading = WalletSettingsListCell.Layout.textLeading
                }
                return separator
            }
            if section.header != nil { config.headerMode = .supplementary }
            if section == .picker || section == .digestTime { config.footerMode = .supplementary }
            if section == .digestTime { config.showsSeparators = false }
            return NSCollectionLayoutSection.list(using: config, layoutEnvironment: environment)
        }
    }

    private func reload() {
        var snapshot = NSDiffableDataSourceSnapshot<Section, Item>()
        func add(_ section: Section, _ items: [Item]) {
            guard !items.isEmpty else { return }
            snapshot.appendSections([section])
            snapshot.appendItems(items, toSection: section)
        }

        let settings = AppStorageHelper.pushNotifications
        let enabled = AccountStore.notificationsEnabledAccountIds
        let accounts = AccountStore.notificationAccounts
        switch screen {
        case .main:
            if authorization == .denied || authorization == .notDetermined {
                add(.permission, [.permission])
            }
            if authorization != .denied && !accounts.isEmpty {
                let active = accounts.filter { enabled.contains($0.id) }
                add(.wallets, active.isEmpty ? [.master] : [.master] + active.map { .account($0.id) } + [.manage])
            }
            add(.news, newsMode == .off ? [.news] : [.news] + AgentDigestSettingsModel.deliveryModes.map(Item.newsMode))
            if newsMode != .off {
                add(.digestTime, showsTimePicker ? [.digestTime, .timePicker] : [.digestTime])
            }
            add(.device, [.support, .marketing, .sounds])
        case .picker:
            add(.picker, accounts.map { .account($0.id) })
        case .wallet(let id):
            guard let account = accounts.first(where: { $0.id == id }), enabled.contains(id) else {
                if navigationController?.topViewController == self {
                    navigationController?.popViewController(animated: true)
                }
                return
            }
            add(.identity, [.account(id)])
            let isFuturesEnabled = ConfigStore.shared.config?.isFuturesEnabled == true
            add(.categories, account.shownNotificationGroups(isFuturesEnabled: isFuturesEnabled).map(Item.category))
        }

        // Fast successful saves should not make the list jump.
        if settings?.isSupportSyncPending == true || (settings?.isSyncPending == true && authorization != .denied) {
            if showRetry {
                add(.retry, [.retry])
            } else if retryDelay == nil {
                retryDelay = Task { [weak self] in
                    do { try await Task.sleep(for: .seconds(2)) } catch { return }
                    self?.showRetry = true
                    self?.reload()
                }
            }
        } else {
            retryDelay?.cancel()
            retryDelay = nil
            showRetry = false
        }
        let previous = dataSource.snapshot()
        let animate = view.window != nil && previous.numberOfItems > 0 && !UIAccessibility.isReduceMotionEnabled
            && previous.itemIdentifiers != snapshot.itemIdentifiers
        snapshot.reconfigureItems(snapshot.itemIdentifiers.filter { $0 != .timePicker && previous.indexOfItem($0) != nil })
        let openingPicker = showsTimePicker && previous.indexOfItem(.timePicker) == nil
        dataSource.apply(snapshot, animatingDifferences: animate) { [weak self] in
            guard openingPicker, let self, let path = dataSource.indexPath(for: .timePicker),
                  let frame = collectionView.layoutAttributesForItem(at: path)?.frame else { return }
            let footer = collectionView.layoutAttributesForSupplementaryElement(
                ofKind: UICollectionView.elementKindSectionFooter,
                at: IndexPath(item: 0, section: path.section)
            )
            collectionView.scrollRectToVisible(frame.union(footer?.frame ?? .null), animated: animate)
        }
    }

    private func makeDataSource() -> UICollectionViewDiffableDataSource<Section, Item> {
        let wallet = UICollectionView.CellRegistration<NotificationChoiceCell, String> { [weak self] cell, _, id in
            guard let self else { return }
            let account = AccountContext(accountId: id)
            let address = account.topAddressLine.items.first
            let text = address.map { $0.isDomain ? $0.text : formatStartEndAddress($0.text) }
            cell.accessibilityLabel = [account.account.displayName, text].compactMap { $0 }.joined(separator: ", ")
            cell.accessibilityIdentifier = "notifications_wallet_\(id)"
            cell.accessibilityTraits = .button
            let selectable = canSelect(.account(id))
            cell.highlightBackgroundColor = selectable ? .air.highlight : .air.groupedItem
            switch screen {
            case .main:
                cell.configureWallet(account, accessory: .disclosure)
            case .picker:
                let selected = AccountStore.notificationsEnabledAccountIds.contains(id)
                cell.configureWallet(account, accessory: .checkmark(selected))
                cell.contentView.alpha = selectable ? 1 : 0.45
                if !selectable { cell.accessibilityTraits.insert(.notEnabled) }
            case .wallet:
                cell.configureWallet(account, accessory: .none)
            }
        }
        let row = UICollectionView.CellRegistration<SimpleGroupCell, Item> { [weak self] cell, _, item in
            self?.configure(cell, item: item)
        }
        let choice = UICollectionView.CellRegistration<NotificationChoiceCell, Item> { [weak self] cell, _, item in
            self?.configureNewsRow(cell, item: item)
        }
        let wheel = UICollectionView.CellRegistration<AgentDigestTimePickerCell, Item> { [weak self] cell, _, _ in
            guard let self else { return }
            cell.configure(model: news)
        }

        let source = UICollectionViewDiffableDataSource<Section, Item>(collectionView: collectionView) { list, path, item in
            switch item {
            case .account(let id):
                return list.dequeueConfiguredReusableCell(using: wallet, for: path, item: id)
            case .newsMode, .digestTime:
                return list.dequeueConfiguredReusableCell(using: choice, for: path, item: item)
            case .timePicker:
                return list.dequeueConfiguredReusableCell(using: wheel, for: path, item: item)
            default:
                return list.dequeueConfiguredReusableCell(using: row, for: path, item: item)
            }
        }
        let header = UICollectionView.SupplementaryRegistration<UICollectionViewCell>(
            elementKind: UICollectionView.elementKindSectionHeader
        ) { [weak self] view, _, path in
            var content = UIListContentConfiguration.groupedHeader()
            content.text = self?.dataSource.sectionIdentifier(for: path.section)?.header
            content.applyTextStyle(.sectionHeader, scaling: .dynamic)
            view.contentConfiguration = content
        }
        let footer = UICollectionView.SupplementaryRegistration<SimpleGroupSectionFooter>(
            elementKind: UICollectionView.elementKindSectionFooter
        ) { [weak self] view, _, path in
            // The footer moves across the wheel as the collection inserts or removes it.
            view.backgroundColor = .air.groupedBackground
            view.text = self?.dataSource.sectionIdentifier(for: path.section) == .digestTime
                ? lang("$agent_digest_time_hint")
                : L10n.selectUpToCountWalletsForNotifications(count: MAX_PUSH_NOTIFICATIONS_ACCOUNT_COUNT)
        }
        source.supplementaryViewProvider = { list, kind, path in
            if kind == UICollectionView.elementKindSectionHeader {
                return list.dequeueConfiguredReusableSupplementary(using: header, for: path)
            }
            return list.dequeueConfiguredReusableSupplementary(using: footer, for: path)
        }
        return source
    }

    private func updateNewsSelection() {
        for mode in AgentDigestSettingsModel.deliveryModes {
            guard let path = dataSource.indexPath(for: .newsMode(mode)),
                  let cell = collectionView.cellForItem(at: path) as? NotificationChoiceCell else { continue }
            cell.updateCheckmark(newsMode == mode, animated: true)
        }
    }

    private func configureNewsRow(_ cell: NotificationChoiceCell, item: Item) {
        switch item {
        case .newsMode(let mode):
            cell.accessibilityIdentifier = "notifications_news_mode_\(mode.rawValue)"
            cell.configureMode(title: AgentDigestSettingsModel.title(of: mode), hint: news.hint(of: mode), selected: newsMode == mode)
        case .digestTime:
            cell.accessibilityIdentifier = "notifications_digest_time"
            cell.configureTime(title: lang("$agent_digest_time"), time: digestTime, expanded: showsTimePicker)
        default:
            break
        }
    }

    private func configure(_ cell: SimpleGroupCell, item: Item) {
        let settings = AppStorageHelper.pushNotifications
        func toggle(_ name: String, _ key: String, _ value: Bool, change: @escaping (Bool) -> Void) {
            cell.title = name
            cell.isSelectable = false
            cell.isAccessibilityElement = false
            cell.accessibilityTraits = []
            cell.configureSwitchAccessory(isOn: value, onValueChange: change)
            let accessory = cell.accessoryView as? SimpleGroupCell.SwitchAccessory
            accessory?.switchAccessibilityLabel = name
            accessory?.switchAccessibilityIdentifier = "notifications_\(key)"
        }
        cell.isSelectable = true
        cell.isAccessibilityElement = true
        cell.accessibilityTraits = .button
        cell.accessibilityIdentifier = nil
        switch item {
        case .master:
            toggle(lang("Wallet Notifications"), "wallets", settings?.enabledAccounts.isEmpty == false) {
                AccountStore.setWalletNotificationsEnabled($0)
            }
        case .manage:
            cell.title = lang("Manage Wallets")
            cell.accessibilityIdentifier = "notifications_manage_wallets"
            cell.accessoryView = SimpleGroupCell.TitledDisclosureAccessory(trailingInset: NotificationChoiceCell.trailingInset)
        case .category(let group):
            guard case .wallet(let id) = screen, let account = AccountStore.accountsById[id] else { return }
            toggle(group.title, group.accessibilityKey, settings?.isEnabled(group, for: account) ?? true) {
                AccountStore.setNotificationEnabled($0, group: group, for: id)
            }
        case .news:
            toggle(lang("News"), "news", newsMode != .off) { [weak self] enabled in
                guard let self else { return }
                let mode: AgentNewsNotificationSettings.Mode = enabled ? AgentNewsNotificationSettings.shared.lastEnabledMode : .off
                Task { [weak self, news] in
                    await news.setEnabled(enabled)
                    // A permission denial can finish before the observer sees the pending choice.
                    if news.mode != mode { self?.reload() }
                }
            }
        case .support:
            toggle(lang("Support Replies"), "support", settings?.areSupportRepliesEnabled ?? true) {
                AccountStore.setSupportRepliesEnabled($0)
            }
        case .marketing:
            toggle(lang("Product News & Offers"), "marketing", settings?.isMarketingEnabled ?? false) {
                AccountStore.setMarketingNotificationsEnabled($0)
            }
        case .sounds:
            toggle(lang("Play Sounds"), "play_sounds", AppStorageHelper.sounds) {
                AppStorageHelper.sounds = $0
            }
        case .permission:
            cell.title = authorization == .denied ? lang("Enable in Settings") : lang("Enable Notifications")
            cell.accessoryView = SimpleGroupCell.TitledDisclosureAccessory(trailingInset: NotificationChoiceCell.trailingInset)
            cell.accessibilityIdentifier = "notifications_permission"
        case .retry:
            cell.title = lang("Retry")
            cell.accessoryView = nil
            cell.accessibilityIdentifier = "notifications_retry"
        case .newsMode, .digestTime, .timePicker, .account:
            break
        }
        cell.accessibilityLabel = cell.isSelectable ? cell.title : nil
    }

    private func canSelect(_ item: Item) -> Bool {
        switch item {
        case .account(let id):
            switch screen {
            case .main: return true
            case .wallet: return false
            case .picker:
                let ids = AccountStore.notificationsEnabledAccountIds
                return ids.contains(id) || ids.count < MAX_PUSH_NOTIFICATIONS_ACCOUNT_COUNT
            }
        case .manage, .permission, .retry, .newsMode, .digestTime: return true
        default: return false
        }
    }

    private func push(_ screen: Screen) {
        let next = NotificationsSettingsVC()
        next.screen = screen
        navigationController?.pushViewController(next, animated: true)
    }
}

extension NotificationsSettingsVC: UICollectionViewDelegate {
    public func collectionView(_ collectionView: UICollectionView, shouldHighlightItemAt indexPath: IndexPath) -> Bool {
        dataSource.itemIdentifier(for: indexPath).map(canSelect) ?? false
    }

    public func collectionView(_ collectionView: UICollectionView, shouldSelectItemAt indexPath: IndexPath) -> Bool {
        dataSource.itemIdentifier(for: indexPath).map(canSelect) ?? false
    }

    public func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath) {
        collectionView.deselectItem(at: indexPath, animated: true)
        switch dataSource.itemIdentifier(for: indexPath) {
        case .manage:
            push(.picker)
        case .newsMode(let mode):
            Task { [news] in await news.selectMode(mode) }
        case .digestTime:
            showsTimePicker.toggle()
            reload()
        case .account(let id):
            if screen == .main {
                push(.wallet(id))
            } else if screen == .picker {
                var ids = AppStorageHelper.pushNotifications?.enabledAccounts ?? []
                if ids.contains(id) {
                    ids.removeAll { $0 == id }
                } else {
                    ids.append(id)
                }
                AccountStore.selectNotificationAccounts(ids)
            }
        case .retry:
            AccountStore.retryPendingNotifications()
        case .permission:
            if authorization == .denied, let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                UIApplication.shared.open(url)
            } else {
                Task {
                    do {
                        _ = try await requestPushNotificationPermission()
                    } catch {
                        AppActions.showError(error: ApiAnyDisplayError.unexpected)
                    }
                    checkPermission()
                }
            }
        default:
            break
        }
    }
}

extension NotificationsSettingsVC: WalletCoreData.EventsObserver {
    public func walletCore(event: WalletCoreData.Event) {
        switch event {
        case .notificationAccountsChanged, .accountDeleted, .accountsReset, .accountNameChanged, .accountChanged:
            reload()
        default:
            break
        }
    }
}

private extension WalletNotificationGroup {
    var accessibilityKey: String {
        switch self {
        case .transactions: "transactions"
        case .stakingRewards: "staking_rewards"
        case .futures: "futures"
        case .domainExpiry: "domain_expiry"
        }
    }

    var title: String {
        switch self {
        case .transactions: lang("Transactions")
        case .stakingRewards: lang("Staking Rewards")
        case .futures: lang("Futures")
        case .domainExpiry: lang("Domain Expiry")
        }
    }
}
