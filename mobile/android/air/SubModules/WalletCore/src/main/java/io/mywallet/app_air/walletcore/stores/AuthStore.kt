package io.mywallet.app_air.walletcore.stores

import androidx.fragment.app.FragmentActivity
import io.mywallet.app_air.native_enclave.EnclaveManager
import io.mywallet.app_air.native_enclave.auth.AuthType
import io.mywallet.app_air.walletbasecontext.logger.Logger
import io.mywallet.app_air.walletcontext.WalletContextManager
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.secureStorage.WSecureStorage
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.api.cleanupLegacyAuthAfterMigration
import io.mywallet.app_air.walletcore.api.cleanupLegacyBiometricAuthIfMigrated
import io.mywallet.app_air.walletcore.api.enclaveAuthorize
import io.mywallet.app_air.walletcore.api.enclaveMigrateAuth
import io.mywallet.app_air.walletcore.api.enclaveMigrateFromLegacy
import io.mywallet.app_air.walletcore.api.resetAccounts
import io.mywallet.app_air.walletcore.helpers.LegacyMigration
import io.mywallet.app_air.walletcore.helpers.MultichainUpgradeMigration
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class AuthCooldownError(val cooldownDate: Long) : Exception()

/**
 * How long an authorization stays a live permission to read the master key while nothing has spent
 * it. A grant its operation never took - a confirmation the user backed out of, a submit that
 * failed - would otherwise last as long as the process runs, so every mint says which it is.
 */
enum class AuthSessionLifetime(val ms: Long) {
    /** The read follows the authorization by moments: a transfer, a swap, an export. */
    OPERATION(5 * 60 * 1000),

    /**
     * The grant is handed to a flow the user paces - copying down 24 words, typing a mnemonic in -
     * and is spent only once that flow reaches its end, however long the user takes or whether the
     * app locks meanwhile; it stays usage-counted.
     */
    USER_PACED_FLOW(EnclaveManager.NO_SESSION_DEADLINE_MS)
}

object AuthStore : IStore {
    @Volatile
    private var secretMigrationRun: Job? = null

    private var failedLoginAttempts: Int
        get() {
            return WSecureStorage.getFailedLoginAttempts() ?: 0
        }
        set(value) {
            WSecureStorage.setFailedLoginAttempts(value)
        }

    private var lastFailedAttempt: Long
        get() {
            return WSecureStorage.getLastFailedAttempt() ?: 0
        }
        set(value) {
            WSecureStorage.setLastFailedAttempt(value)
        }

    private val shouldDelayVerification: Boolean
        get() {
            return failedLoginAttempts >= 5
        }

    fun getCooldownDate(): Long =
        lastFailedAttempt + cooldownForNumberOfFailedAttempts(failedLoginAttempts)

    private var longSessionToken: String? = null
    private var longSessionValidUntil = 0L

    private val isRememberPasscodeEnabled: Boolean
        get() = WGlobalStorage.getIsAutoConfirmEnabled()

    fun getAutoConfirmToken(): String? {
        if (!isRememberPasscodeEnabled) return null
        val token = longSessionToken ?: return null
        // The enclave times the session on a clock the user cannot set back, so the wall clock
        // alone would keep offering a token the enclave has already dropped.
        if (System.currentTimeMillis() >= longSessionValidUntil ||
            !EnclaveManager.sharedInstance.isSessionUsable(token, 0)
        ) {
            clearLongSession()
            return null
        }
        return token
    }

    fun getAutoConfirmValidUntil(): Long? =
        if (getAutoConfirmToken() != null) longSessionValidUntil else null

    fun clearLongSession() {
        longSessionToken = null
        longSessionValidUntil = 0L
    }

