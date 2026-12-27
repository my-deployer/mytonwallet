package io.mywallet.app_air.uifutures.viewControllers.futures.onboarding

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import io.mywallet.app_air.icons.R
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import kotlin.math.roundToInt

private const val DIVIDER_HEIGHT = 22f
private const val DIVIDER_LINE = 60f
private const val DIVIDER_GAP = 12f
private const val DIVIDER_TEXT_SIZE = 16f
private const val DIVIDER_TEXT_ALPHA = 0.72
private const val DIVIDER_LINE_ALPHA = 0.36
private const val COLUMNS = 3
private const val TILE_SIZE = (GROUP_WIDTH - (COLUMNS - 1) * SURFACE_GAP) / COLUMNS
private const val GRID_TOP = DIVIDER_HEIGHT + SURFACE_GAP
private const val TILE_LOGO = 40f
private const val TILE_LOGO_TOP = 11f
private const val TILE_TEXT_INSET = 4f
private const val TILE_TEXT_SIZE = 14.5f
private const val TILE_LINE_HEIGHT = 18f
private const val TILE_NAME_TOP = 56f
private const val TILE_CHANGE_TOP = 74f
private const val TILE_START = 0.35
private const val TILE_STAGGER = 0.06
private const val TILE_DURATION = 0.3
private const val PREVIOUS_FADE = 0.2
private const val PREVIOUS_SCALE = 0.96f

/**
 * Token names stay English in every language. Each tile's market is the one listed under the first
 * of its tickers the catalogue has: Gram trades as GRAM on a builder's book, or as TON where the
 * catalogue still lists that.
 */
private val TOKENS = listOf(
    Token("Bitcoin", MBlockchain.bitcoin.icon, listOf("BTC")),
    Token("Ethereum", MBlockchain.ethereum.icon, listOf("ETH")),
    Token("Solana", MBlockchain.solana.icon, listOf("SOL")),
    Token("Gram", R.drawable.ic_token_gram, listOf("GRAM", "TON")),
    Token("Hyperliquid", MBlockchain.hyperliquid.icon, listOf("HYPE")),
    Token("BNB", MBlockchain.bnb.icon, listOf("BNB"))
)

private class Token(val name: String, val icon: Int, val symbols: List<String>)

/**
 * Page 7: the `Futures Market` divider and a grid of plain white glass tiles, one market each with
 * its real 24 h change; a tap on one opens its market.
 */
