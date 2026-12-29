package io.mywallet.app_air.uibrowser.viewControllers.explore

import android.content.Context
import android.content.ContextWrapper
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.widgets.stories.StoriesPresentationSource
import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.models.MExploreSite
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

class ExploreVMTest {
    private val contextField =
        ApplicationContextHolder::class.java.getDeclaredField("applicationContext")
            .apply { isAccessible = true }
    private val previousContext = contextField.get(null)

    private val recap = ExploreFeaturedCard("Your 2026 in Review", "Swaps and more.", picture = 1)
    private var card: ExploreFeaturedCard? = null
    private var sites = listOf<MExploreSite>()
    private var updateCount = 0

    private val provider = object : ExploreFeaturedCardProvider {
        override fun start() = Unit
        override fun getCard() = card
        override fun open(window: WWindow, source: StoriesPresentationSource) = Unit
    }
    private val delegate = object : ExploreVM.Delegate {
        override fun updateEmptyView() = Unit
        override fun sitesUpdated() {
            updateCount++
        }

        override fun accountChanged() = Unit
    }
    private lateinit var model: ExploreVM

    @Before
    fun setUp() {
        contextField.set(
            null,
            object : ContextWrapper(null) {
                override fun getPackageName() = "org.mytonwallet.app"
            }
        )
        model = ExploreVM(delegate, provider)
    }

    @After
    fun tearDown() = contextField.set(null, previousContext as Context?)

    @Test
    fun cardStandsBeforeTheFeaturedSites() {
        card = recap
        sites = listOf(site("Popular", isFeatured = false), site("First"), site("Second"))
        model.updateSites(null, sites)
        assertEquals(listOf("Your 2026 in Review", "First", "Second"), titles())
    }

    @Test
    fun cardStandsAloneWithoutFeaturedSites() {
        card = recap
        sites = listOf(site("Popular", isFeatured = false))
        model.updateSites(null, sites)
        assertEquals(listOf("Your 2026 in Review"), titles())
    }

    @Test
    fun cardComesAndLeavesWithTheRecapOfTheWallet() {
        sites = listOf(site("First"))
        model.updateSites(null, sites)
        assertEquals(listOf("First"), titles())

        card = recap
        model.onWalletEvent(WalletEvent.ByChainUpdated("0-mainnet"))
        assertEquals(listOf("Your 2026 in Review", "First"), titles())

        card = null
        model.onWalletEvent(WalletEvent.AccountChanged("1-mainnet"))
        assertEquals(listOf("First"), titles())
        assertEquals(3, updateCount)
    }

    private fun titles() = model.featuredItems.map {
        when (it) {
            is ExploreFeaturedItem.Card -> it.card.title
            is ExploreFeaturedItem.Site -> it.site.name
        }
    }

    private fun site(name: String, isFeatured: Boolean = true) =
        MExploreSite(JSONObject(mapOf("name" to name, "isFeatured" to isFeatured)))
}
