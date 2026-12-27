import Foundation
import Dependencies
import GRDB
import Testing
import WalletContext
@testable import WalletCore

@Suite("NFT full loads")
struct NftFullLoadTests {
    @Test
    func `wallet card effects decode in updates and queries`() throws {
        let effects = #"[{"type":"swapFeeDiscount","percent":15},{"type":"extraAgentQuota","units":50},{"type":"nightShift"}]"#
        let json = """
        {"accountId":"0-mainnet","ownerAddress":"UQowner","revision":1,
         "status":"active","effects":\(effects)}
        """
        let update = try JSONDecoder().decode(ApiUpdate.UpdateWalletCard.self, from: Data(json.utf8))
        let result = try JSONDecoder().decode([ApiWalletCardEffect].self, from: Data(effects.utf8))
        #expect(update.effects == result)
        #expect(result.map(\.type) == ["swapFeeDiscount", "extraAgentQuota", "nightShift"])
        #expect(result[0].percent == 15)
        #expect(result[1].units == 50)
    }

    @Test
    func `a network is read in full from the end of a full load until another one starts`() {
        let store = _NftStore(cacheUrl: URL.temporaryDirectory.appending(path: "\(UUID().uuidString).json"))
        let update = { (isFullLoading: Bool?, streamedAddresses: [String]?) in
            store.recordFullLoad(.init(
                accountId: "account", nfts: [], chain: .ton,
                isFullLoading: isFullLoading, streamedAddresses: streamedAddresses
            ))
        }

        update(true, nil)
        #expect(store.getAccountFullyLoadedChains(accountId: "account").isEmpty)
        update(false, ["nft-address"])
        #expect(store.getAccountFullyLoadedChains(accountId: "account") == [.ton])
        // A collection or a single NFT does not say whether the network was read in full
        update(nil, nil)
        #expect(store.getAccountFullyLoadedChains(accountId: "account") == [.ton])
        update(true, nil)
        #expect(store.getAccountFullyLoadedChains(accountId: "account").isEmpty)
    }

    @Test @MainActor
    func `visibility follows the preference before and after the gallery processes the change`() throws {
        let settings = SettingsStore.liveValue
        let wasLoaded = settings.hasLoadedSettings
        if !wasLoaded {
            let db = try DatabaseQueue()
            try makeMigrator().migrate(db)
            settings.use(db: db)
        }
        let original = AppStorageHelper.hideUnverifiedNfts
        defer {
            AppStorageHelper.hideUnverifiedNfts = original
            if !wasLoaded { settings.clean() }
        }

        let accountId = UUID().uuidString
        let store = _NftStore(cacheUrl: temporaryCacheUrl())
        let nft = ApiNft(chain: .ton, address: "unverified", isOnSale: false, isUnverified: true)
        store.handleEvent(.nftReceived(.init(accountId: accountId, nftAddress: nft.address, nft: nft)))

        // This store is not subscribed to notifications, so the queued change cannot race the first read.
        for hide in [!original, original] {
            AppStorageHelper.hideUnverifiedNfts = hide
            let expected = hide ? [] : [nft.id]
            #expect(store.getAccountShownNfts(accountId: accountId).map { Array($0.keys) } == expected)
            store.handleEvent(.hideUnverifiedNftsChanged)
            #expect(store.getAccountShownNfts(accountId: accountId).map { Array($0.keys) } == expected)
        }
    }

