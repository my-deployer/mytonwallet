package io.mywallet.app_air.uifutures.viewControllers.demo

import android.content.Context
import android.view.View
import io.mywallet.app_air.uicomponents.base.ITabsVC
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.FuturesOnboarding
import io.mywallet.app_air.uifutures.viewControllers.futures.onboarding.FuturesStoryPage
import io.mywallet.app_air.uifutures.viewControllers.futures.onboarding.STORY_DURATION
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.FuturesActivityHeaderView
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FuturesPositionChange
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.futuresConfirmationHeader
import io.mywallet.app_air.uifutures.viewControllers.futuresPosition.FuturesPositionVC
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationKindAddon
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationSamples
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationsRouter
import io.mywallet.app_air.uisettings.viewControllers.debugMenu.DemoBubble
import io.mywallet.app_air.uisettings.viewControllers.debugMenu.DemoListVC
import io.mywallet.app_air.uisettings.viewControllers.debugMenu.DemoListVC.Row
import io.mywallet.app_air.uisettings.viewControllers.debugMenu.DemoListVC.Section
import io.mywallet.app_air.uisettings.viewControllers.debugMenu.SuccessToastSamples
import io.mywallet.app_air.walletbasecontext.DEBUG_MODE
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcore.models.PerpsRegionAccess
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_CLOSE
import io.mywallet.app_air.walletcore.stores.ConfigStore
import io.mywallet.app_air.walletcore.stores.PerpsDemo
import io.mywallet.app_air.walletcore.stores.PerpsStore

/**
 * The demo menu of debug builds, which the demo bubble opens: the states of Futures, the samples of Home, and the end of
 * an action or of a long operation on sample data, over the current screen. Nothing it plays is sent.
 */
object DemoMenu {
    private const val SAMPLE_COIN = "BTC"
    private const val SAMPLE_LEVERAGE = 10
    private const val SAMPLE_MARGIN = 100.0
    private const val SAMPLE_PROFIT = 12.34

    // Seconds before a page's end at which the stories open, to watch it hand off to the next one
    private const val STORY_LEAD = 1.0

    /** The samples of what Home shows, which Home provides */
    var makeHomeSections: () -> List<Section> = { emptyList() }

    /** Puts the demo bubble over [window], in debug builds */
    fun start(window: WWindow) {
        if (!DEBUG_MODE) return
        DemoBubble.makeMenu = ::makeScreen
        SuccessToastSamples.makeFuturesHeader = ::makeFuturesSampleHeader
        DemoBubble.start(window)
    }

    // A sample order's header as a real one shows it: $100 at 10x on BTC, or a close's profit
    private fun makeFuturesSampleHeader(context: Context, isLong: Boolean, kind: String): View {
        val asset = PerpsStore.assetsById.values.firstOrNull { it.name == SAMPLE_COIN }
            ?: PerpsStore.assetsById.values.firstOrNull()
        val side = if (isLong) MApiPerpsSide.LONG else MApiPerpsSide.SHORT
        val badge = "${SAMPLE_LEVERAGE}x ${side.title}"
        val isClose = kind == PERPS_QUOTE_CLOSE
        val summary = FuturesActivityHeaderView(
            context,
            asset,
            side,
            badge,
            if (isClose) SAMPLE_PROFIT else SAMPLE_MARGIN,
            showsSign = isClose
        )
        val change = if (isClose) FuturesPositionChange.CLOSE else FuturesPositionChange.OPEN
        return futuresConfirmationHeader(
            context,
            summary,
            LocaleController.getString(change.titleKey)
        )
    }

    private fun makeScreen(context: Context): WViewController = DemoListVC(context, "Demo") {
        listOf(makeFuturesSection()) + makeHomeSections() + Section(
            "After the passcode",
            listOf(
                Row.Link("End of an action", ::makeEndOfActionScreen),
                Row.Link("Long operations", ::makeLongOperationsScreen)
            ),
            "Sample data over the current screen; nothing is sent."
        )
    }

    // The states last until turned off or the app restarts
    private fun makeFuturesSection(): Section {
        val regions = listOf<PerpsRegionAccess?>(null) + PerpsRegionAccess.entries
        return Section(
            "Futures",
            listOf(
                // Futures itself shows them
                Row.Toggle(
                    "Sample positions",
                    { PerpsSampleAccount.isShown },
                    { PerpsSampleAccount.setShown(it) },
                    onTurnedOn = ::showFutures
                ),
                Row.Toggle(
                    "Sample positions paid with USDT through a route",
                    { PerpsDemo.isDepositRouted },
                    { PerpsDemo.isDepositRouted = it }
                ),
                Row.Toggle(
                    "Positions near liquidation",
                    { PerpsDemo.isLiquidationRiskForced },
                    { PerpsDemo.isLiquidationRiskForced = it }
                ),
                Row.Toggle(
                    "Data didn't update",
                    { PerpsDemo.isDataOutdatedForced },
                    { PerpsDemo.isDataOutdatedForced = it }
                ),
                Row.Toggle(
                    "Prices in review expire in 5 s",
                    { PerpsDemo.shouldExpireQuotesSoon },
                    { PerpsDemo.shouldExpireQuotesSoon = it }
                ),
                Row.Choice(
                    "Region",
                    regions.map { it?.value ?: "As the backend says" },
                    { regions.indexOf(ConfigStore.perpsRegionAccessOverride) },
                    { ConfigStore.perpsRegionAccessOverride = regions[it] }
                ),
                Row.Link("Onboarding stories", ::makeOnboardingScreen)
            ),
            "Sample positions stand in for your Futures account, and nothing they do is sent."
        )
    }

