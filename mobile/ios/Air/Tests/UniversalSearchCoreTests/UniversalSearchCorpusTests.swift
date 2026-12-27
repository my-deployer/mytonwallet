import Foundation
import Testing
import UniversalSearchCore

@Suite("Universal Search source snapshots")
struct UniversalSearchCorpusTests {
    private let now = Date(timeIntervalSince1970: 2_000_000)

    @Test
    func `records of one entity are found by the fields of each and open as the most authoritative one`() throws {
        let entityID = SearchEntityID("application:example.org")
        let url = SearchAttributeKey("url")
        let icon = SearchAttributeKey("icon")
        let catalogue = SearchDocument(
            id: entityID, kind: .application,
            fields: [.init("Example", kind: .title)],
            attributes: [.init(key: url, value: "https://example.org/")]
        )
        let connected = SearchDocument(
            id: entityID, kind: .application,
            fields: [.init("Example", kind: .title), .init("My Exchange", kind: .title)],
            attributes: [.init(key: url, value: "https://www.example.org"), .init(key: icon, value: "icon.png")],
            signals: .init(traits: [.connected])
        )
        let corpus = UniversalSearchCorpus(snapshots: [
            snapshot(id: "connected", authority: 10, documents: [connected]),
            snapshot(id: "catalogue", authority: 100, documents: [catalogue]),
        ])

        let documents = corpus.documents(at: now)
        let document = try #require(documents.first)
        #expect(documents.count == 1)
        #expect(document.fields.map(\.value) == ["Example", "My Exchange"])
        #expect(document.attributeValue(for: url) == "https://example.org/")
        #expect(document.attributeValue(for: icon) == "icon.png")
        #expect(document.signals.traits == [.connected])
    }

    @Test
    func `replacing or removing snapshot cannot leave stale signals behind`() {
        let entityID = SearchEntityID("app:wallet")
        let document = SearchDocument(
            id: entityID,
            kind: .application,
            fields: [.init("Wallet", kind: .title)]
        )
        let connections = snapshot(id: "connections", authority: 10, contributions: [
            .init(entityID: entityID, signals: .init(traits: .connected)),
        ])
        var corpus = UniversalSearchCorpus(snapshots: [
            snapshot(id: "local", authority: 100, documents: [document]), connections,
        ])

        #expect(corpus.documents(at: now).first?.signals.traits == .connected)

        corpus.replace(snapshot(id: "connections", authority: 10))
        #expect(corpus.documents(at: now).first?.signals.traits == [])

        corpus.replace(connections)
        corpus.remove(sourceID: SearchSourceID("connections"))
        #expect(corpus.documents(at: now).first?.signals.traits == [])
    }

    @Test
    func `expired snapshots disappear while stale snapshots remain usable`() {
        let expiredDocument = SearchDocument(
            id: SearchEntityID("token:expired"),
            kind: .token,
            fields: [.init("Expired", kind: .title)]
        )
        let staleDocument = SearchDocument(
            id: SearchEntityID("token:stale"),
            kind: .token,
            fields: [.init("Stale", kind: .title)]
        )
        let corpus = UniversalSearchCorpus(snapshots: [
            snapshot(
                id: "expired",
                authority: 10,
                expiresAt: now.addingTimeInterval(-1),
                documents: [expiredDocument]
            ),
            snapshot(
                id: "stale",
                authority: 10,
                expiresAt: now.addingTimeInterval(-1),
                staleUntil: now.addingTimeInterval(10),
                documents: [staleDocument]
            ),
        ])

        #expect(corpus.documents(at: now).map(\.id) == [staleDocument.id])
        #expect(corpus.nextUsabilityBoundary(after: now) == now.addingTimeInterval(10))
        #expect(corpus.nextUsabilityBoundary(after: now.addingTimeInterval(11)) == nil)
    }

    private func snapshot(
        id: String,
        authority: Int,
        expiresAt: Date? = nil,
        staleUntil: Date? = nil,
        documents: [SearchDocument] = [],
        contributions: [SearchSignalContribution] = []
    ) -> UniversalSearchSourceSnapshot {
        UniversalSearchSourceSnapshot(
            sourceID: SearchSourceID(id),
            authority: authority,
            generatedAt: now,
            expiresAt: expiresAt,
            staleUntil: staleUntil,
            documents: documents,
            signalContributions: contributions
        )
    }
}
