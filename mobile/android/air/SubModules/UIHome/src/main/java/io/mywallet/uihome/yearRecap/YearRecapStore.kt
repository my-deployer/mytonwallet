package io.mywallet.uihome.yearRecap

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.SystemClock
import androidx.core.content.ContextCompat
import io.mywallet.app_air.walletbasecontext.models.MBaseCurrency
import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.moshi.ApiYearRecap
import io.mywallet.app_air.walletcore.moshi.ApiYearRecapAnswer
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.stores.AccountStore
import kotlin.math.max
import kotlin.math.min
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** In milliseconds. The app's launch and a swipe through the wallets go first. */
private const val FIRST_PAUSE = 5_000L

/** After a request that failed, and each failure makes the next pause longer. */
private const val FAILURE_PAUSE = 5_000L
private const val LONGEST_PAUSE = 10 * 60_000L

/** The shortest pause before a recap that is being counted is asked about again. */
private const val SHORTEST_PENDING_PAUSE = 10_000L

/**
 * The recaps the backend has counted for the wallets that were current since the launch. The backend counts a recap
 * ahead of the request, and all that the stories show comes in its one answer, so nothing here reads what a wallet did. A recap that is not counted yet is counted after the
 * request, and is asked about again while the wallet stays current, when the app comes back to the screen and on the
 * backend's push about it. Used on the main thread.
 */
internal object YearRecapStore : WalletCore.EventObserver {
    class Entry(
        val recap: ApiYearRecap,
        /** What the wallet showed amounts in when the recap came. */
        val baseCurrency: MBaseCurrency,
        /** The wallet's addresses by chain, as its account id can come back for another wallet. */
        val addresses: Map<String, String>
    )

    /** The year to look back on now, or `null` when there is none. */
    var year: Int? = getYearRecapYear()
        private set

    /** Whether the app is on the screen. */
    var isAppInForeground = true
        private set
    private val entries = mutableMapOf<String, Entry>()
    private val loadingAccountIds = mutableSetOf<String>()

    /** The wallets with no recap to show until the next launch: the backend gives them none, or theirs was shown. */
    private val closedAccountIds = mutableSetOf<String>()

    /** The wallets whose stories have opened by themselves since the launch. */
    private val selfOpenedAccountIds = mutableSetOf<String>()

    /** The wallets whose next request is not to wait out its pause. */
    private val hurriedAccountIds = mutableSetOf<String>()