    @Test
    func `visible collections are sorted and a mixed collection appears in both groups`() async throws {
        let store = _NftStore(cacheUrl: temporaryCacheUrl())
        let accountId = UUID().uuidString
        let nfts = [
            ApiNft(chain: .ton, address: "1", collectionName: "Prints", collectionAddress: "p", isOnSale: false),
            ApiNft(chain: .ton, address: "2", collectionName: "Mixed", collectionAddress: "m", isOnSale: false, isTelegramGift: true),
            ApiNft(chain: .ton, address: "3", collectionName: "Mixed", collectionAddress: "m", isOnSale: false, isTelegramGift: false),
            ApiNft(chain: .ton, address: "4", collectionName: "Gifts", collectionAddress: "g", isOnSale: false, isTelegramGift: true),
            ApiNft(chain: .ton, address: "5", collectionName: "Prints", collectionAddress: "p", isOnSale: false),
            ApiNft(chain: .ton, address: "6", collectionName: "Hidden", collectionAddress: "h", isOnSale: false, isHidden: true),
            ApiNft(chain: .ton, address: "7", isOnSale: false),
        ]
        store.walletCore(event: .updateNfts(.init(accountId: accountId, nfts: nfts, chain: .ton)))
        try await waitUntil { store.getAccountNfts(accountId: accountId)?.count == nfts.count }

        let info = store.getCollections(accountId: accountId)
        let gifts = NftCollection(chain: .ton, address: "g", name: "Gifts")
        let mixed = NftCollection(chain: .ton, address: "m", name: "Mixed")
        let prints = NftCollection(chain: .ton, address: "p", name: "Prints")
        #expect(info.collections == [gifts, mixed, prints])
        #expect(info.telegramGiftsCollections == [gifts, mixed])
        #expect(info.notTelegramGiftsCollections == [mixed, prints])
    }

