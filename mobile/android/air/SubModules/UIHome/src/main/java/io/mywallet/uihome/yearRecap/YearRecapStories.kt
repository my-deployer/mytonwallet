package io.mywallet.uihome.yearRecap

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.text.format.DateFormat
import android.util.SizeF
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.palette.ImagePaletteHelpers
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.widgets.stories.StoriesPresentationSource
import io.mywallet.app_air.uicomponents.widgets.stories.StoriesView
import io.mywallet.app_air.uicomponents.widgets.stories.StoryPage
import io.mywallet.app_air.walletbasecontext.R as BaseR
import io.mywallet.app_air.walletbasecontext.WBaseStorage
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.models.MBaseCurrency
import io.mywallet.app_air.walletbasecontext.theme.DEFAULT_TINT_LIGHT
import io.mywallet.app_air.walletbasecontext.utils.WDateFormatter
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.TONCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.models.MToken
import io.mywallet.app_air.walletcore.moshi.ApiYearRecap
import io.mywallet.app_air.walletcore.stores.TokenStore
import io.mywallet.uihome.yearRecap.artwork.YearRecapChainArtwork
import io.mywallet.uihome.yearRecap.artwork.YearRecapCoverArtwork
import io.mywallet.uihome.yearRecap.artwork.YearRecapFinaleArtwork
import io.mywallet.uihome.yearRecap.artwork.YearRecapFinaleCoin
import io.mywallet.uihome.yearRecap.artwork.YearRecapFinaleSummary
import io.mywallet.uihome.yearRecap.artwork.YearRecapGiftsArtwork
import io.mywallet.uihome.yearRecap.artwork.YearRecapPeakArtwork
import io.mywallet.uihome.yearRecap.artwork.YearRecapStakingArtwork
import io.mywallet.uihome.yearRecap.artwork.YearRecapStarsArtwork
import io.mywallet.uihome.yearRecap.artwork.YearRecapSwapsArtwork
import io.mywallet.uihome.yearRecap.artwork.YearRecapTransfersArtwork
import io.mywallet.uihome.yearRecap.glass.GlassArtworkMaker
import io.mywallet.uihome.yearRecap.glass.GlassBoard
import io.mywallet.uihome.yearRecap.glass.GlassMoment
import io.mywallet.uihome.yearRecap.glass.GlassStudio
import io.mywallet.uihome.yearRecap.glass.Vec2
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import kotlin.math.max
import kotlin.math.min
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * The year of a wallet as stories: a cover, a page for each thing the wallet did and a greeting. A page the wallet has
 * nothing for is left out.
 */
internal object YearRecapStories {
    /**
     * The stories grow out of [source] and close back into it. [onClosed] is called once they are gone. While
     * [areAmountsHidden], as the balance on Home is, the pages and their pictures to share show a mask for every amount
     * of the wallet. The counts of what it did stay.
     */
    fun present(
        window: WWindow,
        recap: ApiYearRecap,
        baseCurrency: MBaseCurrency,
        source: StoriesPresentationSource?,
        firstPage: Int = 0,
        areAmountsHidden: Boolean = WGlobalStorage.getIsSensitiveDataProtectionOn(),
        onClosed: (() -> Unit)? = null,
        getToken: (tokenId: String) -> MToken? = { TokenStore.getToken(it) }
    ) {
        val studio = GlassStudio(window) { YearRecapFont.getFonts(window) }
        val pages =
            YearRecapPages(window, studio, recap, baseCurrency, areAmountsHidden, getToken).make()
        StoriesView(
            window,
            pages,
            backgroundColors = intArrayOf(BACKGROUND_COLOR, BACKGROUND_COLOR),
            turnsByTime = false,
            actionGap = ACTION_GAP,
            sceneBoard = SizeF(GlassBoard.WIDTH, GlassBoard.HEIGHT)
        ).apply {
            presentationSource = source
            onRemoved = {
                studio.release()
                onClosed?.invoke()
            }
        }.present(min(firstPage, pages.size - 1))
    }

    private val BACKGROUND_COLOR = Color.rgb(0x1F, 0x55, 0xCC)

    /** Between a page's text and its button. */
    private const val ACTION_GAP = 38
}

