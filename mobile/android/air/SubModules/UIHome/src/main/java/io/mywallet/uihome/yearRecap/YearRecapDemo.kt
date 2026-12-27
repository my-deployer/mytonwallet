package io.mywallet.uihome.yearRecap

import android.annotation.SuppressLint
import android.content.Context
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import androidx.constraintlayout.widget.ConstraintLayout
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.commonViews.InfoBannerStackView
import io.mywallet.app_air.uisettings.viewControllers.debugMenu.DemoListVC
import io.mywallet.app_air.uisettings.viewControllers.debugMenu.DemoListVC.Row
import io.mywallet.app_air.uisettings.viewControllers.debugMenu.DemoListVC.Section
import io.mywallet.app_air.walletbasecontext.models.MBaseCurrency
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcore.BITCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.ETH_TOKEN_ID
import io.mywallet.app_air.walletcore.SOLANA_TOKEN_ID
import io.mywallet.app_air.walletcore.TONCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.TON_USDT_TOKEN_ID
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.ApiYearRecap
import kotlin.math.exp
import kotlin.math.pow
import kotlin.math.sin

/**
 * The New Year recap of made-up wallets in the demo menu of debug builds: an active one, one that only received a few
 * transfers, and two whose numbers bring other titles.
 */
internal object YearRecapDemo {
    private const val YEAR = 2026

    /** The start of the year in UTC, in seconds. */
    private const val YEAR_START = 1_767_225_600.0
    private const val DAY = 86_400.0
    private const val DAY_COUNT = 355

    /** The pages of the active wallet, which has all of them, in their order. */
    private val PAGES = listOf(
        "Cover",
        "Swaps",
        "Transfers",
        "Favorite network",
        "Staking",
        "Stars",
        "Gifts",
        "Portfolio peak",
        "Finale and Share"
    )

    private val active = makeActiveRecap()

    private val quiet = ApiYearRecap(
        year = YEAR,
        swapCount = 0,
        topSwapTokenIds = emptyList(),
        sentCount = 0,
        receivedCount = 3,
        favoriteChain = MBlockchain.tron,
        boughtStarCount = 0,
        giftCount = 0,
        balanceHistory = emptyList()
    )

    private val smallNumbers = ApiYearRecap(
        year = YEAR,
        swapCount = 1,
        topSwapTokenIds = listOf(TONCOIN_TOKEN_ID, TON_USDT_TOKEN_ID),
        sentCount = 4,
        receivedCount = 4,
        favoriteChain = MBlockchain.ton,
        boughtStarCount = 50,
        giftCount = 1,
        stakingProfit = "120",
        balanceHistory = emptyList()
    )

    private val largeNumbers = ApiYearRecap(
        year = YEAR,
        swapCount = 1284,
        topSwapTokenIds = listOf(TONCOIN_TOKEN_ID, TON_USDT_TOKEN_ID),
        sentCount = 460,
        receivedCount = 0,
        favoriteChain = MBlockchain.solana,
        boughtStarCount = 12_000,
        giftCount = 3,
        stakingProfit = "640.5",
        balanceHistory = emptyList()
    )

    fun makeSections(): List<Section> = listOf(
        Section(
            "Home",
            listOf(Row.Link("Year recap", ::makeScreen)),
            "The stories of made-up wallets, on any day of the year."
        )
    )

    private fun makeScreen(context: Context): WViewController = DemoListVC(context, "Year recap") {
        listOf(
            Section(
                "Wallets",
                listOf(
                    makeRow("Active wallet", active),
                    makeRow("Quiet wallet", quiet),
                    makeRow("Small numbers", smallNumbers),
                    makeRow("Large numbers", largeNumbers),
                    Row.Link("Banner", ::BannerVC)
                )
            ),
            Section(
                "Active wallet from a page",
                PAGES.mapIndexed { index, title -> makeRow(title, active, firstPage = index) }
            )
        )
    }

    private fun makeRow(title: String, recap: ApiYearRecap, firstPage: Int = 0) =
        Row.Play(title) { window ->
            YearRecapStories.present(
                window,
                recap,
                MBaseCurrency.USD,
                source = null,
                firstPage = firstPage
            )
        }

    private fun makeActiveRecap(): ApiYearRecap {
        val history = List(DAY_COUNT) { index ->
            val day = index.toDouble()
            val hills = 5200 * exp(-((day - 226) / 34).pow(2)) +
                2600 * exp(-((day - 96) / 26).pow(2)) +
                3100 * exp(-((day - 318) / 24).pow(2))
            val waves = 420 * sin(day / 5.3) + 260 * sin(day / 2.1)
            listOf(YEAR_START + day * DAY, 2900 + hills + waves)
        }
        val (peakTime, peakValue) = history.maxBy { (_, value) -> value }
        return ApiYearRecap(
            year = YEAR,
            swapCount = 142,
            topSwapTokenIds = listOf(
                TONCOIN_TOKEN_ID,
                TON_USDT_TOKEN_ID,
                BITCOIN_TOKEN_ID,
                SOLANA_TOKEN_ID,
                ETH_TOKEN_ID
            ),
            sentCount = 35,
            receivedCount = 52,
            favoriteChain = MBlockchain.ton,
            boughtStarCount = 2500,
            giftCount = 24,
            stakingProfit = "12.43",
            peakBalance = ApiYearRecap.PeakBalance((peakTime * 1000).toLong(), peakValue),
            balanceHistory = history,
            topShares = ApiYearRecap.TopShares(swapVolume = 0.01)
        )
    }

    /** The banner of the active wallet, which its stories grow out of. */
    @SuppressLint("ViewConstructor")
    private class BannerVC(context: Context) : WViewController(context) {
        @Suppress("PropertyName")
        override val TAG = "YearRecapBannerDemo"

        private val bannerView = InfoBannerStackView(context).apply {
            configure(listOf(buildYearRecapBanner(active)), animated = false)
            onAction = {
                window?.let {
                    YearRecapStories.present(it, active, MBaseCurrency.USD, makeStoriesSource())
                }
            }
        }

        override fun setupViews() {
            super.setupViews()
            setNavTitle("Banner")
            setupNavBar(true)
            view.addView(bannerView, ConstraintLayout.LayoutParams(0, WRAP_CONTENT))
            view.setConstraints {
                navigationBar?.let { topToBottom(bannerView, it, MARGIN) }
                toCenterX(bannerView, MARGIN)
            }
            updateTheme()
        }

        override fun updateTheme() {
            super.updateTheme()
            view.setBackgroundColor(WColor.SecondaryBackground.color)
        }

        private companion object {
            const val MARGIN = 16f
        }
    }
}