internal class FuturesStoryFinaleScene(painter: StoryPainter, shift: Double) :
    FuturesStoryScene(painter, shift) {
    private val title = LocaleController.getString("Futures Market")
    private val divider = StoryMotion(key(0.2, 0.0, ease = StoryEase.SHARED_OUT), key(0.45, 1.0))
    private val tiles = TOKENS.mapIndexed { index, token ->
        val start = TILE_START + TILE_STAGGER * index
        Tile(
            token,
            StoryMotion(
                key(start, 0.0, 0.9, ease = StoryEase.SHARED_OUT),
                key(start + TILE_DURATION, 1.0, 1.0)
            )
        )
    }
    private val tileRect = RectF()
    private val previousRect = RectF()
    override val hasControls = true
    private var pressedTile: Tile? = null

    /**
     * The 24 h change of the market listed under the first of the tickers, read as the tiles draw;
     * `null` while it has no data.
     */
    var changeOf: (symbols: List<String>) -> StoryMarketChange? = { null }

    // The boards round the group to whole units
    override val finalHeight = (GRID_TOP + 2 * TILE_SIZE + SURFACE_GAP).roundToInt().toDouble()

    private class Tile(val token: Token, val appearance: StoryMotion)

    // A tile with its market's data, once it has come in
    override fun hasControl(x: Float, y: Float, time: Double): Boolean {
        val tile = tileAt(x, y) ?: return false
        return tile.appearance.value(time, 0) > 0 && changeOf(tile.token.symbols) != null
    }

    override fun touchControl(touch: StoryTouch, x: Float, y: Float) {
        when (touch) {
            StoryTouch.DOWN -> {
                val tile = tileAt(x, y) ?: return
                pressedTile = tile
                findTileRect(tiles.indexOf(tile), tileRect)
                controls?.press(tileRect, CARD_RADIUS, x, y)
            }

            // Sliding off the tile lets it go, as a button does
            StoryTouch.MOVE -> if (pressedTile != null && tileAt(x, y) !== pressedTile) {
                release()
            }

            StoryTouch.UP -> {
                val tile = pressedTile ?: return
                release()
                if (tileAt(x, y) !== tile) return
                changeOf(tile.token.symbols)?.let { controls?.openMarket(it.coin) }
            }

            StoryTouch.CANCEL -> release()
        }
    }

    private fun release() {
        pressedTile = null
        controls?.press(null)
    }

    // Each tile with its market's data, as a button with its name and change
    override fun accessibleControls() = tiles.mapIndexedNotNull { index, tile ->
        val change = changeOf(tile.token.symbols) ?: return@mapIndexedNotNull null
        val bounds = RectF().also { findTileRect(index, it) }
        StoryAccessibleControl(index + 1, bounds, "${tile.token.name}, ${change.text}")
    }

    override fun performAccessibleAction(
        id: Int,
        action: StoryAccessibleAction,
        value: Int
    ): Boolean {
        val tile = tiles.getOrNull(id - 1) ?: return false
        if (action != StoryAccessibleAction.CLICK) return false
        val change = changeOf(tile.token.symbols) ?: return false
        controls?.openMarket(change.coin)
        return true
    }

    private fun tileAt(x: Float, y: Float): Tile? = tiles.indices.firstOrNull { index ->
        findTileRect(index, tileRect)
        tileRect.contains(x, y)
    }?.let(tiles::get)

    private fun findTileRect(index: Int, out: RectF) {
        val left = painter.mirror(
            (index % COLUMNS) * (TILE_SIZE + SURFACE_GAP),
            TILE_SIZE,
            GROUP_WIDTH
        )
        val top = GRID_TOP + (index / COLUMNS) * (TILE_SIZE + SURFACE_GAP)
        out.set(left, top, left + TILE_SIZE, top + TILE_SIZE)
    }

    /** The funding card, as it ended, fades out and shrinks a little; then the grid comes in. */
    override fun drawHandOff(canvas: Canvas, pageTime: Double, previous: FuturesStoryScene) {
        val leaving = StoryEase.SHARED_OUT.ease(pageTime / PREVIOUS_FADE)
        val scale = 1 - (1 - PREVIOUS_SCALE) * leaving.toFloat()
        // The tiles show only after it, so until it has left it is the card the banner's turns into
        val surface = previous.surface
        if (surface != null && leaving < 1) {
            previous.findSurfaceRect(previous.finalTime, surface, previousRect)
            previousRect.set(
                previousRect.left * scale,
                previousRect.top * scale,
                previousRect.right * scale,
                previousRect.bottom * scale
            )
            setHandOffCard(previousRect, pageTime)
        } else {
            endHandOff()
        }
        canvas.save()
        canvas.scale(scale, scale)
        painter.drawFaded(canvas, 1 - leaving) { previous.drawCentered(canvas, previous.finalTime) }
        canvas.restore()
        drawCentered(canvas, toOwnTime(pageTime))
    }

    // The grid of tiles turns into the banner's Bitcoin card as the stories close into the
    // banner, all six together
    override fun findCard(out: RectF): Boolean {
        if (tiles.isEmpty()) return false
        findTileRect(0, out)
        for (index in 1 until tiles.size) {
            findTileRect(index, tileRect)
            out.union(tileRect)
        }
        return true
    }

    override fun draw(canvas: Canvas, time: Double, dim: Double) {
        drawDivider(canvas, divider[time])
        drawMorphCard(canvas) {
            tiles.forEachIndexed { index, tile ->
                findTileRect(index, tileRect)
                drawTile(canvas, tile, tileRect.left, tileRect.top, time)
            }
        }
    }

    private fun drawDivider(canvas: Canvas, opacity: Double) {
        if (opacity <= 0) return
        painter.setText(
            DIVIDER_TEXT_SIZE,
            WFont.Regular,
            fade(
                Color.WHITE,
                DIVIDER_TEXT_ALPHA * opacity
            )
        )
        val textWidth = painter.measure(title)
        val total = DIVIDER_LINE + DIVIDER_GAP + textWidth + DIVIDER_GAP + DIVIDER_LINE
        val start = (GROUP_WIDTH - total) / 2
        painter.drawText(
            canvas,
            title,
            GROUP_WIDTH / 2,
            0f,
            DIVIDER_HEIGHT,
            Paint.Align.CENTER
        )
        painter.fill.color = fade(Color.WHITE, DIVIDER_LINE_ALPHA * opacity)
        val lineTop = (DIVIDER_HEIGHT - 1) / 2
        canvas.drawRoundRect(
            start,
            lineTop,
            start + DIVIDER_LINE,
            lineTop + 1,
            1f,
            1f,
            painter.fill
        )
        val end = GROUP_WIDTH - start
        canvas.drawRoundRect(end - DIVIDER_LINE, lineTop, end, lineTop + 1, 1f, 1f, painter.fill)
    }

    private fun drawTile(canvas: Canvas, tile: Tile, left: Float, top: Float, time: Double) {
        val opacity = tile.appearance.value(time, 0)
        if (opacity <= 0) return
        val scale = tile.appearance.value(time, 1).toFloat()
        val layer = if (opacity < 1) {
            canvas.saveLayerAlpha(
                left - TILE_SIZE,
                top - TILE_SIZE,
                left + 2 * TILE_SIZE,
                top + 2 * TILE_SIZE,
                (opacity * 255).roundToInt()
            )
        } else {
            canvas.save()
        }
        canvas.translate(left, top)
        canvas.scale(scale, scale, TILE_SIZE / 2, TILE_SIZE / 2)
        painter.drawShadow(
            canvas,
            0f,
            0f,
            TILE_SIZE,
            TILE_SIZE,
            CARD_RADIUS,
            StoryShadow.TILE,
            isOutside = true
        )
        painter.drawGlass(canvas, 0f, 0f, TILE_SIZE, TILE_SIZE, CARD_RADIUS)
        painter.drawDrawable(
            canvas,
            painter.drawable(tile.token.icon),
            (TILE_SIZE - TILE_LOGO) / 2,
            TILE_LOGO_TOP,
            TILE_LOGO,
            TILE_LOGO
        )
        canvas.clipRect(TILE_TEXT_INSET, 0f, TILE_SIZE - TILE_TEXT_INSET, TILE_SIZE)
        painter.setText(TILE_TEXT_SIZE, WFont.Medium, StoryColors.text)
        painter.drawText(
            canvas,
            tile.token.name,
            TILE_SIZE / 2,
            TILE_NAME_TOP,
            TILE_LINE_HEIGHT,
            Paint.Align.CENTER
        )
        changeOf(tile.token.symbols)?.let { change ->
            painter.setText(TILE_TEXT_SIZE, WFont.Regular, change.color)
            painter.drawText(
                canvas,
                change.text,
                TILE_SIZE / 2,
                TILE_CHANGE_TOP,
                TILE_LINE_HEIGHT,
                Paint.Align.CENTER
            )
        }
        canvas.restoreToCount(layer)
    }
}