    @Test @MainActor
    func `NFT changes replace fields while preserving manual order and visibility choices`() async throws {
        let accountId = UUID().uuidString
        let db = try DatabaseQueue()
        try makeMigrator().migrate(db)
        try await db.write { db in
            try MAccount(id: accountId, title: nil, type: .view, byChain: [ApiChain: AccountChain]()).insert(db)
        }
        let store = _NftStore(cacheUrl: temporaryCacheUrl())
        await store.use(db: db, accountIds: [accountId])
        defer { WalletCoreData.remove(observer: store) }
        let initial = ["first", "middle", "last", "hidden"].map {
            ApiNft(chain: .ton, name: "Original", address: $0, isOnSale: false)
        }
        store.walletCore(event: .updateNfts(.init(accountId: accountId, nfts: initial, chain: .ton)))
        try await waitUntil { store.getAccountNfts(accountId: accountId)?.count == 4 }
        store.setHiddenByUser(accountId: accountId, nft: initial[1], isHidden: false)
        store.setHiddenByUser(accountId: accountId, nft: initial[3], isHidden: true)
        store.reorderNfts(accountId: accountId, orderedIdsHint: ["last", "middle", "first"])
        let orderedIds = Array(try #require(store.getAccountNfts(accountId: accountId)).keys)

        var changed = initial[1]
        changed.name = "Updated"
        changed.isOnSale = true
        changed.isHidden = true
        changed.metadata = .init(lottie: "https://example.com/updated.json")
        var hidden = initial[3]
        hidden.name = "Updated hidden NFT"
        store.walletCore(event: .nftChanged(.init(accountId: accountId, chain: .ton, nft: changed)))
        store.walletCore(event: .nftChanged(.init(accountId: accountId, chain: .ton, nft: hidden)))
        try await waitUntil { store.getNft(accountId: accountId, nftId: hidden.id)?.nft.name == hidden.name }

        #expect(Array(try #require(store.getAccountNfts(accountId: accountId)).keys) == orderedIds)
        let updated = try #require(store.getNft(accountId: accountId, nftId: changed.id))
        #expect(updated.nft.name == "Updated")
        #expect(updated.nft.isOnSale)
        #expect(updated.nft.metadata?.lottie == changed.metadata?.lottie)
        #expect(updated.isUnhiddenByUser)
        #expect(!updated.isHiddenByUser)
        #expect(!updated.shouldHide)
        #expect(store.getNft(accountId: accountId, nftId: hidden.id)?.isHiddenByUser == true)

        var automaticallyHidden = initial[2]
        automaticallyHidden.isHidden = true
        store.walletCore(event: .nftChanged(.init(accountId: accountId, chain: .ton, nft: automaticallyHidden)))
        try await waitUntil {
            store.getAccountNfts(accountId: accountId).map { Array($0.keys) } == ["middle", "first", "hidden", "last"]
        }
        let shown = try #require(store.getAccountShownNfts(accountId: accountId))
        #expect(Array(shown.keys) == ["middle", "first"])
        #expect(shown[changed.id]?.nft.name == "Updated")
    }

    @Test
    func `a missing changed NFT is inserted like a received NFT`() async throws {
        let store = _NftStore(cacheUrl: temporaryCacheUrl())
        let accountId = UUID().uuidString
        let existing = ApiNft(chain: .ton, address: "existing", isOnSale: false)
        let incoming = ApiNft(chain: .ton, name: "New NFT", address: "incoming", isOnSale: false)
        store.walletCore(event: .nftReceived(.init(accountId: accountId, nftAddress: existing.address, nft: existing)))
        store.walletCore(event: .nftChanged(.init(accountId: accountId, chain: .ton, nft: incoming)))
        try await waitUntil { store.getAccountNfts(accountId: accountId)?.count == 2 }

        #expect(Array(try #require(store.getAccountNfts(accountId: accountId)).keys) == [incoming.id, existing.id])
        #expect(store.getNft(accountId: accountId, nftId: incoming.id)?.nft.name == "New NFT")
        #expect(store.getAccountShownNfts(accountId: accountId)?.count == 2)
    }

    @Test @MainActor
    func `an NFT removed before its listing delta returns to the gallery on sale`() async throws {
        let store = _NftStore(cacheUrl: temporaryCacheUrl())
        let accountId = UUID().uuidString
        var nft = ApiNft(chain: .ton, address: "listed", isOnSale: false)
        store.walletCore(event: .nftReceived(.init(accountId: accountId, nftAddress: nft.address, nft: nft)))
        try await waitUntil { store.getNft(accountId: accountId, nftId: nft.id) != nil }
        withDependencies {
            $0[AccountSettingsStore.self] = AccountSettingsStore()
        } operation: {
            store.handleEvent(.nftSent(.init(
                accountId: accountId, chain: .ton, nftAddress: nft.address, newOwnerAddress: "marketplace"
            )))
        }
        #expect(store.getNft(accountId: accountId, nftId: nft.id) == nil)

        nft.isOnSale = true
        store.walletCore(event: .nftChanged(.init(accountId: accountId, chain: .ton, nft: nft)))
        try await waitUntil { store.getNft(accountId: accountId, nftId: nft.id)?.nft.isOnSale == true }

        #expect(store.getAccountShownNfts(accountId: accountId)?[nft.id]?.nft.isOnSale == true)
    }

    @Test @MainActor
    func `a change of the installed card replaces the card background`() async throws {
        let accountId = UUID().uuidString
        let db = try DatabaseQueue()
        try makeMigrator().migrate(db)
        try await db.write { db in
            try MAccount(id: accountId, title: nil, type: .mnemonic, byChain: [ApiChain: AccountChain]()).insert(db)
        }
        let settingsStore = AccountSettingsStore()
        await settingsStore.use(db: db)
        defer { WalletCoreData.remove(observer: settingsStore) }
        withDependencies {
            $0.accountStore = _AccountStore(db: db)
            $0[AccountSettingsStore.self] = settingsStore
        } operation: {
            let store = _NftStore(cacheUrl: temporaryCacheUrl())
            let settings = settingsStore.for(accountId: accountId)
            let installed = ApiNft(
                chain: .ton, name: "Card", address: "installed", collectionAddress: MYWALLET_CARDS_COLLECTION,
                isOnSale: false
            )
            settings.setBackgroundNft(installed)

            let other = ApiNft(chain: .ton, name: "Other card", address: "other", collectionAddress: MYWALLET_CARDS_COLLECTION, isOnSale: false)
            store.replaceInstalledMyWalletCard(accountId: accountId, nft: other)
            #expect(settings.backgroundNft?.id == installed.id)
            #expect(settings.backgroundNft?.name == "Card")

            var changed = installed
            changed.name = "Renamed card"
            changed.metadata = .init(lottie: "https://example.com/card.json")
            store.replaceInstalledMyWalletCard(accountId: accountId, nft: changed)
            // `ApiNft` equality compares only the chain and the address
            #expect(settings.backgroundNft?.id == changed.id)
            #expect(settings.backgroundNft?.name == "Renamed card")
            #expect(settings.backgroundNft?.metadata?.lottie == changed.metadata?.lottie)
        }
    }

    @Test @MainActor
    func `a completed empty inventory survives relaunch and distinguishes an offline receipt from first import`() async throws {
        let id = "cards-mainnet"
        let db = try DatabaseQueue()
        try makeMigrator().migrate(db)
        let account = MAccount(id: id, title: nil, type: .mnemonic, byChain: [.ton: AccountChain(address: "owner")])
        try await db.write { db in try account.insert(db) }
        let first = _AssetsAndActivityDataStore()
        await first.use(db: db)
        defer { WalletCoreData.remove(observer: first) }
        // A receipt can race the first full scan. Only the completed inventory establishes the baseline.
        let premature = await first.addOwnedMyWalletCardAddressIfNeeded(accountId: id, address: "early")
        #expect(!premature)
        let previous = await first.replaceCardInventory(accountId: id, addresses: [])
        #expect(previous == nil)

        let restarted = _AssetsAndActivityDataStore()
        await restarted.use(db: db)
        defer { WalletCoreData.remove(observer: restarted) }
        let beforeReceipt = await restarted.replaceCardInventory(accountId: id, addresses: ["received"])
        #expect(beforeReceipt == [])
        let beforeRescan = await restarted.replaceCardInventory(accountId: id, addresses: ["received"])
        #expect(beforeRescan == ["received"])
        let newCard = await restarted.addOwnedMyWalletCardAddressIfNeeded(accountId: id, address: "another")
        #expect(newCard)
    }

    @Test @MainActor
    func `synced cards follow the exact owner and a reset survives an automatic install`() async throws {
        let accountId = "0-mainnet"
        let db = try DatabaseQueue()
        try makeMigrator().migrate(db)
        let account = MAccount(id: accountId, title: nil, type: .mnemonic, byChain: [.ton: AccountChain(address: "owner")])
        try await db.write { db in try account.insert(db) }
        let settings = AccountSettingsStore()
        await settings.use(db: db)
        defer { WalletCoreData.remove(observer: settings) }
        withDependencies {
            $0.accountStore = _AccountStore.makePreview(accounts: [account], selectedAccountId: accountId)
            $0[AccountSettingsStore.self] = settings
        } operation: {
            let local = settings.for(accountId: accountId)
            let card = ApiNft(chain: .ton, address: "card", collectionAddress: MYWALLET_CARDS_COLLECTION, isOnSale: false)
            settings.walletCore(event: .updateWalletCard(.init(
                accountId: accountId, ownerAddress: "owner", revision: 1, isPublic: false, status: .active, effects: [], nft: card
            )))
            #expect(local.backgroundNft?.address == card.address)
            #expect(local.walletCard?.isPublic == false)
            #expect(local.accentColorNft == nil)
            settings.walletCore(event: .updateWalletCard(.init(
                accountId: accountId, ownerAddress: "owner", revision: 1, isPublic: false, status: .unverified, effects: [], nft: nil
            )))
            #expect(local.backgroundNft?.address == card.address)
            for owner in ["other", "owner"] {
                settings.walletCore(event: .updateWalletCard(.init(
                    accountId: accountId, ownerAddress: owner, revision: 2, isPublic: false, status: .none, effects: [], nft: nil
                )))
                #expect((local.backgroundNft == nil) == (owner == "owner"))
            }
            let store = _NftStore(cacheUrl: temporaryCacheUrl())
            store.installMyWalletCardIfNeeded(accountId: accountId, nft: card)
            #expect(local.backgroundNft == nil)
        }
        try await waitUntil {
            (try? db.read { try MAccountSettings.fetchOne($0, key: accountId)?.syncedCardOwner }) == "owner"
        }

        // The next start: the server has not answered yet, and the address may belong to another wallet by then
        for (address, isInstalled) in [("owner", false), ("another", true)] {
            let restarted = AccountSettingsStore()
            await restarted.use(db: db)
            defer { WalletCoreData.remove(observer: restarted) }
            // The tested account is not the current one, whose accent would recolor the app
            let accounts = [("current", "current"), (accountId, address)].map { id, address in
                MAccount(id: id, title: nil, type: .mnemonic, byChain: [.ton: AccountChain(address: address)])
            }
            withDependencies {
                $0.accountStore = _AccountStore.makePreview(accounts: accounts, selectedAccountId: "current")
                $0[AccountSettingsStore.self] = restarted
            } operation: {
                let card = ApiNft(chain: .ton, address: "card", collectionAddress: MYWALLET_CARDS_COLLECTION, isOnSale: false)
                #expect(restarted.for(accountId: accountId).walletCard == nil)
                _NftStore(cacheUrl: temporaryCacheUrl()).installMyWalletCardIfNeeded(accountId: accountId, nft: card)
                #expect((restarted.for(accountId: accountId).backgroundNft != nil) == isInstalled)
            }
        }
    }

    @Test @MainActor
    func `a view wallet restores only its published card and forgets it on hide`() async throws {
        let id = "view-mainnet"
        let account = MAccount(id: id, title: nil, type: .view, byChain: [.ton: AccountChain(address: "owner")])
        let db = try DatabaseQueue()
        try makeMigrator().migrate(db)
        try await db.write { db in try account.insert(db) }
        let settings = AccountSettingsStore()
        await settings.use(db: db)
        defer { WalletCoreData.remove(observer: settings) }
        withDependencies {
            $0.accountStore = _AccountStore.makePreview(accounts: [account], selectedAccountId: id)
            $0[AccountSettingsStore.self] = settings
        } operation: {
            let local = settings.for(accountId: id)
            let card = ApiNft(chain: .ton, ownerAddress: "owner", address: "card", collectionAddress: MYWALLET_CARDS_COLLECTION, isOnSale: false)
            local.setBackgroundNft(card)
            #expect(local.backgroundNft == nil)
            settings.walletCore(event: .updateWalletCard(.init(
                accountId: id, ownerAddress: "owner", revision: 0, isPublic: nil, status: .active, effects: [], nft: card
            )))
            #expect(local.backgroundNft?.address == "card")
            #expect(local.walletCard?.isPublic == nil)
        }
        try await waitUntil {
            (try? db.read { try MAccountSettings.fetchOne($0, key: id)?.publicCard?.address }) == "card"
        }
        let restarted = AccountSettingsStore()
        await restarted.use(db: db)
        defer { WalletCoreData.remove(observer: restarted) }
        withDependencies {
            $0.accountStore = _AccountStore.makePreview(accounts: [account], selectedAccountId: id)
            $0[AccountSettingsStore.self] = restarted
        } operation: {
            let local = restarted.for(accountId: id)
            #expect(local.walletCard == nil)
            #expect(local.backgroundNft?.address == "card")
            var refreshed = local.backgroundNft
            refreshed?.metadata = .init(mtwCardId: 5)
            restarted.walletCore(event: .updateWalletCard(.init(
                accountId: id, ownerAddress: "owner", revision: 0, isPublic: nil, status: .active, effects: [], nft: refreshed
            )))
            #expect(local.backgroundNft?.metadata?.mtwCardId == 5)
        }
        try await waitUntil {
            (try? db.read { try MAccountSettings.fetchOne($0, key: id)?.publicCard?.metadata?.mtwCardId }) == 5
        }
        withDependencies {
            $0.accountStore = _AccountStore.makePreview(accounts: [account], selectedAccountId: id)
            $0[AccountSettingsStore.self] = restarted
        } operation: {
            let local = restarted.for(accountId: id)
            restarted.walletCore(event: .updateWalletCard(.init(
                accountId: id, ownerAddress: "owner", revision: 0, isPublic: nil, status: .none, effects: [], nft: nil
            )))
            #expect(local.backgroundNft == nil)
        }
        try await waitUntil {
            (try? db.read { try MAccountSettings.fetchOne($0, key: id)?.publicCard }) == nil
        }
    }

    private func temporaryCacheUrl() -> URL {
        URL.temporaryDirectory.appending(path: "\(UUID().uuidString).json")
    }

    private func waitUntil(_ condition: () -> Bool) async throws {
        let deadline = ContinuousClock.now.advanced(by: .seconds(2))
        while !condition(), ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(condition())
    }
}
