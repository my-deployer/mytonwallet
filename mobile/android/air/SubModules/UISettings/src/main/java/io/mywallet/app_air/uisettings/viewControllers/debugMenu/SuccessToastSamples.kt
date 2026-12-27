package io.mywallet.app_air.uisettings.viewControllers.debugMenu

import android.animation.ValueAnimator
import android.content.Context
import android.os.Build
import android.view.View
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.commonViews.confirmation.ConfirmationAsset
import io.mywallet.app_air.uicomponents.commonViews.successToast.SuccessToast
import io.mywallet.app_air.uicomponents.commonViews.successToast.SuccessToastOverlay
import io.mywallet.app_air.uicomponents.widgets.passcode.headers.PasscodeHeaderSendView
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.PasscodeConfirmVC
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.PasscodeViewState
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.views.PasscodeScreenView
import io.mywallet.app_air.uiswap.views.SwapConfirmView
import io.mywallet.app_air.walletbasecontext.DEBUG_MODE
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcore.TONCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.TON_USDT_TOKEN_ID
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.moshi.ApiNft
import io.mywallet.app_air.walletcore.moshi.ApiTransactionType
import io.mywallet.app_air.walletcore.moshi.IApiToken
import io.mywallet.app_air.walletcore.moshi.MApiTransaction
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_CLOSE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_OPEN
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.NftStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.lang.ref.WeakReference
import java.math.BigInteger
import java.util.UUID
import kotlin.math.roundToInt

/**
 * The end of each action that closes with the success toast, for debug builds, played with sample data over a sample of
 * the action's passcode screen, as the action plays it once committed. No action runs: entering the passcode authorizes
 * nothing.
 */
object SuccessToastSamples {
    private const val PASSCODE_DURATION_MS = 2_000L
    private const val SAMPLE_ID_PREFIX = "sample-toast-"

    /** What a sample's toast opens: its action as Activity shows it, or a Futures order of this kind */
    private sealed class Opening {
        class Activity(val make: () -> MApiTransaction?) : Opening()
        class PerpsOrder(val kind: String) : Opening()
    }

    private class Sample(
        val title: String,
        val header: (WViewController) -> View,
        val toast: SuccessToast,
        val opening: Opening
    )

    /**
     * Makes the header of a Futures order above its passcode, as Futures shows it: the coin with the direction and
     * leverage on it, the amount and what the order does. Futures, which owns it, sets it.
     */
    var makeFuturesHeader: ((context: Context, isLong: Boolean, kind: String) -> View)? = null

    /** The samples by their titles, in the demo menu's order */
    val titles: List<String>
        get() = makers.map { it.first }

    /**
     * Plays the sample titled [title] over the screen on top of [window]. [openPerpsOrder] opens a completed Futures
     * order of a kind, `open` or `close`, as a tap on its row in Activity opens it.
     */
    fun play(window: WWindow, title: String, openPerpsOrder: (WWindow, String) -> Unit) {
        if (!DEBUG_MODE) return
        val sample = makers.firstOrNull { it.first == title }?.second?.invoke() ?: return
        val screen = window.topViewController ?: return
        val navigation = WNavigationController(
            window,
            WNavigationController.PresentationConfig.PreferredFullScreen
        )
        val passcode = PasscodeConfirmVC(
            window,
            PasscodeViewState.CustomHeader(
                sample.header(screen),
                navbarTitle = sample.title,
                startWithBiometrics = false
            ),
            task = {}
        )
        navigation.setRoot(passcode)
        window.present(navigation)
        passcode.view.postDelayed({
            if (!passcode.view.isAttachedToWindow) return@postDelayed
            SuccessToastOverlay.play(
                navigation,
                sample.toast,
                onCovered = { window.dismissNav(navigation) },
                onTap = { open(window, sample.opening, openPerpsOrder) }
            )
        }, if (isMotionAllowed) PASSCODE_DURATION_MS else 0L)
    }

    private val isMotionAllowed: Boolean
        get() = WGlobalStorage.getAreAnimationsActive() &&
            (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || ValueAnimator.areAnimatorsEnabled())

    // The card of the action, as a tap on its row in Activity opens it, made of the sample's own figures
    private fun open(window: WWindow, opening: Opening, openPerpsOrder: (WWindow, String) -> Unit) {
        when (opening) {
            is Opening.PerpsOrder -> openPerpsOrder(window, opening.kind)

            is Opening.Activity -> {
                val accountId = AccountStore.activeAccountId ?: return
                val activity = opening.make() ?: return
                WalletCore.notifyEvent(WalletEvent.OpenActivity(accountId, activity))
            }
        }
    }

