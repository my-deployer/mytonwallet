// Should match `MIN_STORAGE_VERSION_FOR_AUTH_BYPASS` in `src/config.ts`, `Config.swift` and `WSecureStorage.kt` when
// the last migration needs the secrets, so the clients ask for the password at start until it is done
export const actualStateVersion = 24;
/** Migrations after this version need the password */
export const LAST_STATE_VERSION_WITHOUT_SECRETS = 23;
