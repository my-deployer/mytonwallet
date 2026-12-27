import Foundation
import GRDB
import OSLog
import UniversalSearchCore

private let persistenceLog = Logger(
    subsystem: "io.mywallet.air",
    category: "UniversalSearchPersistence"
)

/// Opens its database on first use, off the caller's thread. The database is a rebuildable cache: a file written in
/// another format, or one that fails to open, is deleted and created anew.
public actor GRDBUniversalSearchIndexStore: UniversalSearchIndexStore {
    public static let defaultDatabaseURL = URL.applicationSupportDirectory
        .appendingPathComponent("air", isDirectory: true)
        .appendingPathComponent("search", isDirectory: true)
        .appendingPathComponent("UniversalSearch.sqlite", isDirectory: false)

    /// Stored in `user_version`. Bump it whenever the schema or the payload encoding changes.
    private static let formatVersion = 6
    /// A source keeps its snapshots of this many scopes, the ones it was used in most recently. Every account has its
    /// own scope, and a snapshot of the token catalog takes megabytes.
    private static let maxScopesPerSource = 4

    private let databaseURL: URL
    private var database: DatabasePool?

    public init(databaseURL: URL = GRDBUniversalSearchIndexStore.defaultDatabaseURL) {
        self.databaseURL = databaseURL
    }

    public func snapshots(
        forScopeKeys scopeKeys: Set<String>
    ) async throws -> [UniversalSearchSourceSnapshot] {
        guard !scopeKeys.isEmpty else { return [] }
        return try await openedDatabase().write { db in
            var snapshots: [UniversalSearchSourceSnapshot] = []
            let useOrder = try Self.nextUseOrder(db)
            for scopeKey in scopeKeys.sorted() {
                try db.execute(
                    sql: "UPDATE search_source_snapshots SET use_order = ? WHERE scope_key = ?",
                    arguments: [useOrder, scopeKey]
                )
                snapshots.append(contentsOf: try Self.loadSnapshots(db, scopeKey: scopeKey))
            }
            return snapshots
        }
    }

    public func replace(
        _ snapshot: UniversalSearchSourceSnapshot,
        scopeKey: String
    ) async throws {
        let payload = try Self.encode(snapshot)
        try await openedDatabase().write { db in
            try db.execute(
                sql: """
                    INSERT INTO search_source_snapshots (scope_key, source_id, payload, use_order)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT (scope_key, source_id)
                    DO UPDATE SET payload = excluded.payload, use_order = excluded.use_order
                    """,
                arguments: [scopeKey, snapshot.sourceID.rawValue, payload, try Self.nextUseOrder(db)]
            )
            try Self.removeLeastRecentlyUsedScopes(sourceID: snapshot.sourceID, db: db)
        }
    }

    public func removeSnapshot(
        sourceID: SearchSourceID,
        scopeKey: String
    ) async throws {
        try await openedDatabase().write { db in
            try Self.removeSnapshot(sourceID: sourceID, scopeKey: scopeKey, db: db)
        }
    }

    private func openedDatabase() throws -> DatabasePool {
        if let database {
            return database
        }
        let database = try Self.openDatabase(at: databaseURL)
        self.database = database
        return database
    }

    private static func openDatabase(at databaseURL: URL) throws -> DatabasePool {
        var directoryURL = databaseURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directoryURL, withIntermediateDirectories: true)
        var resourceValues = URLResourceValues()
        resourceValues.isExcludedFromBackup = true
        try? directoryURL.setResourceValues(resourceValues)

        do {
            if let database = try openDatabaseInCurrentFormat(at: databaseURL) {
                return database
            }
        } catch {
            persistenceLog.error(
                "Discarding unreadable search index error=\(String(describing: error), privacy: .public)"
            )
        }
        try removeDatabaseFiles(at: databaseURL)
        let database = try makeDatabasePool(at: databaseURL)
        try database.write { db in
            try createSchema(db)
        }
        return database
    }

    /// Returns `nil` when there is no database file or it was written in another format
    private static func openDatabaseInCurrentFormat(at databaseURL: URL) throws -> DatabasePool? {
        guard FileManager.default.fileExists(atPath: databaseURL.path(percentEncoded: false)) else { return nil }
        let database = try makeDatabasePool(at: databaseURL)
        let storedFormatVersion = try database.read { db in
            try Int.fetchOne(db, sql: "PRAGMA user_version")
        }
        guard storedFormatVersion == formatVersion else {
            try database.close()
            return nil
        }
        return database
    }

    private static func makeDatabasePool(at databaseURL: URL) throws -> DatabasePool {
        var configuration = Configuration()
        configuration.foreignKeysEnabled = true
        configuration.label = "UniversalSearch"
        return try DatabasePool(
            path: databaseURL.path(percentEncoded: false),
            configuration: configuration
        )
    }

    private static func removeDatabaseFiles(at databaseURL: URL) throws {
        let fileManager = FileManager.default
        for url in [
            databaseURL,
            URL(filePath: databaseURL.path(percentEncoded: false) + "-wal"),
            URL(filePath: databaseURL.path(percentEncoded: false) + "-shm"),
        ] where fileManager.fileExists(atPath: url.path(percentEncoded: false)) {
            try fileManager.removeItem(at: url)
        }
    }

    private static func createSchema(_ db: Database) throws {
        try db.create(table: "search_source_snapshots") { table in
            table.column("scope_key", .text).notNull()
            table.column("source_id", .text).notNull()
            table.column("payload", .blob).notNull()
            table.column("use_order", .integer).notNull()
            table.primaryKey(["scope_key", "source_id"])
        }
        try db.execute(sql: "PRAGMA user_version = \(formatVersion)")
    }

    private static func nextUseOrder(_ db: Database) throws -> Int64 {
        try Int64.fetchOne(db, sql: "SELECT coalesce(max(use_order), 0) + 1 FROM search_source_snapshots") ?? 1
    }

    private static func removeLeastRecentlyUsedScopes(sourceID: SearchSourceID, db: Database) throws {
        let scopeKeys = try String.fetchAll(
            db,
            sql: """
                SELECT scope_key FROM search_source_snapshots
                WHERE source_id = ?
                ORDER BY use_order DESC
                LIMIT -1 OFFSET ?
                """,
            arguments: [sourceID.rawValue, maxScopesPerSource]
        )
        for scopeKey in scopeKeys {
            try removeSnapshot(sourceID: sourceID, scopeKey: scopeKey, db: db)
        }
    }

    private static func removeSnapshot(sourceID: SearchSourceID, scopeKey: String, db: Database) throws {
        try db.execute(
            sql: """
                DELETE FROM search_source_snapshots
                WHERE scope_key = ? AND source_id = ?
                """,
            arguments: [scopeKey, sourceID.rawValue]
        )
    }

    private static func loadSnapshots(
        _ db: Database,
        scopeKey: String
    ) throws -> [UniversalSearchSourceSnapshot] {
        let rows = try Row.fetchAll(
            db,
            sql: """
                SELECT source_id, payload FROM search_source_snapshots
                WHERE scope_key = ? ORDER BY source_id
                """,
            arguments: [scopeKey]
        )
        var snapshots: [UniversalSearchSourceSnapshot] = []
        var corruptSourceIDs: [String] = []
        for row in rows {
            let sourceID: String = row["source_id"]
            let payload: Data = row["payload"]
            do {
                snapshots.append(try decode(UniversalSearchSourceSnapshot.self, from: payload))
            } catch {
                persistenceLog.error(
                    "Discarding corrupt search snapshot source=\(sourceID, privacy: .public) error=\(String(describing: error), privacy: .public)"
                )
                corruptSourceIDs.append(sourceID)
            }
        }
        for sourceID in corruptSourceIDs {
            try db.execute(
                sql: "DELETE FROM search_source_snapshots WHERE scope_key = ? AND source_id = ?",
                arguments: [scopeKey, sourceID]
            )
        }
        return snapshots
    }

    private static func encode<T: Encodable>(_ value: T) throws -> Data {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .millisecondsSince1970
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(value)
    }

    private static func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        return try decoder.decode(type, from: data)
    }
}