    private val makers: List<Pair<String, () -> Sample>> = listOf(
        "Send a token" to { tokenSend(gram, "10.5") },
        "Send a stock" to { tokenSend(stock, "2.5") },
        "Send an NFT" to { nftSend(count = 1, isBurn = false) },
        "Send several NFTs" to { nftSend(count = 3, isBurn = false) },
        "Burn an NFT" to { nftSend(count = 1, isBurn = true) },
        "Swap" to { swap() },
        "Stake" to {
            staking(
                "Confirm Staking",
                SuccessToast.Tint.INDIGO,
                "Staked",
                "Moving to staking balance",
                gram,
                "25",
                ApiTransactionType.STAKE,
                isIncoming = false
            )
        },
        "Unstake" to {
            staking(
                "Confirm Unstaking",
                SuccessToast.Tint.BLUE,
                "Unstake Requested",
                "Request for unstaking",
                gram,
                "15",
                ApiTransactionType.UNSTAKE_REQUEST,
                isIncoming = false
            )
        },
        "Claim rewards" to {
            staking(
                "Confirm Rewards Claim",
                SuccessToast.Tint.GREEN,
                "Received",
                "Accumulated Rewards",
                usdt,
                "3.25",
                null,
                isIncoming = true
            )
        },
        "Dapp transfer of several tokens" to { dappTransfer(count = 2) },
        "Futures: open a long" to {
            futuresOrder(isLong = true, titleKey = "\$perps_toast_opening", kind = PERPS_QUOTE_OPEN)
        },
        "Futures: open a short" to {
            futuresOrder(
                isLong = false,
                titleKey = "\$perps_toast_opening",
                kind = PERPS_QUOTE_OPEN
            )
        },
        "Futures: close a position" to {
            futuresOrder(
                isLong = true,
                titleKey = "\$perps_toast_closing",
                kind = PERPS_QUOTE_CLOSE
            )
        },
        "Futures: withdraw" to { futuresWithdrawal() }
    )

    private val gram: IApiToken?
        get() = TokenStore.getToken(TONCOIN_TOKEN_ID)

    private val usdt: IApiToken?
        get() = TokenStore.getToken(TON_USDT_TOKEN_ID) ?: gram

    // A stock of the token list with its own picture, which shows as a rounded tile, the first by symbol so the sample
    // stays the same
    private val stock: IApiToken?
        get() = TokenStore.tokens.values
            .filter { it.isRwaStock && !it.image.isNullOrEmpty() }
            .minByOrNull { it.symbol.orEmpty() }

    private fun amount(value: String, token: IApiToken?) =
        "$value ${token?.symbol.orEmpty()}".trim()

    // The sample's action as Activity lists it
    private fun transfer(
        value: String,
        token: IApiToken?,
        isIncoming: Boolean = false,
        type: ApiTransactionType? = null,
        nft: ApiNft? = null
    ): MApiTransaction? {
        token ?: return null
        val wallet = AccountStore.activeAccount?.tonAddress
        val units = value.toBigDecimal().movePointRight(token.decimals).toBigInteger()
        return MApiTransaction.Transaction(
            id = SAMPLE_ID_PREFIX + UUID.randomUUID(),
            externalMsgHashNorm = null,
            timestamp = System.currentTimeMillis(),
            amount = if (isIncoming) units else units.negate(),
            fromAddress = if (isIncoming) SAMPLE_ADDRESS else wallet,
            toAddress = if (isIncoming) wallet else SAMPLE_ADDRESS,
            fee = BigInteger.ZERO,
            tokenId = token.tokenId,
            isIncoming = isIncoming,
            normalizedAddress = SAMPLE_ADDRESS,
            type = type,
            nft = nft
        )
    }

    private fun tokenSend(token: IApiToken?, value: String): Sample {
        val assets = listOfNotNull(token?.let(ConfirmationAsset::Token))
        return Sample(
            title = LocaleController.getString("Confirm Sending"),
            header = { screen ->
                header(screen).apply {
                    config(
                        assets,
                        PasscodeHeaderSendView.amountTitle(amount(value, token)),
                        buildSendToSubtitle(
                            LocaleController.getString("Send to"),
                            SAMPLE_ADDRESS,
                            null,
                            MBlockchainNetwork.MAINNET
                        )
                    )
                }
            },
            toast = SuccessToast(
                SuccessToast.Tint.BLUE,
                LocaleController.getString("Sent"),
                "${amount(value, token)} ${LocaleController.getString("to")} recipient.ton",
                assets
            ),
            opening = Opening.Activity { transfer(value, token) }
        )
    }

