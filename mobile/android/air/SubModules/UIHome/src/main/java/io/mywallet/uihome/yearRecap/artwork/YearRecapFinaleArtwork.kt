package io.mywallet.uihome.yearRecap.artwork

import io.mywallet.uihome.yearRecap.artwork.YearRecapFireworks.Burst
import io.mywallet.uihome.yearRecap.artwork.YearRecapFireworks.Companion.GOLD
import io.mywallet.uihome.yearRecap.artwork.YearRecapFireworks.Companion.ICE
import io.mywallet.uihome.yearRecap.artwork.YearRecapFireworks.Companion.MINT
import io.mywallet.uihome.yearRecap.artwork.YearRecapFireworks.Companion.ROSE
import io.mywallet.uihome.yearRecap.glass.GlassArtwork
import io.mywallet.uihome.yearRecap.glass.GlassBoard
import io.mywallet.uihome.yearRecap.glass.GlassFrame
import io.mywallet.uihome.yearRecap.glass.GlassLight
import io.mywallet.uihome.yearRecap.glass.GlassMoment
import io.mywallet.uihome.yearRecap.glass.GlassTypesetter
import io.mywallet.uihome.yearRecap.glass.Vec3
import io.mywallet.uihome.yearRecap.glass.addBackdrop
import io.mywallet.uihome.yearRecap.glass.addLargeText
import io.mywallet.uihome.yearRecap.glass.addSnowfall
import io.mywallet.uihome.yearRecap.glass.getLargeTextHeight
import io.mywallet.uihome.yearRecap.glass.mix
import io.mywallet.uihome.yearRecap.glass.smoothstep
import kotlin.math.max
import kotlin.math.min

private const val TEXT_WIDTH = 340f

/** The middle of the coin and how large it is as the page opens. */
private const val COIN_HEIGHT = 42f
private const val COIN_SCALE = 0.93f

/** When the coin and the title under it go up to make room for the summary, and when the summary comes. */
private const val RISE_START = 2.0
private const val RISE_DURATION = 0.8
private const val SUMMARY_START = 2.3

/** Between the summary and the title over it as well as between the title and the coin. */
private const val GAP = 36f

/** How far under the line of the pages' large numbers the board ends, and how far over its top the coin can go. */
private const val BOARD_END = 25f
private const val COIN_ROOM = 24f

/** The light of the fireworks, and how far over the coin's middle it is. */
private const val GLOW_SIZE = 420f
private const val GLOW_LIFT = 90f

private val FIREWORKS = YearRecapFireworks(
    bursts = listOf(
        Burst(x = 8f, y = 290f, radius = 36f, color = ICE, heart = MINT, start = 1.2),
        Burst(x = -88f, y = 220f, radius = 118f, color = ROSE, heart = GOLD, start = 1.0),
        Burst(x = 108f, y = 234f, radius = 108f, color = GOLD, heart = MINT, start = 1.25),
        Burst(x = -150f, y = 154f, radius = 34f, color = GOLD, heart = ROSE, start = 2.3),
        Burst(x = 0f, y = 202f, radius = 128f, color = MINT, heart = ICE, start = 2.8),
        Burst(x = 158f, y = 174f, radius = 40f, color = ROSE, heart = GOLD, start = 3.5),
        Burst(x = 110f, y = 224f, radius = 110f, color = ICE, heart = ROSE, start = 4.4),
        Burst(x = -104f, y = 238f, radius = 112f, color = GOLD, heart = ROSE, start = 5.2),
        Burst(x = 40f, y = 294f, radius = 34f, color = MINT, heart = ICE, start = 5.8),
        Burst(x = 92f, y = 230f, radius = 114f, color = ROSE, heart = MINT, start = 6.9),
        Burst(x = -150f, y = 150f, radius = 38f, color = ICE, heart = GOLD, start = 7.4),
        Burst(x = -70f, y = 224f, radius = 118f, color = MINT, heart = GOLD, start = 8.1),
        Burst(x = 156f, y = 170f, radius = 36f, color = GOLD, heart = ROSE, start = 9.1),
        Burst(x = 20f, y = 208f, radius = 124f, color = GOLD, heart = ROSE, start = 9.6),
        Burst(x = -96f, y = 224f, radius = 116f, color = ROSE, heart = GOLD, start = 11.0),
        Burst(x = 10f, y = 292f, radius = 36f, color = ICE, heart = MINT, start = 11.1),
        Burst(x = 106f, y = 232f, radius = 110f, color = GOLD, heart = MINT, start = 11.3)
    ),
    period = 12.0
)

/**
 * Fireworks behind a large coin with a title under it. Both go up after a moment, and the year's summary comes below.
 */
internal class YearRecapFinaleArtwork(
    typesetter: GlassTypesetter,
    title: String,
    private val coin: YearRecapFinaleCoin,
    private val summary: YearRecapFinaleSummary,
    private val layout: Layout
) : GlassArtwork {
    class Layout(
        /** How large the coin over the summary is next to the title. */
        val coinScale: Float,
        /** The most of its size the title has over the summary. */
        val titleScale: Float,
        /** How far under the end of the board the summary can go. */
        val roomBelow: Float,
        /** The least between the top of the screen and the coin over the summary, in pixels of the screen. */
        val roomAbove: Float
    )

    private val title = typesetter.setLargeText(title, TEXT_WIDTH)

    override val taps get() = FIREWORKS.taps

    override fun makeFrame(moment: GlassMoment, board: GlassBoard): GlassFrame {
        // The summary, its title over it and the coin over the title stand in the middle of the board, the last two as
        // large as the board lets them be
        val boardEnd = board.numberLine - BOARD_END
        val summaryEnd = boardEnd - layout.roomBelow
        val coinScale = layout.coinScale
        val room = COIN_ROOM - boardEnd - summaryEnd - summary.height - 2 * GAP
        val coinLift = getLargeTextHeight(title) + coinScale * YearRecapFinaleCoin.RADIUS
        val fullHeight = coinLift + coinScale * YearRecapFinaleCoin.TOP
        val smallest = min(layout.titleScale, room / fullHeight)
        // They stand lower where the board starts near the top of the screen, as on a wide one
        val drop =
            max(0f, COIN_ROOM - boardEnd - board.screen.maxY + layout.roomAbove / board.scale)
        val end = summaryEnd - drop + (room - smallest * fullHeight) / 2
        val line = end + summary.height + GAP
        val rise = smoothstep(0f, 1f, ((moment.time - RISE_START) / RISE_DURATION).toFloat())
        val scale = mix(1f, smallest, rise)
        val coinSize = mix(COIN_SCALE, smallest * coinScale, rise)
        val titleLine = mix(board.numberLine, line, rise)
        val coinHeight = mix(COIN_HEIGHT, line + GAP + smallest * coinLift, rise)

        val frame = GlassFrame()
        // The title and the summary rise to where the stars are, which would stand beside them as still specks
        frame.addBackdrop(moment, board, starOpacity = 1 - rise)
        frame.add(
            GlassLight(
                GlassLight.Kind.GLOW,
                Vec3(0f, coinHeight + GLOW_LIFT, -100f),
                GLOW_SIZE,
                ICE,
                opacity = 0.3f * moment.progress(0.2, 1.6)
            )
        )
        FIREWORKS.addTo(frame, moment)
        frame.addSnowfall(moment, board)
        coin.addTo(frame, moment, coinHeight, coinSize, top = board.screen.maxY)
        frame.addLargeText(title, titleLine, moment, scale)
        summary.addTo(frame, GlassMoment(moment.time - SUMMARY_START), end)
        return frame
    }
}
