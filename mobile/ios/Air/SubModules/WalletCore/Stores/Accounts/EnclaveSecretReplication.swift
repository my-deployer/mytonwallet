import NativeEnclave

enum EnclaveSecretReplication {
    /// The secret is encrypted before the SDK keeps accounts, so a grant lapsing or revoked by a lock meanwhile
    /// cannot leave them without it; a store that fails anyway takes the accounts back out before rethrowing.
    static func addAccounts<Sealed, Result>(
        seal: () async throws -> Sealed,
        add: () async throws -> Result,
        accountIds: (Result) -> [String],
        store: ([String], Sealed) async throws -> Void,
        settle: (Sealed, _ spend: Bool) async -> Void,
        rollback: ([String], Sealed) async -> Bool
    ) async throws -> Result {
        let sealed = try await seal()
        let result: Result
        do {
            result = try await add()
        } catch {
            await settle(sealed, false)
            throw error
        }
        let ids = accountIds(result)
        do {
            try await store(ids, sealed)
        } catch {
            // A rollback the SDK did not confirm keeps the use spent, or a retry would add a second set.
            let cleared = await rollback(ids, sealed)
            await settle(sealed, !cleared)
            throw error
        }
        await settle(sealed, true)
        return result
    }

    static func importSecret(
        accountIds: [String],
        importPrimary: (String) async throws -> Void,
        duplicate: (String, String) async throws -> Void,
        existingIds: (Set<String>) async throws -> Set<String>
    ) async throws {
        let expectedIds = Set(accountIds)
        guard let primaryId = accountIds.first,
              expectedIds.count == accountIds.count else {
            throw EnclaveError.malformedEncryptedPayload
        }

        try await importPrimary(primaryId)
        for accountId in accountIds.dropFirst() {
            try await duplicate(primaryId, accountId)
        }
        try await verify(expectedIds: expectedIds, existingIds: existingIds)
    }

    static func duplicateSecret(
        from sourceId: String,
        to targetIds: [String],
        duplicate: (String, String) async throws -> Void,
        existingIds: (Set<String>) async throws -> Set<String>
    ) async throws {
        let expectedIds = Set(targetIds)
        guard expectedIds.count == targetIds.count,
              !expectedIds.contains(sourceId) else {
            throw EnclaveError.malformedEncryptedPayload
        }

        for targetId in targetIds {
            try await duplicate(sourceId, targetId)
        }
        try await verify(expectedIds: expectedIds, existingIds: existingIds)
    }

    private static func verify(
        expectedIds: Set<String>,
        existingIds: (Set<String>) async throws -> Set<String>
    ) async throws {
        guard try await existingIds(expectedIds) == expectedIds else {
            throw EnclaveError.malformedEncryptedPayload
        }
    }
}