    private fun nftSend(count: Int, isBurn: Boolean): Sample {
        val nfts = sampleNfts(count)
        val assets = nfts.map(ConfirmationAsset::Nft)
        val subject = nfts.singleOrNull()?.name
            ?: LocaleController.getPlural(count, "%amount% NFTs", placeholder = "%amount%")
        return Sample(
            title = LocaleController.getString(
                if (isBurn) "Confirm Burning" else "Confirm Sending"
            ),
            header = { screen ->
                header(screen, PasscodeHeaderSendView.TEXT_TITLE_SIZE_SP).apply {
                    config(
                        assets,
                        if (count > 1) {
                            PasscodeHeaderSendView.nftCountTitle(count)
                        } else {
                            PasscodeHeaderSendView.nftNameTitle(subject)
                        },
                        if (isBurn) {
                            ""
                        } else {
                            buildSendToSubtitle(
                                LocaleController.getString("Send to"),
                                SAMPLE_ADDRESS,
                                null,
                                MBlockchainNetwork.MAINNET
                            )
                        }
                    )
                }
            },
            toast = SuccessToast(
                if (isBurn) SuccessToast.Tint.RED else SuccessToast.Tint.BLUE,
                LocaleController.getString(if (isBurn) "Burned" else "Sent"),
                if (isBurn) {
                    subject
                } else {
                    "$subject ${LocaleController.getString("to")} recipient.ton"
                },
                assets
            ),
            opening = Opening.Activity {
                transfer(
                    "0",
                    gram,
                    type = if (isBurn) ApiTransactionType.BURN else null,
                    nft = nfts.first()
                )
            }
        )
    }

    private fun swap(): Sample {
        val from = gram ?: return tokenSend(gram, "10.5")
        val to = usdt ?: from
        val fromAmount =
            BigInteger.TEN.pow(from.decimals).multiply(BigInteger.valueOf(125)) / BigInteger.TEN
        val toAmount =
            BigInteger.TEN.pow(to.decimals).multiply(BigInteger.valueOf(3742)) /
                BigInteger.valueOf(100)
        val toast = SwapConfirmView.successToast(from, to, fromAmount, toAmount, true)
        return Sample(
            title = LocaleController.getString("Confirm Swap"),
            header = { screen ->
                SwapConfirmView(screen.context).apply { config(from, to, fromAmount, toAmount) }
            },
            toast = toast,
            opening = Opening.Activity { null }
        )
    }

    private fun staking(
        titleKey: String,
        tint: SuccessToast.Tint,
        toastTitleKey: String,
        captionKey: String,
        token: IApiToken?,
        value: String,
        type: ApiTransactionType?,
        isIncoming: Boolean
    ): Sample {
        val assets = listOfNotNull(token?.let(ConfirmationAsset::Token))
        return Sample(
            title = LocaleController.getString(titleKey),
            header = { screen ->
                header(screen).apply {
                    config(
                        assets,
                        PasscodeHeaderSendView.amountTitle(amount(value, token)),
                        LocaleController.getString(captionKey)
                    )
                }
            },
            toast = SuccessToast(
                tint,
                LocaleController.getString(toastTitleKey),
                amount(value, token),
                assets
            ),
            opening = Opening.Activity { transfer(value, token, isIncoming, type) }
        )
    }

    private fun dappTransfer(count: Int): Sample {
        val tokens = listOfNotNull(gram, usdt, gram).take(count)
        val assets = tokens.map(ConfirmationAsset::Token)
        val summary = if (count == 1) {
            amount("10.5", tokens.firstOrNull())
        } else {
            LocaleController.getPlural(count, "\$many_transactions")
        }
        return Sample(
            title = LocaleController.getString("Confirm"),
            header = { screen ->
                header(screen).apply {
                    config(
                        assets,
                        if (count == 1) {
                            PasscodeHeaderSendView.amountTitle(summary)
                        } else {
                            PasscodeHeaderSendView.emphasizedTitle(summary, count.toString())
                        },
                        "${LocaleController.getString("to")} $SAMPLE_DAPP"
                    )
                }
            },
            toast = SuccessToast(
                SuccessToast.Tint.BLUE,
                LocaleController.getString("Sent"),
                "$summary · $SAMPLE_DAPP",
                assets
            ),
            opening = Opening.Activity { transfer("10.5", gram) }
        )
    }