    /**
     * Authorizes via the enclave using passcode.
     * Returns the enclave session token on success, not the passcode itself.
     *
     * If the user is upgrading from the old Capacitor app (has accounts but no authTypes),
     * routes through legacy migration: decrypts old mnemonics with the passcode and
     * re-encrypts them under the new enclave auth system.
     *
     * @param sessionLifetime How long the grant may sit unspent before it is swept as a leftover.
     *   A flow that hands the token on to a screen the user paces has to say so, or the token dies
     *   under the user's hands.
     */
    fun authorize(
        activity: FragmentActivity,
        passcode: String,
        extraUsages: Int = 0,
        forceLongSession: Boolean = false,
        sessionLifetime: AuthSessionLifetime = AuthSessionLifetime.OPERATION,
        callback: (
            success: Boolean,
            enclaveToken: String?,
            cooldownDate: Long?,
            error: MBridgeError?
        ) -> Unit
    ) {
        val now = System.currentTimeMillis()
        val cooldownDate = getCooldownDate()
        val waitFor = cooldownDate - now

        if (waitFor > 0) {
            throw AuthCooldownError(cooldownDate)
        }

        fun performAuth() {
            WalletCore.scope.launch {
                val needsLegacyMigration = LegacyMigration.needsMigration()
                if (needsLegacyMigration) {
                    withContext(Dispatchers.Main) {
                        performLegacyMigration(
                            activity,
                            passcode,
                            1 + extraUsages,
                            sessionLifetime,
                            callback
                        )
                    }
                } else {
                    // A remembered passcode's span is shorter than a user-paced flow, so such a flow
                    // keeps its own grant and the remembered session is created beside it.
                    val isOperation = sessionLifetime == AuthSessionLifetime.OPERATION
                    val shouldCreateLongSession =
                        forceLongSession || (isRememberPasscodeEnabled && isOperation)
                    val remembersBeside = isRememberPasscodeEnabled && !shouldCreateLongSession
                    WalletCore.enclaveAuthorize(
                        activity,
                        AuthType.PASSCODE,
                        shouldCreateLongSession,
                        passcode,
                        onAuthenticated = { createSession ->
                            createSession.accept(1 + extraUsages)
                        },
                        sessionLifetime = sessionLifetime,
                        onRemembered = if (remembersBeside) {
                            { token, validUntil ->
                                WalletCore.scope.launch(Dispatchers.Main) {
                                    longSessionToken = token
                                    longSessionValidUntil = validUntil
                                }
                            }
                        } else {
                            null
                        }
                    ) { token, validUntil, error ->
                        WalletCore.scope.launch(Dispatchers.Main) {
                            if (token != null) {
                                if (shouldCreateLongSession && validUntil > 0) {
                                    longSessionToken = token
                                    longSessionValidUntil = validUntil
                                }
                                submitSuccessfulLogin()
                                callback(true, token, null, null)
                            } else if (error != null) {
                                callback(false, null, null, error)
                            } else {
                                submitFailedLogin()
                                callback(false, null, getCooldownDate(), null)
                            }
                        }
                    }
                }
            }
        }

        if (shouldDelayVerification) {
            android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
                performAuth()
            }, 1000)
        } else {
            performAuth()
        }
    }

    fun authorizeWithBiometrics(
        activity: FragmentActivity,
        onBridgeReady: () -> Unit,
        onAuthenticated: () -> Unit,
        extraUsages: Int = 0,
        sessionLifetime: AuthSessionLifetime = AuthSessionLifetime.OPERATION,
        callback: (enclaveToken: String?) -> Unit
    ) {
        if (!WGlobalStorage.isLegacyBiometricActivated()) {
            authorizeWithNativeBiometrics(
                activity,
                onAuthenticated,
                extraUsages,
                sessionLifetime,
                callback
            )
            return
        }

        WalletCore.doOnBridgeReady {
            WalletCore.scope.launch {
                val usageCount = 1 + extraUsages

                withContext(Dispatchers.Main) {
                    onBridgeReady()
                    val onAuthorized: (String?) -> Unit = callback

                    if (WGlobalStorage.isLegacyBiometricActivated()) {
                        LegacyMigration.migrateBiometricsToEnclave(
                            activity,
                            usageCount,
                            sessionLifetime,
                            onAuthorized
                        )
                    } else {
                        WalletCore.enclaveAuthorize(
                            activity,
                            AuthType.BIOMETRIC,
                            false,
                            null,
                            usageCount,
                            sessionLifetime
                        ) { token, _, _ ->
                            onAuthorized(token)
                        }
                    }
                }
            }
        }
    }

    private fun authorizeWithNativeBiometrics(
        activity: FragmentActivity,
        onAuthenticated: () -> Unit,
        extraUsages: Int,
        sessionLifetime: AuthSessionLifetime,
        callback: (enclaveToken: String?) -> Unit
    ) {
        EnclaveManager.sharedInstance.authorizeWithBiometrics(
            activity,
            sessionLifetime.ms,
            { createSession ->
                onAuthenticated()
                WalletCore.doOnBridgeReady {
                    WalletCore.scope.launch(Dispatchers.Main) {
                        createSession.accept(1 + extraUsages)
                    }
                }
            },
            object : EnclaveManager.SessionCallback {
                override fun onSuccess(token: String?, validUntil: Long) {
                    callback(token)
                }

                override fun onError(error: String?) {
                    callback(null)
                }
            }
        )
    }

    private fun performLegacyMigration(
        activity: FragmentActivity,
        passcode: String,
        usageCount: Int,
        sessionLifetime: AuthSessionLifetime,
        callback: (
            success: Boolean,
            enclaveToken: String?,
            cooldownDate: Long?,
            error: MBridgeError?
        ) -> Unit
    ) {
        WalletCore.enclaveMigrateFromLegacy(
            activity,
            passcode,
            usageCount,
            sessionLifetime
        ) { token, error ->
            if (token == null) {
                if (error != null) {
                    callback(false, null, null, error)
                } else {
                    submitFailedLogin()
                    callback(false, null, getCooldownDate(), null)
                }
                return@enclaveMigrateFromLegacy
            }

            submitSuccessfulLogin()

            WalletCore.cleanupLegacyAuthAfterMigration()

            if (WGlobalStorage.isLegacyBiometricActivated()) {
                Logger.i(
                    Logger.LogTag.ENCLAVE,
                    "Legacy biometric migration: migrating authentication after passcode unlock"
                )
                WalletCore.enclaveMigrateAuth(
                    activity,
                    token,
                    AuthType.BIOMETRIC,
                    null,
                    false,
                    usageCount,
                    sessionLifetime
                ) { newToken, error ->
                    if (newToken != null) {
                        WalletCore.cleanupLegacyBiometricAuthIfMigrated()
                        Logger.i(
                            Logger.LogTag.ENCLAVE,
                            "Legacy biometric migration: authentication migrated"
                        )
                    } else {
                        Logger.e(
                            Logger.LogTag.ENCLAVE,
                            "Legacy biometric migration: authentication migration failed " +
                                "reason=${error?.type?.name ?: "missing_token"}; " +
                                "continuing with passcode session"
                        )
                    }
                    callback(true, newToken ?: token, null, null)
                }
            } else {
                callback(true, token, null, null)
            }
        }
    }

    fun isSecretMigrationPending(): Boolean = MultichainUpgradeMigration.isPending()

    fun isSecretMigrationRunning(): Boolean = secretMigrationRun?.isActive == true

    // Short sessions keep unspent reads until they run out; time-based sessions are left as they are.
    fun releaseAuthUsages(enclaveToken: String, count: Int) {
        EnclaveManager.sharedInstance.releaseSessionUsages(enclaveToken, count)
    }

    // The run saves a missing backend auth token, so a flow that needs one waits for it
    suspend fun awaitSecretMigrations() {
        secretMigrationRun?.join()
    }

    /**
     * Hands the token of the app unlock to a pending storage migration. The unlock reads no secret, and the SDK
     * reads every secret it needs for one use of the token, so the lock screen asks for no extra budget. The run
     * goes even with no account to upgrade: it is what finishes the migration and lets the SDK's held backend
     * requests go.
     */
    fun runSecretMigrationsIfPending(enclaveToken: String) {
        if (!isSecretMigrationPending() || secretMigrationRun?.isActive == true) {
            return
        }

        secretMigrationRun = WalletCore.scope.launch {
            try {
                WalletCore.call(ApiMethod.Auth.RunSecretMigrations(enclaveToken))
                Logger.i(Logger.LogTag.WALLET_CORE, "Ran the secret migrations")
            } catch (e: CancellationException) {
                throw e
            } catch (t: Throwable) {
                Logger.e(Logger.LogTag.WALLET_CORE, "Failed to run the secret migrations: $t")
            }
        }
    }

    // The caller has no lock screen to run the migration, so nothing else would release the SDK's
    // held backend requests. The migration stays pending for a later unlock.
    fun skipSecretMigrationsIfPending() {
        if (!isSecretMigrationPending()) return

        WalletCore.scope.launch {
            try {
                WalletCore.call(ApiMethod.Auth.SkipSecretMigrations())
            } catch (e: CancellationException) {
                throw e
            } catch (t: Throwable) {
                Logger.e(Logger.LogTag.WALLET_CORE, "Failed to skip the secret migrations: $t")
            }
        }
    }

    private fun cooldownForNumberOfFailedAttempts(attempts: Int): Long = when (attempts) {
        in 0..4 -> 0
        5 -> 60_000
        6 -> 300_000
        7 -> 900_000
        else -> 3600_000
    }

    private fun submitSuccessfulLogin() {
        failedLoginAttempts = 0
        lastFailedAttempt = 0L
    }

    private fun submitFailedLogin() {
        failedLoginAttempts += 1
        lastFailedAttempt = System.currentTimeMillis()
        val autoExitAttempts = WGlobalStorage.getAutoExit().failedAttempts ?: return
        if (failedLoginAttempts >= autoExitAttempts) autoExit()
    }

    private fun autoExit() {
        Logger.i(
            Logger.LogTag.WALLET_CORE,
            "Auto-exit: removing all wallets after $failedLoginAttempts failed attempts"
        )
        WalletCore.resetAccounts { _, _ ->
            WGlobalStorage.deleteAllWallets()
            WSecureStorage.deleteAllWalletValues()
            WalletContextManager.delegate?.get()?.restartApp()
        }
    }

    override fun wipeData() {
        clearLongSession()
    }

    override fun clearCache() = Unit
}
