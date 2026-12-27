package io.mywallet.app_air.uifutures.viewControllers.operations

import android.annotation.SuppressLint
import android.widget.FrameLayout
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.stores.OperationsStore
import java.lang.ref.WeakReference

/**
 * The banners of the long operations that move a token, above the chart on its page, as the wallet's home shows them:
 * the newest in progress and the newest that stopped, with the room under them
 */
@SuppressLint("ViewConstructor")
class TokenOperationBannersView(
    screen: WViewController,
    private val accountId: String,
    private val tokenId: String
) : FrameLayout(screen.context),
    WalletCore.EventObserver,
    WThemedView {
    private val screenRef = WeakReference(screen)
    private val banners = OperationBannersView(context, { screenRef.get() }, BANNERS_BOTTOM_SPACING)

    init {
        id = generateViewId()
        addView(banners, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
        OperationsStore.load(accountId)
        update(animated = false)
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        WalletCore.registerObserver(this)
        update(animated = true)
    }

    override fun onDetachedFromWindow() {
        WalletCore.unregisterObserver(this)
        super.onDetachedFromWindow()
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        if (walletEvent == WalletEvent.OperationsUpdated) update(animated = true)
    }

    override fun updateTheme() {
        banners.updateTheme()
    }

    private fun update(animated: Boolean) {
        banners.configure(
            OperationsPresentation.makeBanners(accountId) {
                OperationDisplayAdapter.movesToken(it, tokenId)
            },
            animated
        )
    }

    private companion object {
        // Between the banners and the chart
        const val BANNERS_BOTTOM_SPACING = 16
    }
}