    // The order goes on after the passcode, so its toast says what it has set out to do with the position, such as
    // "Closing 10x Long BTC", and only the amount under it
    private fun futuresOrder(isLong: Boolean, titleKey: String, kind: String): Sample {
        val asset = PerpsStore.assetsById.values.firstOrNull { it.name == "BTC" }
            ?: PerpsStore.assetsById.values.firstOrNull()
        val assets = listOfNotNull(asset?.let { ConfirmationAsset.Market(it.image, it.isRwaStock) })
        val side = LocaleController.getString(if (isLong) "Long" else "Short")
        val name = asset?.name ?: "BTC"
        val position = LocaleController.getStringWithKeyValues(
            "\$perps_feedback_position",
            listOf("%leverage%" to "10x", "%direction%" to side, "%asset%" to name)
        )
        return Sample(
            title = LocaleController.getString("Confirm"),
            header = { screen ->
                makeFuturesHeader?.invoke(screen.context, isLong, kind) ?: header(screen).apply {
                    config(assets, PasscodeHeaderSendView.amountTitle("$100"), "$name 10x $side")
                }
            },
            toast = SuccessToast(
                if (isLong) SuccessToast.Tint.GREEN else SuccessToast.Tint.RED,
                LocaleController.getStringWithKeyValues(titleKey, listOf("%position%" to position)),
                "$100",
                assets
            ),
            opening = Opening.PerpsOrder(kind)
        )
    }

    private fun futuresWithdrawal(): Sample {
        val token = usdt
        val assets = listOfNotNull(token?.let(ConfirmationAsset::Token))
        val received = amount("494.77", token)
        return Sample(
            title = LocaleController.getString("Confirm"),
            header = { screen ->
                header(screen).apply {
                    config(assets, PasscodeHeaderSendView.amountTitle(received), "")
                }
            },
            // The withdrawal goes on after the passcode, as its banner then shows
            toast = SuccessToast(
                SuccessToast.Tint.GREEN,
                LocaleController.getStringWithKeyValues(
                    "\$perps_withdrawing",
                    listOf("%amount%" to received)
                ),
                received,
                assets
            ),
            opening = Opening.Activity {
                transfer(
                    "494.77",
                    token,
                    isIncoming = true,
                    type = ApiTransactionType.PERPS_WITHDRAW
                )
            }
        )
    }

    private fun header(
        screen: WViewController,
        titleSize: Float = PasscodeHeaderSendView.TITLE_SIZE_SP
    ) = PasscodeHeaderSendView(
        WeakReference(screen),
        (
            (screen.window?.windowView?.height ?: 0) *
                PasscodeScreenView.TOP_HEADER_MAX_HEIGHT_RATIO
            )
            .roundToInt(),
        titleSize
    )

    // My Wallet Cards, with their pictures, as on iOS: card #1806 alone, or three cards whose pictures the cards' CDN
    // serves
    private fun sampleNfts(count: Int): List<ApiNft> = if (count == 1) {
        listOf(
            ApiNft(
                name = "My Wallet Card #$SAMPLE_CARD_ID",
                address = SAMPLE_CARD_ADDRESS,
                thumbnail = SAMPLE_CARD_THUMBNAIL,
                image = SAMPLE_CARD_IMAGE,
                collectionName = SAMPLE_CARDS_COLLECTION,
                isOnSale = false
            )
        )
    } else {
        SAMPLE_CARD_IDS.take(count).map { id ->
            ApiNft(
                name = "My Wallet Card #$id",
                address = "EQSampleCard$id",
                thumbnail = null,
                image = "https://static.mytonwallet.org/cards/v2/cards/$id.webp",
                collectionName = SAMPLE_CARDS_COLLECTION,
                isOnSale = false
            )
        }
    }

    private const val SAMPLE_CARD_ID = 1806
    private const val SAMPLE_CARD_ADDRESS = "EQC4sLqKTwQOHYckdbkdTNYT17yTtEJqVye1yR7wWkYUIL3u"
    private const val SAMPLE_CARD_THUMBNAIL =
        "https://imgproxy.mytonwallet.org/imgproxy/8bKZwRge6Phr-mo_6aMwIToSIG5jh9V6_TT9rsQSLoM/" +
            "rs:fill:500:500:1/g:no/aHR0cHM6Ly9zdGF0aWMubXl0b253YWxsZXQub3JnL2NhcmRzL3ByZXZpZXcvMTgwNi1hNTc5Ny5qcGc.webp"
    private const val SAMPLE_CARD_IMAGE =
        "https://imgproxy.mytonwallet.org/imgproxy/uOrcShhuNL7T0qbSUHJ-qSVTjFzomgl976mnmpBkmTM/" +
            "rs:fill:1500:1500:1/g:no/aHR0cHM6Ly9zdGF0aWMubXl0b253YWxsZXQub3JnL2NhcmRzL3ByZXZpZXcvMTgwNi1hNTc5Ny5qcGc.webp"
    private const val SAMPLE_CARDS_COLLECTION = "My Wallet Cards"
    private val SAMPLE_CARD_IDS = listOf(1634, 629, 170)

    private const val SAMPLE_ADDRESS = "UQBvW8Z5huBkMJYdnfAEM5JqTNkuWX3diqYENkWsIL0XggGG"
    private const val SAMPLE_DAPP = "Sample Dapp"
}