/** Puts the pages of one recap together, and the pictures of them to share. */
private class YearRecapPages(
    private val window: WWindow,
    private val studio: GlassStudio,
    private val recap: ApiYearRecap,
    private val baseCurrency: MBaseCurrency,
    private val areAmountsHidden: Boolean,
    private val getToken: (tokenId: String) -> MToken?
) {
    private val images = YearRecapImages
    private val skyClock = YearRecapSkyClock()
    private val titles = YearRecapTitles(recap)
    private val pages = ArrayList<StoryPage>()
    private val pictures = ArrayList<YearRecapPicture>()
    private val summary = ArrayList<SummaryRow>()
    private val nextTitle = LocaleController.getString("\$year_recap_next")

    // One for all the pages, so that the button stays as it is from page to page
    private val makeNextIcon = { context: Context -> images.getNextIcon(context) }
    private val makeShareIcon = { context: Context -> images.getShareIcon(context) }
    private val makeTypeface = if (YearRecapFont.isAvailable) {
        { weight: Int -> YearRecapFont.getTypeface(window, weight) }
    } else {
        null
    }

    /**
     * The last page and the picture to share: how large the coin over the summary is next to the title, the most of its
     * size the title has there, how much of the room for the text, which the last page has none of, the summary takes,
     * and how much room is left over it.
     */
    private val pageLayout = YearRecapFinaleArtwork.Layout(
        coinScale = 0.855f,
        titleScale = 0.575f,
        roomBelow = 44f,
        roomAbove = 24f.dp
    )
    private val pictureLayout = YearRecapFinaleArtwork.Layout(
        coinScale = 0.73f,
        titleScale = 0.7f,
        roomBelow = 0f,
        roomAbove = 0f
    )

    /** A row of the summary on the last page. */
    private class SummaryRow(
        val badge: YearRecapFinaleSummary.Badge,
        val title: String,
        val value: String,
        val makeMark: () -> Bitmap?,
        /** The mark of the value's unit, which stands before it. */
        val makeUnit: () -> Bitmap? = { null },
        val unitHeight: Float = 11f
    )

    fun make(): List<StoryPage> {
        addCover()
        if (recap.swapCount > 0) addSwaps()
        if (recap.sentCount + recap.receivedCount > 0) addTransfers()
        addFavoriteChain()
        addStaking()
        if (recap.boughtStarCount > 0) addStars()
        if (recap.giftCount > 0) addGifts()
        addPeak()
        addFinale()
        return pages
    }

    /**
     * [value] is what the artwork shows, for screen readers, and [pictureTitle] what stands under it in the picture, in
     * place of the title.
     */
    private fun add(
        id: String,
        title: String,
        value: String,
        pictureTitle: String = title,
        layout: YearRecapSceneView.Layout = RESULT_LAYOUT,
        makeArtwork: GlassArtworkMaker
    ) {
        pages += StoryPage(
            id = id,
            title = title,
            body = "",
            buttonTitle = nextTitle,
            duration = GlassMoment.PAGE_DURATION,
            makeScene = {
                YearRecapSceneView(
                    it,
                    studio,
                    skyClock,
                    makeArtwork,
                    value,
                    layout,
                    GlassMoment.PAGE_DURATION
                )
            },
            makeButtonIcon = makeNextIcon,
            buttonStyle = StoryPage.ButtonStyle.Clear,
            isTitleCaption = true,
            makeTypeface = makeTypeface
        )
        pictures += YearRecapPicture(value, pictureTitle, makeArtwork)
    }

    private fun addCover() {
        val heading = LocaleController.getString("\$year_recap_heading")
        add(
            "intro",
            LocaleController.getString("\$year_recap_cover_title"),
            value = heading,
            pictureTitle = LocaleController.getString("\$year_recap_cover_picture_title"),
            layout = COVER_LAYOUT
        ) { YearRecapCoverArtwork(it, recap.year.toString(), heading) }
    }

    private fun addSwaps() {
        val tokens = recap.topSwapTokenIds.mapNotNull(getToken).take(SWAP_TOKEN_LIMIT)
        val value = formatCount(recap.swapCount)
        val caption = LocaleController.getString("\$year_recap_swaps")
        add("swaps", titles.swaps, "$caption: $value") { typesetter ->
            YearRecapSwapsArtwork(
                typesetter,
                caption,
                recap.swapCount,
                tokens.map {
                    YearRecapSwapsArtwork.Token(Content.tokenInitials(it.name, it.symbol)) {
                        loadLogo(it)
                    }
                }
            ) { if (it == recap.swapCount) value else YearRecapCounter.formatNumber(it) }
        }
        summary +=
            SummaryRow(YearRecapFinaleSummary.Badge.ORANGE, caption, value, {
                images.getTradeMark(window)
            })
    }

    private fun addTransfers() {
        val sent = LocaleController.getString("Sent")
        val received = LocaleController.getString("Received")
        val value = "$sent: ${formatCount(
            recap.sentCount
        )}, $received: ${formatCount(recap.receivedCount)}"
        add("transfers", titles.transfers, value) {
            YearRecapTransfersArtwork(
                it,
                recap.sentCount,
                recap.receivedCount,
                sent,
                received,
                ::formatCount
            )
        }
        summary += SummaryRow(
            YearRecapFinaleSummary.Badge.RED,
            LocaleController.getString("\$year_recap_transfers"),
            formatCount(recap.sentCount + recap.receivedCount),
            { images.getSendMark(window) }
        )
    }

    private fun addFavoriteChain() {
        val chain = recap.favoriteChain?.takeIf { it.isSupported } ?: return
        val caption = LocaleController.getString("\$year_recap_favorite_chain")
        val name = chain.displayName
        add(
            "chain",
            LocaleController.getString("\$year_recap_favorite_chain_title"),
            "$caption: $name"
        ) {
            YearRecapChainArtwork(
                it,
                caption,
                name,
                images.getPicture(window, chain.icon, CHAIN_LOGO_SIDE)
            )
        }
    }

    private fun addStaking() {
        val profit =
            recap.stakingProfit?.toDoubleOrNull()?.takeIf { it.isFinite() && it > 0 } ?: return
        val token = getToken(TONCOIN_TOKEN_ID)
        // Gram's mark stands for the currency
        val counter =
            YearRecapCounter.ofToken(profit, token?.decimals ?: GRAM_DECIMALS, areAmountsHidden)
        val caption = LocaleController.getString("\$year_recap_staking_income")
        val spokenValue = "$caption: ${counter.last} ${token?.symbol ?: MBaseCurrency.TON.sign}"
        add("staking", titles.getStaking(profit), spokenValue) {
            YearRecapStakingArtwork(
                it,
                caption,
                profit,
                unit = images.getGramMark(window),
                logo = images.getGramLogo(window),
                format = counter::format
            )
        }
        summary += SummaryRow(
            YearRecapFinaleSummary.Badge.GREEN,
            LocaleController.getString("Staking"),
            counter.last,
            { images.getEarnMark(window) },
            { images.getGramMark(window) }
        )
    }

    private fun addStars() {
        val count = recap.boughtStarCount
        val value = formatCount(count)
        val caption = LocaleController.getString("\$year_recap_stars_bought")
        add("stars", titles.stars, "$caption: $value") { typesetter ->
            YearRecapStarsArtwork(typesetter, caption, count, images.getStarsMark(window)) {
                if (it == count) value else YearRecapCounter.formatNumber(it)
            }
        }
        summary += SummaryRow(
            YearRecapFinaleSummary.Badge.YELLOW,
            LocaleController.getString("\$year_recap_stars"),
            value,
            { images.getStarsMark(window) },
            { images.getStarsMark(window) },
            unitHeight = 13f
        )
    }

    private fun addGifts() {
        val count = recap.giftCount
        val value = formatCount(count)
        val caption = LocaleController.getString("\$year_recap_gifts_received")
        add("gifts", titles.gifts, "$caption: $value") { typesetter ->
            YearRecapGiftsArtwork(typesetter, caption, count, images.getTelegramMark(window)) {
                if (it == count) value else YearRecapCounter.formatNumber(it)
            }
        }
        summary += SummaryRow(
            YearRecapFinaleSummary.Badge.BLUE,
            LocaleController.getString("\$year_recap_gifts"),
            value,
            { images.getGiftMark(window) },
            { images.getTelegramMark(window) }
        )
    }

    private fun addPeak() {
        val peak = recap.peakBalance ?: return
        val points = getBalancePoints() ?: return
        val counter = YearRecapCounter.ofBaseCurrency(peak.value, baseCurrency, areAmountsHidden)
        val caption = LocaleController.getString("\$year_recap_peak_portfolio")
        val title = LocaleController.getStringWithKeyValues(
            "\$year_recap_peak_title",
            listOf("%date%" to formatDay(peak.timestamp))
        )
        add("peak", title, "$caption: ${counter.last}") {
            YearRecapPeakArtwork(
                it,
                points,
                caption,
                peak.value,
                images.getLogo(window, FLAG_LOGO_SIDE),
                counter::format
            )
        }
        summary += SummaryRow(
            YearRecapFinaleSummary.Badge.PURPLE,
            caption,
            counter.last,
            { images.getFlagMark(window) }
        )
    }

    private fun addFinale() {
        val farewell = LocaleController.getStringWithKeyValues(
            "\$year_recap_finale_heading",
            listOf("%year%" to (recap.year + 1).toString())
        )
        val heading = LocaleController.getStringWithKeyValues(
            "\$year_recap_summary_heading",
            listOf("%year%" to recap.year.toString())
        )
        val results = summary.joinToString { "${it.title}: ${it.value}" }
        val spokenSummary = "${farewell.replace("\n", " ")} $heading. $results"
        pictures +=
            YearRecapPicture(spokenSummary, null, makeFinale(pictureLayout, farewell, heading))
        val makeArtwork = makeFinale(pageLayout, farewell, heading)
        pages += StoryPage(
            id = "finale",
            title = "",
            body = "",
            buttonTitle = LocaleController.getString("Share"),
            duration = FINALE_DURATION,
            makeScene = {
                YearRecapSceneView(
                    it,
                    studio,
                    skyClock,
                    makeArtwork,
                    spokenSummary,
                    YearRecapSceneView.Layout(),
                    FINALE_DURATION
                )
            },
            makeActionScreen = { if (studio.canDraw) makeShareScreen() else null },
            makeButtonIcon = makeShareIcon,
            buttonStyle = StoryPage.ButtonStyle.Filled(DEFAULT_TINT_LIGHT)
        )
    }

    private fun makeFinale(
        layout: YearRecapFinaleArtwork.Layout,
        farewell: String,
        heading: String
    ): GlassArtworkMaker = { typesetter ->
        val rows = summary.map {
            YearRecapFinaleSummary.Row(
                it.makeMark(),
                it.badge,
                it.title,
                it.value,
                it.makeUnit(),
                it.unitHeight
            )
        }
        YearRecapFinaleArtwork(
            typesetter,
            farewell,
            YearRecapFinaleCoin(images.getLogo(window, COIN_LOGO_SIDE)),
            YearRecapFinaleSummary(typesetter, heading, rows, LocaleController.isRTL),
            layout
        )
    }

    private fun makeShareScreen(): WNavigationController {
        val appName = window.getString(BaseR.string.app_locale_name_key)
        val title = LocaleController.getStringWithKeyValues(
            "\$year_recap_summary_title",
            listOf("%app_name%" to appName)
        )
        return WNavigationController(
            window,
            WNavigationController.PresentationConfig(
                WNavigationController.PresentationStyle.BottomSheet
            )
        ).apply { setRoot(YearRecapShareVC(window, pictures.reversed(), title, studio)) }
    }

    /** Without a logo the coin keeps the token's initials. */
    private suspend fun loadLogo(token: MToken): Bitmap? = withContext(Dispatchers.IO) {
        // The coin is larger than other pictures of tokens in the app
        if (token.tokenId == TONCOIN_TOKEN_ID) return@withContext images.getGramLogo(window)
        when (val image = Content.of(token, showChain = false).image) {
            is Content.Image.Res -> images.getPicture(window, image.res, TOKEN_LOGO_SIDE)
            is Content.Image.Url -> ImagePaletteHelpers.getBitmapFromUri(image.url)
            else -> null
        }
    }

    /**
     * The balance over the year with time and share of the highest balance from 0 to 1, or `null` without a line to
     * draw.
     */
    private fun getBalancePoints(): List<Vec2>? {
        val values = recap.balanceHistory.mapNotNull { it.getOrNull(1) }
        val highest = values.maxOrNull() ?: return null
        if (values.size < 2 || highest <= 0) return null
        // Each point stands for a few days and shows the first of them, but the days of the record show the record
        val length = max(1, (values.size + BALANCE_POINT_LIMIT - 1) / BALANCE_POINT_LIMIT)
        val steps = values.chunked(length) { days ->
            if (highest in
                days
            ) {
                highest
            } else {
                days.first()
            }
        }
        if (steps.size < 2) return null
        return steps.mapIndexed { index, value ->
            Vec2(index / (steps.size - 1f), max(0.0, value / highest).toFloat())
        }
    }

    private fun formatCount(count: Int) =
        YearRecapCounter.formatNumber(count) + if (recap.isPartial == true) "+" else ""

    private fun formatDay(timestamp: Long): String {
        val language = WBaseStorage.getActiveLanguage()
        val pattern = DateFormat.getBestDateTimePattern(Locale.forLanguageTag(language), "dMMMM")
        // The backend's days start at midnight UTC, which is still the day before to the west of it
        return WDateFormatter.of(
            pattern,
            language,
            TimeZone.getTimeZone("UTC")
        ).format(Date(timestamp))
    }

    private companion object {
        const val FINALE_DURATION = 12.0
        const val SWAP_TOKEN_LIMIT = 3
        const val BALANCE_POINT_LIMIT = 60
        const val GRAM_DECIMALS = 9
        val COVER_LAYOUT = YearRecapSceneView.Layout(share = 0.93f)
        val RESULT_LAYOUT = YearRecapSceneView.Layout(share = 0.88f, lift = 14f)

        /** The pixels of the logo on the flag and on the last page's large coin. */
        const val FLAG_LOGO_SIDE = 400
        const val COIN_LOGO_SIDE = 800
        const val CHAIN_LOGO_SIDE = 512
        const val TOKEN_LOGO_SIDE = 512
    }
}
