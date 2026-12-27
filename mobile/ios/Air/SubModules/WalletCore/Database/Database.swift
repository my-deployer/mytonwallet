
import Foundation
import GRDB
import WalletContext

public let dbUrl = URL.documentsDirectory.appending(components: "air", "db", "db.sqlite")
private let log = Log("Database")

// todo: replace with isolated or UnfairLock
nonisolated(unsafe) public var db: (any DatabaseWriter)?

public func connectToDatabase() throws -> any DatabaseWriter {
    
    try FileManager.default.createDirectory(at: dbUrl.deletingLastPathComponent(), withIntermediateDirectories: true)
    
    var configuration = Configuration()
    configuration.foreignKeysEnabled = true
    #if DEBUG
//    configuration.publicStatementArguments = true
    #endif
    configuration.prepareDatabase { db in
        db.trace(options: .profile) { sql in
//            log.info("[SQL] \(sql, .public)")
            log.info("[SQL] \(sql.description, .public)", fileOnly: true)
        }
    }

    let pool = try DatabasePool(path: dbUrl.path(percentEncoded: false), configuration: configuration)
    
    let migratior = makeMigrator()
    try migratior.migrate(pool)
    
    log.info("open '\(dbUrl.path(percentEncoded: false), .public)'")
    
    return pool
}

enum AccountSelectionError: Error {
    case missingRow
    case notSaved
}

extension Database {
    func savedAccountId() throws -> String? {
        guard let row = try Row.fetchOne(
            self,
            sql: "SELECT current_account_id FROM common WHERE id = ?",
            arguments: [SINGLETON_TABLE_ROW_ID]
        ) else {
            throw AccountSelectionError.missingRow
        }
        return try row.decode(forColumn: "current_account_id")
    }

    func saveAccountId(_ id: String?) throws {
        try execute(
            sql: "UPDATE common SET current_account_id = ? WHERE id = ?",
            arguments: [id, SINGLETON_TABLE_ROW_ID]
        )
        guard changesCount == 1 else { throw AccountSelectionError.notSaved }
    }
}