    private fun makeOnboardingScreen(context: Context): WViewController =
        DemoListVC(context, "Onboarding stories") {
            listOf(
                makeStoriesSection(
                    "From the start",
                    0.0,
                    "For the leverage slider and the market tiles of the last page."
                ),
                makeStoriesSection(
                    "Before the end",
                    STORY_DURATION - STORY_LEAD,
                    "Each opens a second before the page's end, " +
                        "so it plays on into the next page by itself."
                )
            )
        }

    private fun makeStoriesSection(title: String, elapsed: Double, footer: String) = Section(
        title,
        FuturesStoryPage.entries.mapIndexed { index, page ->
            Row.Play("${index + 1}. ${page.id.replaceFirstChar(Char::uppercase)}") { window ->
                FuturesOnboarding.makeStoriesView(window) { coin -> openMarket(window, coin) }
                    .present(index, elapsed)
            }
        },
        footer
    )

    // A market tile of the stories opens its market over the current screen
    private fun openMarket(window: WWindow, coin: String) {
        window.topViewController?.navigationController?.push(FuturesPositionVC(window, coin))
    }

    private fun makeEndOfActionScreen(context: Context): WViewController =
        DemoListVC(context, "End of an action") {
            listOf(
                Section(
                    null,
                    SuccessToastSamples.titles.map { title ->
                        Row.Play(title) { window ->
                            SuccessToastSamples.play(window, title, ::openPerpsOrder)
                        }
                    }
                )
            )
        }

    // A long operation from start to end on sample data: its banners, its marks in Activity and its toast at the end
    private fun makeLongOperationsScreen(context: Context): WViewController =
        DemoListVC(context, "Long operations") {
            listOf(
                Section(
                    "Futures",
                    listOf(
                        Row.Play("Open that completes") {
                            OperationSamples.startPerpsOrder(isClose = false, isFailing = false)
                        },
                        Row.Play("Open that fails") {
                            OperationSamples.startPerpsOrder(isClose = false, isFailing = true)
                        },
                        Row.Play("Close and withdrawal") {
                            OperationSamples.startPerpsOrder(isClose = true, isFailing = false)
                        },
                        Row.Play("Close that waits for confirmation") {
                            OperationSamples.startPerpsOrder(isClose = true, isFailing = true)
                        },
                        Row.Play("Open paid by your latest transfer") {
                            OperationSamples.runPerpsOrderOnLatestTransfer(isFailing = false)
                        }
                    ),
                    "Each plays its steps from the passcode on, followed by the toast. " +
                        "The last one, without the toast, " +
                        "shows a clock on your latest transfer in Activity while it runs."
                ),
                Section(
                    "Futures close of a 2x Long",
                    listOf(
                        Row.Play("Order not confirmed") {
                            OperationSamples.runPerpsClose(
                                OperationSamples.PerpsCloseEnd.ORDER_NOT_CONFIRMED
                            )
                        },
                        Row.Play("Withdrawal not confirmed") {
                            OperationSamples.runPerpsClose(
                                OperationSamples.PerpsCloseEnd.WITHDRAWAL_NOT_CONFIRMED
                            )
                        },
                        Row.Play("Withdrawal failed") {
                            OperationSamples.runPerpsClose(
                                OperationSamples.PerpsCloseEnd.WITHDRAWAL_FAILED
                            )
                        },
                        Row.Play("Needs confirmation") {
                            OperationSamples.runPerpsClose(
                                OperationSamples.PerpsCloseEnd.NEEDS_CONFIRMATION
                            )
                        }
                    ),
                    "Each stops with its toast and banner: where it isn't known whether " +
                        "the order or the withdrawal went through, where the withdrawal failed " +
                        "after the trade, or where the withdrawal asks for confirmation, " +
                        "which completes it."
                ),
                Section(
                    "Futures order left in one state",
                    listOf(
                        Row.Play("Waiting for its deposit") {
                            OperationSamples.leavePerpsOrder(
                                OperationSamples.PerpsLeftOrder.WAITING
                            )
                        },
                        Row.Play("Waiting for confirmation") {
                            OperationSamples.leavePerpsOrder(
                                OperationSamples.PerpsLeftOrder.NEEDS_CONFIRMATION
                            )
                        },
                        Row.Play("Stopped") {
                            OperationSamples.leavePerpsOrder(
                                OperationSamples.PerpsLeftOrder.STOPPED
                            )
                        }
                    ),
                    "For its banner and its status; it stays until removed."
                )
            ) + OperationKindAddon.all.mapNotNull { addon ->
                addon.samples?.let { samples ->
                    Section(
                        samples.title,
                        samples.entries.map { (title, play) -> Row.Play(title) { play() } }
                    )
                }
            } + listOf(
                Section(
                    null,
                    listOf(
                        Row.Run("Remove the samples", isDestructive = true) {
                            OperationSamples.clear()
                        }
                    ),
                    "Removes every sample here and the orders of the sample positions " +
                        "from the banners and Activity."
                )
            )
        }

    private fun showFutures(window: WWindow) {
        val root = window.navigationControllers.firstOrNull()?.viewControllers?.firstOrNull()
        (root as? ITabsVC)?.switchToFutures()
    }

    // A completed sample order, opened as a tap on its row in Activity opens it
    private fun openPerpsOrder(window: WWindow, kind: String) {
        val id = OperationSamples.publishCompletedPerpsOrder(kind) ?: return
        val screen = window.topViewController ?: return
        OperationsRouter.open(screen, id)
    }
}