    /** The wallet whose stories are on the screen. It is noted as shown by then, and its banner stays under them. */
    private var showingAccountId: String? = null
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    private val dateReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) = updateYear()
    }

    init {
        ContextCompat.registerReceiver(
            ApplicationContextHolder.applicationContext,
            dateReceiver,
            IntentFilter().apply {
                addAction(Intent.ACTION_DATE_CHANGED)
                addAction(Intent.ACTION_TIME_CHANGED)
                addAction(Intent.ACTION_TIMEZONE_CHANGED)
            },
            ContextCompat.RECEIVER_NOT_EXPORTED
        )
    }

    /** Follows the wallets from now on, registering anew since `WalletCore.destroyBridge` drops observers. */
    fun start() {
        WalletCore.unregisterObserver(this)
        WalletCore.registerObserver(this)
        settleCurrentAccount()
    }

    fun getEntry(account: MAccount): Entry? = entries[account.accountId]
        ?.takeIf { it.recap.year == year && it.addresses == account.addressByChain }

    fun isShowing(accountId: String): Boolean = showingAccountId == accountId

    /**
     * Asks about the wallet's recap now where it was to be asked about after a pause: the backend's push says it is
     * counted, or the app is back on the screen.
     */
    fun hurry(accountId: String) {
        if (accountId in loadingAccountIds) hurriedAccountIds.add(accountId)
        settleCurrentAccount()
    }

    /** Whether the stories of the wallet are to open by themselves now, which they do once since the launch. */
    fun takeSelfOpening(accountId: String): Boolean = selfOpenedAccountIds.add(accountId)

    fun hasSelfOpened(accountId: String): Boolean = accountId in selfOpenedAccountIds

    /** The stories of the wallet are on the screen, so its banner stays until they close. */
    fun show(accountId: String) {
        showingAccountId = accountId
    }

    /** The recap of the wallet has been shown, so it has none to show any more. */
    fun close(accountId: String) {
        if (showingAccountId == accountId) showingAccountId = null
        closedAccountIds.add(accountId)
        entries.remove(accountId)
        updateBanners(accountId)
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        when (walletEvent) {
            is WalletEvent.AccountChanged -> settleCurrentAccount()

            WalletEvent.AppBackground -> isAppInForeground = false

            // A recap that was being counted when the app left the screen may be counted by now
            WalletEvent.AppForeground -> {
                isAppInForeground = true
                AccountStore.activeAccountId?.let(::hurry)
            }

            is WalletEvent.AccountRemoved -> forget(walletEvent.accountId)

            WalletEvent.AccountsReset -> {
                entries.clear()
                closedAccountIds.clear()
                selfOpenedAccountIds.clear()
                hurriedAccountIds.clear()
                showingAccountId = null
            }

            else -> {}
        }
    }

    private fun forget(accountId: String) {
        entries.remove(accountId)
        closedAccountIds.remove(accountId)
        selfOpenedAccountIds.remove(accountId)
        hurriedAccountIds.remove(accountId)
        if (showingAccountId == accountId) showingAccountId = null
    }

    private fun updateYear() {
        val newYear = getYearRecapYear()
        if (newYear != year) {
            year = newYear
            AccountStore.activeAccountId?.let(::updateBanners)
        }
        settleCurrentAccount()
    }

    /** Asks for the recap ahead of the banner, so that the stories open at once. */
    private fun settleCurrentAccount() {
        val account = AccountStore.accountById(AccountStore.activeAccountId) ?: return
        if (account.yearRecapYear == null) return
        scope.launch { load(account.accountId) }
    }

    /**
     * Asks the backend for the recap of the wallet until it is counted. A failure is tried again while the wallet is
     * current.
     */
    private suspend fun load(accountId: String) {
        val hasEntry = AccountStore.accountById(accountId)?.let(::getEntry) != null
        if (hasEntry || accountId in closedAccountIds || !loadingAccountIds.add(accountId)) return
        try {
            var pause = FIRST_PAUSE
            var failurePause = FAILURE_PAUSE
            while (true) {
                wait(pause, accountId)
                if (accountId != AccountStore.activeAccountId) return
                val account = AccountStore.accountById(accountId) ?: return
                val year = account.yearRecapYear ?: return
                val addresses = account.addressByChain
                val answer = fetchAnswer(accountId, year)
                // The answer goes by the account id, which can hold another wallet by now. That wallet is asked about
                // anew, and no answer about the one before it is taken for its own.
                if (AccountStore.accountById(accountId)?.addressByChain != addresses) {
                    pause = FIRST_PAUSE
                    failurePause = FAILURE_PAUSE
                    continue
                }
                when (answer?.status) {
                    ApiYearRecapAnswer.READY -> {
                        val recap = answer.recap ?: return
                        entries[accountId] = Entry(recap, WalletCore.baseCurrency, addresses)
                        updateBanners(accountId)
                        return
                    }

                    ApiYearRecapAnswer.PENDING -> {
                        pause = max(answer.retryAfterMs ?: 0, SHORTEST_PENDING_PAUSE)
                        failurePause = FAILURE_PAUSE
                    }

                    ApiYearRecapAnswer.DISABLED -> {
                        closedAccountIds.add(accountId)
                        return
                    }

                    else -> {
                        pause = failurePause
                        failurePause = min(failurePause * 4, LONGEST_PAUSE)
                    }
                }
            }
        } finally {
            loadingAccountIds.remove(accountId)
        }
    }

    /** Waits out the pause, or less of it when the wallet is hurried. */
    private suspend fun wait(pause: Long, accountId: String) {
        val end = SystemClock.elapsedRealtime() + pause
        while (accountId !in hurriedAccountIds) {
            val left = end - SystemClock.elapsedRealtime()
            if (left <= 0) break
            delay(min(left, 1_000L))
        }
        hurriedAccountIds.remove(accountId)
    }

    private suspend fun fetchAnswer(accountId: String, year: Int): ApiYearRecapAnswer? = try {
        WalletCore.call(ApiMethod.WalletData.FetchYearRecap(accountId, year))
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    /** Home and the floating banners reload on this event. */
    private fun updateBanners(accountId: String) {
        WalletCore.notifyEvent(WalletEvent.ByChainUpdated(accountId))
    }
}

private val MAccount.addressByChain: Map<String, String>
    get() = byChain.mapValues { it.value.address }
