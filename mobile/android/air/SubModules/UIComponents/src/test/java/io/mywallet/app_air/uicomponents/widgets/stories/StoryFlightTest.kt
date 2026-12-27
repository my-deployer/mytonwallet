package io.mywallet.app_air.uicomponents.widgets.stories

import kotlin.math.abs
import kotlin.math.hypot
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class StoryFlightTest {
    @Test
    fun closeHandsOverOnceThePictureShowsAndEveryCornerIsNearAndSlowerThan150DpPerSecond() {
        // Within 3 dp of the banner, and 1 dp of the pill
        for ((source, distance) in listOf(BANNER to 3f, PILL to 1f)) {
            val flight = makeClosingFlight(source)
            val landing = flyUntilInPlace(flight)
            // Before the springs' tails die out
            assertTrue(landing < flight.duration)
            val place = cornersOf(source)
            assertTrue(isNear(flight.corners, place, distance * DENSITY))
            assertEquals(1f, flight.innerPictureAlpha, 0.001f)
            assertTrue(measureSpeeds(flight, landing).all { it < 150 * DENSITY })
            // Nothing dims or blurs the screen around the source any more
            assertEquals(0f, flight.behind, 0f)
            // A frame earlier it was not there yet
            val before = landing - FRAME
            val speeds = measureSpeeds(flight, before)
            assertFalse(
                flight.innerPictureAlpha >= 0.999f &&
                    isNear(flight.corners, place, distance * DENSITY) &&
                    speeds.all { it < 150 * DENSITY }
            )
        }
    }

    @Test
    fun openSettlesExactlyOnTheScreenOnceEveryCornerIsWithinHalfADpAndSlowerThan20DpPerSecond() {
        val flight = makeFlight(BANNER, 0.0)
        flight.fly(1.0, STORY_OPEN_SPRING)
        val landing = flyUntilInPlace(flight)
        assertTrue(landing < flight.duration - 0.05)
        assertArrayEquals(cornersOf(SCREEN), flight.corners, 0f)
        val before = landing - FRAME
        val speeds = measureSpeeds(flight, before)
        assertFalse(
            isNear(flight.corners, cornersOf(SCREEN), 0.5f * DENSITY) &&
                speeds.all { it < 20 * DENSITY }
        )
    }

    @Test
    fun closeShowsWhatTheOpenShowsAtTheSameWay() {
        for (source in listOf(BANNER, PILL)) {
            val closing = makeClosingFlight(source)
            var time = 0.0
            while (!closing.update(time)) {
                // A window standing that far along its way out of the source
                val opening = makeFlight(source, closing.openness)
                assertEquals(opening.width, closing.width, 0.01f)
                assertEquals(opening.height, closing.height, 0.01f)
                assertEquals(opening.radius, closing.radius, 0.01f)
                assertEquals(opening.behind, closing.behind, 0.0001f)
                assertEquals(opening.innerPictureScale, closing.innerPictureScale, 0.0001f)
                time += FRAME
            }
        }
    }

    @Test
    fun bannersPictureFillsTheWindowsWidthAllTheWayAndShowsWholeAsItLands() {
        val flight = makeClosingFlight(BANNER)
        assertTrue(flight.isWide)
        var time = 0.0
        while (!flight.update(time)) {
            // The picture is as wide as the window, in its middle
            assertFillsWidth(flight, BANNER)
            time += FRAME
        }
        assertEquals(1f, flight.innerPictureAlpha, 0f)
        assertTrue(flight.innerPictureScale <= 1.04f)
        assertEquals(flight.innerPictureScale, flight.handOverScale, 0f)
        assertTrue(flight.handOverSpring === STORY_LANDING_SPRING)
    }

    @Test
    fun bannerFarWiderThanTallOpensAsABannerAndNotAsAPill() {
        // A banner as on a tablet, more than three times as wide as tall, its corners not round
        // at its ends as a pill's are
        val tabletBanner = window(11f, 120f, 380f, 110f, 26f, 0f)
        val flight = makeFlight(tabletBanner, 0.0)
        assertFalse(flight.isNarrow)
        assertTrue(flight.isWide)
        assertTrue(makeFlight(PILL, 0.0).isNarrow)
    }

    @Test
    fun openStartsAsThePillItselfSoTheHiddenPillHasAStandInWithoutADouble() {
        val opening = makeFlight(PILL, 0.0)
        opening.fly(1.0, STORY_OPEN_SPRING)
        // The window stands exactly on the pill, its picture at its size filling it
        assertArrayEquals(cornersOf(PILL), opening.corners, 0f)
        assertEquals(PILL.radius, opening.radius, 0.01f)
        assertEquals(1f, opening.innerPictureAlpha, 0f)
        assertEquals(1f, opening.innerPictureScale, Math.ulp(1f))
        assertEquals(1f, opening.contentAlpha, 0f)
    }

    @Test
    fun pillsCornersStayARoundCapsuleUpToTheStorysRadiusWithoutADipBothWays() {
        val opening = makeFlight(PILL, 0.0)
        opening.fly(1.0, STORY_OPEN_SPRING)
        for (flight in listOf(opening, makeClosingFlight(PILL))) {
            val direction = if (flight === opening) 1 else -1
            var radius = flight.radius
            var time = 0.0
            while (!flight.update(time)) {
                assertTrue((flight.radius - radius) * direction >= -0.01f)
                radius = flight.radius
                // A capsule while lower than twice the story's 55 dp, then the story's radius, and
                // never narrower than the pill, however far its corners lead
                if (flight.height < 110 * DENSITY) {
                    assertEquals(flight.height / 2, flight.radius, 0.01f)
                } else {
                    assertEquals(55 * DENSITY, flight.radius, 0.01f)
                }
                assertTrue(flight.width >= PILL.width - 0.01f)
                time += FRAME
            }
        }
    }

    @Test
    fun closeFitsItsFadesIntoTheFlightItForeseesFromItsFirstFrame() {
        for (source in listOf(BANNER, PILL)) {
            val flights = listOf(
                makeClosingFlight(source),
                makeSwipedFlight(source, 2500.0),
                makeDraggedSwipe(source, 200f, 0f, 1500f),
                makeDraggedSwipe(source, 500f, 0f, 3000f),
                // A shorter flight, from a tenth of the way
                makeFlight(source, 0.1).apply { fly(0.0, STORY_CLOSE_SPRING) }
            )
            for (flight in flights) {
                // The content fades out eased out from the first frame, and the story into the
                // source's picture eased in and out from halfway through that
                val landing = flight.landingTime
                val (contentLength, pictureStart, pictureLength) = fitFades(landing)
                var time = 0.0
                while (true) {
                    val isInPlace = flight.update(time)
                    assertEasedOut(time / contentLength, 1 - flight.contentAlpha)
                    assertCrossfade((time - pictureStart) / pictureLength, flight.innerPictureAlpha)
                    if (source === PILL) {
                        assertAtItsSize(flight, PILL)
                    } else {
                        assertFillsWidth(flight, source)
                    }
                    if (isInPlace) break
                    time += FRAME
                    assertTrue(time < 3)
                }
                // The window hands over as foreseen, already as the source where the flight
                // leaves the fades room, and otherwise once they end
                val end = maxOf(contentLength, pictureStart + pictureLength)
                assertEquals(maxOf(landing, end), time, FRAME / 2)
                if (landing >= 0.15) assertTrue(end <= 0.9 * landing + 1e-9)
            }
        }
    }

    @Test
    fun pillsPictureComesInOnItsColorAtItsOwnSize() {
        // As the cross-fade sets off on a close, the window is still larger than the pill
        val flight = makeClosingFlight(PILL)
        flight.update(fitFades(flight.landingTime).second)
        assertTrue(flight.width > PILL.width && flight.height > PILL.height)
        // The pill's label stays as at rest rather than growing with the window
        assertEquals(1f, flight.innerPictureScale, 0f)
    }

    @Test
    fun aWindowAtTheSourceSoonerWaitsThereUntilTheCrossfadeEnds() {
        // A close from right by the pill, the window already small: the fades set off at once,
        // and the window gets to the pill well before they end
        val flight = makeFlight(PILL, 0.01)
        flight.fly(0.0, STORY_CLOSE_SPRING)
        var time = 0.0
        var waitsSince: Double? = null
        while (!flight.update(time)) {
            val isThere = isNear(flight.corners, cornersOf(PILL), DENSITY) &&
                measureSpeeds(flight, time).all { it < 150 * DENSITY }
            if (isThere && waitsSince == null) waitsSince = time
            // Once there, it stays there
            if (waitsSince != null) assertTrue(isThere)
            time += FRAME
            assertTrue(time < 3)
        }
        // Both fades as short as they get, which end after the window gets there
        assertTrue(waitsSince != null && waitsSince < 0.1)
        assertEquals(0.11, time, FRAME)
        assertEquals(1f, flight.innerPictureAlpha, 0f)
    }

    @Test
    fun openCrossfadesTheSourcesPictureIntoTheStoryFromItsFirstFrame() {
        for (source in listOf(BANNER, PILL)) {
            val flight = makeFlight(source, 0.0)
            flight.fly(1.0, STORY_OPEN_SPRING)
            assertEquals(1f, flight.innerPictureAlpha, 0f)
            var time = 0.0
            var picture = 1f
            while (!flight.update(time)) {
                assertCrossfade(time / 0.15, 1 - flight.innerPictureAlpha)
                // The content shows all the way
                assertEquals(1f, flight.contentAlpha, 0f)
                assertTrue(flight.innerPictureAlpha <= picture)
                picture = flight.innerPictureAlpha
                time += FRAME
            }
            assertEquals(0f, flight.innerPictureAlpha, 0f)
        }
    }

    @Test
    fun aTurnBackFadesBackFromWhereTheCrossfadeStandsAtTheSamePace() {
        // A close turned into an open once its content has gone, its cross-fade under way
        val closing = makeClosingFlight(PILL)
        var time = 0.0
        while (closing.contentAlpha > 0f) {
            closing.update(time)
            time += FRAME
        }
        // Well after
        time += 2 * FRAME
        closing.update(time)
        val turned = closing.innerPictureAlpha
        assertTrue(turned > 0f && turned < 1f)
        closing.fly(1.0, STORY_OPEN_SPRING)
        assertEquals(turned, closing.innerPictureAlpha, 0f)
        time = 0.0
        var pictureGone: Double? = null
        while (closing.contentAlpha < 1f || pictureGone == null) {
            time += FRAME
            assertTrue(time < 3)
            closing.update(time)
            if (pictureGone == null && closing.innerPictureAlpha == 0f) pictureGone = time
        }
        // The content back from gone at the pace it went, and the picture back from where it
        // stood in less than its whole fade took
        val (contentLength, _, pictureLength) = fitFades(makeClosingFlight(PILL).landingTime)
        assertEquals(contentLength, time, FRAME)
        assertTrue(pictureGone!! < pictureLength - FRAME)
        // An open turned into a close before its cross-fade ends heads back at once, while the
        // window is still large
        val opening = makeFlight(PILL, 0.0)
        opening.fly(1.0, STORY_OPEN_SPRING)
        opening.update(0.1)
        val back = opening.innerPictureAlpha
        opening.fly(0.0, STORY_CLOSE_SPRING)
        opening.update(FRAME)
        assertTrue(opening.width * opening.height > 2.5f * PILL.width * PILL.height)
        assertTrue(opening.innerPictureAlpha > back)
    }

    @Test
    fun swipeCloseFliesSoonerTheFasterTheFingerLetGo() {
        assertEquals(0.42, makeSwipeCloseSpring(0.0).response, 1e-9)
        assertEquals(0.26, makeSwipeCloseSpring(2000.0).response, 1e-9)
        assertEquals(0.26, makeSwipeCloseSpring(5000.0).response, 1e-9)
        val between = makeSwipeCloseSpring(1000.0).response
        assertTrue(between < 0.42 && between > 0.26)
        for (source in listOf(BANNER, PILL)) {
            val slow = makeSwipedFlight(source, 300.0)
            val fast = makeSwipedFlight(source, 2500.0)
            assertTrue(flyUntilInPlace(fast) < flyUntilInPlace(slow))
        }
    }

    @Test
    fun slowSwipeLandsAtItsSizeAndAFlickCarriesTheSourceOnShrinkingEvenly() {
        // A flick shrinks a small card's window evenly to 75 % over the last quarter of the way
        val square = window(171f, 120f, 60f, 60f, 14f, 0f)
        val squareFlick = makeSwipedFlight(square, 2500.0)
        flyUntilInPlace(squareFlick)
        assertTrue(squareFlick.handOverScale in 0.75f..0.78f)
        // A slow swipe lands a card at 100–102 %, and a pill at its size, with nothing to carry on
        val slowBanner = makeSwipedFlight(BANNER, 300.0)
        flyUntilInPlace(slowBanner)
        assertTrue(slowBanner.handOverScale in 1f..1.02f)
        assertTrue(slowBanner.handOverScaleVelocity <= 0f)
        assertTrue(slowBanner.handOverSpring === STORY_LANDING_SPRING)
        val slowPill = makeSwipedFlight(PILL, 300.0)
        flyUntilInPlace(slowPill)
        assertTrue(slowPill.handOverScale in 1f..1.02f)
        assertTrue(slowPill.handOverScaleVelocity <= 0f)
        assertTrue(slowPill.handOverSpring === STORY_LANDING_SPRING)
        // A flick shrinks the banner's window evenly to only 94 % over the last quarter of the way,
        // keeping its shape, and the banner springs back from there
        val flick = makeSwipedFlight(BANNER, 2500.0)
        var time = 0.0
        while (!flick.update(time)) {
            val still = makeFlight(BANNER, flick.openness)
            assertEquals(still.height / still.width, flick.height / flick.width, 0.0001f)
            assertTrue(flick.width <= still.width + 0.01f)
            if (flick.openness >= 0.25) assertEquals(still.width, flick.width, 0.01f)
            time += FRAME
        }
        assertTrue(flick.handOverScale in 0.94f..0.96f)
        assertTrue(flick.handOverSpring === STORY_FLICK_LANDING_SPRING)
        // A flick shrinks the pill's window the same way to 88 %, keeping its shape, and
        // the pill goes on from there as fast as the window shrinks, then springs back
        val pillFlick = makeSwipedFlight(PILL, 2500.0)
        val landing = flyUntilInPlace(pillFlick)
        assertTrue(pillFlick.handOverScale in 0.88f..0.9f)
        val still = makeFlight(PILL, pillFlick.openness)
        assertEquals(still.width / still.height, pillFlick.width / pillFlick.height, 0.0001f)
        val spring = pillFlick.handOverSpring
        assertTrue(spring === STORY_FLICK_LANDING_SPRING)
        val velocity = pillFlick.handOverScaleVelocity.toDouble()
        pillFlick.update(landing - SPEED_INTERVAL)
        val earlierWidth = pillFlick.width
        pillFlick.update(landing)
        val shrinking = (pillFlick.width - earlierWidth) / PILL.width / SPEED_INTERVAL
        assertTrue(velocity < 0)
        assertEquals(shrinking, velocity, abs(shrinking) * 0.05)
        val step = 1e-6
        assertEquals(velocity, spring.offset(step, 0.0, velocity) / step, 1e-3)
    }

    @Test
    fun sidewaysSpeedBendsTheCentresPathOutToItsSideAndBackIntoTheSource() {
        for (source in listOf(BANNER, PILL)) {
            // Let go 200 dp down the screen, heading down, straight or aside: how far the centre
            // strays to the right of the straight way to the source as it heads there
            val straight = followCenter(makeDraggedSwipe(source, 200f, 0f, 1500f), source)
            val right = followCenter(makeDraggedSwipe(source, 200f, 2000f, 1500f), source)
            val left = followCenter(makeDraggedSwipe(source, 200f, -2000f, 1500f), source)
            assertTrue(straight.all { abs(it) < DENSITY })
            // Out to the side the finger headed, the same either way, then back onto the source
            assertTrue(right.maxOf { it } > 30 * DENSITY && right.minOf { it } > -DENSITY)
            assertTrue(left.minOf { it } < -30 * DENSITY && left.maxOf { it } < DENSITY)
            assertEquals(right.maxOf { it }, -left.minOf { it }, DENSITY)
        }
    }

    @Test
    fun aFlickAwayFromTheSourceSwingsTheWindowOutAndBackWhileItOnlyShrinks() {
        // Let go 60 dp down the screen, below the pill, heading further down
        val flight = makeDraggedSwipe(PILL, 60f, 0f, 1500f)
        val center = centerOf(flight.corners)
        val start = hypot(center[0] - PILL.centerX, center[1] - PILL.centerY)
        var farthest = start
        var width = flight.width
        var time = 0.0
        while (!flight.update(time)) {
            centerOf(flight.corners).copyInto(center)
            farthest = maxOf(farthest, hypot(center[0] - PILL.centerX, center[1] - PILL.centerY))
            assertTrue(flight.width <= width + 0.01f)
            width = flight.width
            time += FRAME
            assertTrue(time < 3)
        }
        assertTrue(farthest > start + 20 * DENSITY)
        val place = floatArrayOf(PILL.centerX, PILL.centerY)
        assertTrue(isNear(centerOf(flight.corners), place, DENSITY))
    }

    @Test
    fun aSwipedWindowStaysOnTheScreenAndADraggedOneAboveItsBottom() {
        for (source in listOf(BANNER, PILL)) {
            for (distance in listOf(30f, 200f, 500f)) {
                for (sideways in listOf(-4000f, 4000f)) {
                    val flight = makeDraggedSwipe(source, distance, sideways, 2500f)
                    var time = 0.0
                    while (!flight.update(time)) {
                        assertTrue(isOnScreen(flight.corners, 0f))
                        time += FRAME
                    }
                }
            }
        }
        // Taken anywhere and moved anywhere, the window stays whole on the screen, and once shrunk
        // 16 dp above its bottom
        val corners = FloatArray(8)
        for (downX in listOf(20f, 201f, 380f)) {
            for (downY in listOf(60f, 437f, 800f)) {
                val drag = makeDrag(downX, downY)
                for (dx in -600..600 step 50) {
                    for (dy in 0..2000 step 50) {
                        val window = drag.measure(dx * DENSITY, dy * DENSITY)
                        cornersOf(window).copyInto(corners)
                        assertTrue(isOnScreen(corners, if (dy >= 437) 16 * DENSITY else 0f))
                    }
                }
            }
        }
    }

    @Test
    fun aDraggedWindowFollowsTheFingerAcrossOneToOneAndStays16DpFromTheSides() {
        // Taken at the screen's middle, the window shrinks around the finger as it goes down
        val drag = makeDrag(SCREEN.centerX / DENSITY, 437f)
        val down = drag.measure(0f, 100 * DENSITY)
        assertEquals(SCREEN.centerX, down.centerX, 0.01f)
        assertEquals(537 * DENSITY, down.centerY, 0.01f)
        assertTrue(down.width < SCREEN.width)
        // Across, as far as the finger goes while the screen leaves room, as on iOS
        val low = drag.measure(0f, 400 * DENSITY)
        val aside = drag.measure(10 * DENSITY, 400 * DENSITY)
        assertEquals(low.left + 10 * DENSITY, aside.left, 0.01f)
        assertEquals(low.top, aside.top, 0f)
        assertEquals(low.width, aside.width, 0f)
        // Near a side it slows, the finger moving on ahead of it, and stays 16 dp from it
        for (sign in listOf(-1f, 1f)) {
            val far = drag.measure(sign * 150 * DENSITY, 400 * DENSITY)
            val farther = drag.measure(sign * 300 * DENSITY, 400 * DENSITY)
            fun gap(window: StoryWindow) =
                if (sign < 0) window.left else SCREEN.width - window.left - window.width
            assertTrue(gap(farther) < gap(far) && gap(farther) > 16 * DENSITY)
            // With less room, the margin is half the space on that side.
            val near = drag.measure(sign * 300 * DENSITY, 50 * DENSITY)
            val halfRoom = (SCREEN.width - near.width) / 4
            assertTrue(halfRoom < 16 * DENSITY)
            assertEquals(halfRoom, gap(near), 0.01f)
        }
    }

    @Test
    fun closeAfterADragStartsExactlyFromTheWindowTheFingerLeft() {
        // A window dragged 200 dp down to 84 %, its corners leading the finger
        val dragged = window(32f, 268f, 338f, 734f, 24f, 0.6f)
        val deviations = floatArrayOf(-3f, -6f, 3f, -6f, 5f, 9f, -5f, 9f).map { it * DENSITY }
        for (source in listOf(BANNER, PILL)) {
            val flight = StoryFlight(
                source,
                dragged,
                SCREEN.width,
                SCREEN.height,
                DENSITY,
                1.0,
                deviations.toFloatArray()
            )
            flight.fly(0.0, makeSwipeCloseSpring(1500.0), DoubleArray(4) { -4.0 }, 0.5)
            flight.update(0.0)
            val left = cornersOf(dragged).mapIndexed { index, corner ->
                corner + deviations[index]
            }
            assertArrayEquals(left.toFloatArray(), flight.corners, DENSITY)
            assertEquals(dragged.width, flight.width, DENSITY)
            assertEquals(dragged.height, flight.height, DENSITY)
            assertEquals(dragged.radius, flight.radius, DENSITY)
            assertEquals(0.6f, flight.behind, 0.0001f)
            assertEquals(0f, flight.innerPictureAlpha, 0f)
            assertEquals(1f, flight.contentAlpha, 0f)
        }
    }

    @Test
    fun storyFillsTheWindowFromItsTopWithNoBarsAtItsSides() {
        val placement = FloatArray(3)
        // Pill, banner and square windows, wider than the screen's proportions: the story fills
        // the window's width and its top, and its bottom is cut off
        for ((width, height) in listOf(190f to 30f, 370f to 270f, 200f to 200f)) {
            fillWindow(width, height, SCREEN.width, SCREEN.height, true, placement)
            val (scale, left, top) = placement
            assertEquals(0f, left, 0.001f)
            assertEquals(width, left + SCREEN.width * scale, 0.001f)
            assertEquals(0f, top, 0f)
            assertTrue(top + SCREEN.height * scale > height)
        }
        // Taller than the screen's proportions: it fills the height and loses its sides evenly
        fillWindow(100f, 400f, SCREEN.width, SCREEN.height, true, placement)
        val (scale, left, top) = placement
        assertEquals(0f, top, 0f)
        assertEquals(400f, SCREEN.height * scale, 0.001f)
        assertTrue(left < 0)
        assertEquals(100f - left, left + SCREEN.width * scale, 0.001f)
    }

    @Test
    fun windowsContentIsDrawnInItsPerspectiveOntoItsCorners() {
        val values = FloatArray(9)
        val placement = FloatArray(3)
        // The banner's window tapered by its corners' lead, a third of the way into a close
        val flight = makeClosingFlight(BANNER)
        flight.update(0.12)
        val corners = flight.corners
        assertTrue(abs((corners[2] - corners[0]) - (corners[4] - corners[6])) > DENSITY)
        mapRectToQuad(flight.width, flight.height, corners, values)
        // The window's rectangle's corners land on the window's corners
        val rectangle = floatArrayOf(
            0f,
            0f,
            flight.width,
            0f,
            flight.width,
            flight.height,
            0f,
            flight.height
        )
        for (corner in 0 until 4) {
            val point = mapPoint(values, rectangle[2 * corner], rectangle[2 * corner + 1])
            assertEquals(corners[2 * corner], point[0], 0.01f)
            assertEquals(corners[2 * corner + 1], point[1], 0.01f)
        }
        // In perspective: its middle lands where the window's diagonals cross, not on the
        // corners' average
        val middle = mapPoint(values, flight.width / 2, flight.height / 2)
        val crossing = crossDiagonals(corners)
        assertEquals(crossing[0], middle[0], 0.01f)
        assertEquals(crossing[1], middle[1], 0.01f)
        // The story's top corners, as it fills the window from its top, land on the window's
        fillWindow(flight.width, flight.height, SCREEN.width, SCREEN.height, true, placement)
        val (scale, left, top) = placement
        val topLeft = mapPoint(values, left, top)
        val topRight = mapPoint(values, left + SCREEN.width * scale, top)
        assertArrayEquals(floatArrayOf(corners[0], corners[1]), topLeft, 0.01f)
        assertArrayEquals(floatArrayOf(corners[2], corners[3]), topRight, 0.01f)
        // A window standing as a rectangle only scales and moves what it shows
        mapRectToQuad(100f, 50f, cornersOf(BANNER), values)
        assertArrayEquals(
            floatArrayOf(
                BANNER.width / 100, 0f, BANNER.left, 0f, BANNER.height / 50, BANNER.top,
                0f, 0f, 1f
            ),
            values,
            0.0001f
        )
    }

    @Test
    fun firstFrameMovesTheClockByNothingAndALateOneByAThirtiethOfASecond() {
        val clock = StoryFrameClock()
        val start = 50_000_000_000L
        val frame = 1_000_000_000L / 60
        assertEquals(0.0, clock.step(start), 0.0)
        assertEquals(1.0 / 60, clock.step(start + frame), 1e-8)
        // 300 ms late
        assertEquals(1.0 / 60 + 1.0 / 30, clock.step(start + frame + 300_000_000L), 1e-8)
        assertEquals(2.0 / 60 + 1.0 / 30, clock.step(start + 2 * frame + 300_000_000L), 1e-8)
    }

    // Taken at ([downX], [downY]) dp
    @Test
    fun bannersWindowMovesEachEdgeOnlyTowardWhereItEnds() {
        // Out of the banner, back into it from the open screen and from where a slow drag left
        // the window: the window never grows on its way into the banner or shrinks on its way out
        val flights = listOf(
            SCREEN to makeFlight(BANNER, 0.0).apply { fly(1.0, STORY_OPEN_SPRING) },
            BANNER to makeClosingFlight(BANNER),
            BANNER to makeDraggedSwipe(BANNER, 200f, 0f, 300f)
        )
        for ((end, flight) in flights) {
            val goal = floatArrayOf(end.left, end.top, end.left + end.width, end.top + end.height)
            var previous: FloatArray? = null
            var time = 0.0
            while (true) {
                val isInPlace = flight.update(time)
                val edges = edgesOf(flight.corners)
                previous?.let { before ->
                    for (side in 0 until 4) {
                        assertTrue(
                            "Edge $side at $time s: ${before[side]} → ${edges[side]}, toward ${goal[side]}",
                            abs(edges[side] - goal[side]) <=
                                abs(before[side] - goal[side]) + DENSITY
                        )
                    }
                }
                previous = edges
                if (isInPlace) break
                time += FRAME
                assertTrue(time < 3)
            }
        }
    }

    private fun makeDrag(downX: Float, downY: Float) = StoryDrag(
        SCREEN.width,
        SCREEN.height,
        DENSITY,
        40 * DENSITY,
        downX * DENSITY,
        downY * DENSITY
    )

    // Taken at the screen's middle, dragged [distance] dp down and let go at [velocityX] and
    // [velocityY] dp a second, toward the source as fast as the centre heads there
    private fun makeDraggedSwipe(
        source: StoryWindow,
        distance: Float,
        velocityX: Float,
        velocityY: Float
    ): StoryFlight {
        val drag = makeDrag(SCREEN.centerX / DENSITY, SCREEN.centerY / DENSITY)
        val dragged = drag.measure(0f, distance * DENSITY)
        // The finger moves there over 10 frames, the window's corners flowing after it
        val flow = StoryDragFlow(cornersOf(SCREEN), DENSITY)
        for (frame in 1..10) {
            val down = distance * DENSITY * frame / 10
            flow.follow(cornersOf(drag.measure(0f, down)), SCREEN.centerX, SCREEN.centerY + down)
            flow.step(FRAME)
        }
        val deviations = FloatArray(8) { flow.corners[it] - cornersOf(dragged)[it] }
        val flight = StoryFlight(
            source,
            dragged,
            SCREEN.width,
            SCREEN.height,
            DENSITY,
            1.0,
            deviations
        )
        val wayX = source.centerX - dragged.centerX
        val wayY = source.centerY - dragged.centerY
        val length = hypot(wayX, wayY)
        val toward = (velocityX * wayX + velocityY * wayY) * DENSITY / length
        val speed = maxOf(0f, toward / DENSITY, velocityY).toDouble()
        flight.fly(
            0.0,
            makeSwipeCloseSpring(speed),
            DoubleArray(4) { -maxOf(0f, toward / length).toDouble() },
            measureFlick(speed).toDouble(),
            floatArrayOf(velocityX * DENSITY, velocityY * DENSITY)
        )
        return flight
    }

    // A window standing [openness] along its way out of [source] onto the screen
    private fun makeFlight(source: StoryWindow, openness: Double) =
        StoryFlight(source, SCREEN, SCREEN.width, SCREEN.height, DENSITY, openness)

    private fun makeClosingFlight(source: StoryWindow) = makeFlight(source, 1.0).apply {
        fly(0.0, STORY_CLOSE_SPRING)
    }

    // Let go at [speed] dp a second straight toward the source, a quarter of the way a second
    // for each 500 dp a second, and [sideways] dp a second to the right
    private fun makeSwipedFlight(source: StoryWindow, speed: Double, sideways: Double = 0.0) =
        makeFlight(source, 1.0).apply {
            val way = speed / 2000
            val flick = measureFlick(speed).toDouble()
            val center = floatArrayOf(
                ((source.centerX - SCREEN.centerX) * way + sideways * DENSITY).toFloat(),
                ((source.centerY - SCREEN.centerY) * way).toFloat()
            )
            fly(0.0, makeSwipeCloseSpring(speed), DoubleArray(4) { -way }, flick, center)
        }

    private fun flyUntilInPlace(flight: StoryFlight): Double {
        var time = 0.0
        while (!flight.update(time)) {
            time += FRAME
            assertTrue(time < 3)
        }
        return time
    }

    // How fast each corner moves at [time], in pixels per second, leaving the flight there
    private fun measureSpeeds(flight: StoryFlight, time: Double): List<Float> {
        flight.update(time - SPEED_INTERVAL)
        val before = flight.corners.copyOf()
        flight.update(time)
        return (0 until 4).map { corner ->
            val dx = flight.corners[2 * corner] - before[2 * corner]
            val dy = flight.corners[2 * corner + 1] - before[2 * corner + 1]
            (hypot(dx, dy) / SPEED_INTERVAL).toFloat()
        }
    }

    // How far the window's centre strays to the right of the straight way from where it starts
    // to [source]'s centre, frame by frame until it is in place
    private fun followCenter(flight: StoryFlight, source: StoryWindow): List<Float> {
        val startX = centerOf(flight.corners)[0]
        val startY = centerOf(flight.corners)[1]
        val wayX = source.centerX - startX
        val wayY = source.centerY - startY
        val length = hypot(wayX, wayY)
        val strays = mutableListOf<Float>()
        var time = 0.0
        while (!flight.update(time)) {
            val center = centerOf(flight.corners)
            // Right of the way as the window heads along it, on a screen whose y grows down
            strays += ((center[0] - startX) * -wayY + (center[1] - startY) * wayX) / length
            time += FRAME
            assertTrue(time < 3)
        }
        // Where the window hands over, within 3 dp of the banner and 1 dp of the pill
        val place = floatArrayOf(source.centerX, source.centerY)
        val distance = if (source === PILL) DENSITY else 3 * DENSITY
        assertTrue(isNear(centerOf(flight.corners), place, distance))
        return strays
    }

    // The closing fades fitted into a flight of [landing] seconds, as the rules give them: the
    // content's length, from the first frame, then the cross-fade's start and length
    private fun fitFades(landing: Double): Triple<Double, Double, Double> {
        val content = (0.5 * landing).coerceIn(0.06, 0.12)
        var crossfade = (0.6 * landing).coerceIn(0.08, 0.15)
        if (content / 2 + crossfade > 0.9 * landing) {
            crossfade = maxOf(0.08, 0.9 * landing - content / 2)
        }
        return Triple(content, content / 2, crossfade)
    }

    // How much [gone] has gone [share] of the way through a fade eased out: none before it, all
    // after it, and faster than evenly on the way
    private fun assertEasedOut(share: Double, gone: Float) {
        when {
            share <= 0 -> assertEquals(0f, gone, 0f)
            share >= 1 -> assertEquals(1f, gone, 0f)
            else -> assertTrue(gone > share && gone <= 1f)
        }
    }

    // How much [shown] has come in [share] of the way through a cross-fade: none before it, all
    // after it, and eased in and out on the way, slower than evenly at first and at last
    private fun assertCrossfade(share: Double, shown: Float) {
        when {
            share <= 0 -> assertEquals(0f, shown, 0f)

            share >= 1 -> assertEquals(1f, shown, 0f)

            else -> {
                assertTrue(shown > 0f && shown <= 1f)
                if (share < 0.2) assertTrue(shown < share)
                if (share > 0.8) assertTrue(shown > share)
                if (share < 0.9) assertTrue(shown < 1f)
            }
        }
    }

    // The source's picture at its own size, scaled evenly smaller only as much as fits a window
    // smaller than it
    private fun assertAtItsSize(flight: StoryFlight, source: StoryWindow) {
        val roomWidth = flight.width - source.width * flight.innerPictureScale
        val roomHeight = flight.height - source.height * flight.innerPictureScale
        assertTrue(roomWidth >= -0.01f && roomHeight >= -0.01f)
        assertTrue(flight.innerPictureScale <= 1f)
        assertTrue(flight.innerPictureScale == 1f || minOf(roomWidth, roomHeight) <= 0.01f)
    }

    // A wide source's picture scaled evenly as wide as the window
    private fun assertFillsWidth(flight: StoryFlight, source: StoryWindow) {
        assertEquals(flight.width, source.width * flight.innerPictureScale, 0.01f)
    }

    // The source's picture scaled evenly as little as fills the window
    private fun assertFills(flight: StoryFlight, source: StoryWindow) {
        val overWidth = source.width * flight.innerPictureScale - flight.width
        val overHeight = source.height * flight.innerPictureScale - flight.height
        assertTrue(overWidth >= -0.01f && overHeight >= -0.01f)
        assertTrue(minOf(overWidth, overHeight) <= 0.01f)
    }

    // Where [values], as `Matrix.setValues` takes them, take the point
    private fun mapPoint(values: FloatArray, x: Float, y: Float): FloatArray {
        val w = values[6] * x + values[7] * y + values[8]
        return floatArrayOf(
            (values[0] * x + values[1] * y + values[2]) / w,
            (values[3] * x + values[4] * y + values[5]) / w
        )
    }

    // Where the quad's diagonals, top left to bottom right and top right to bottom left, cross
    private fun crossDiagonals(corners: FloatArray): FloatArray {
        val (ax, ay) = corners[0] to corners[1]
        val (bx, by) = corners[4] - ax to corners[5] - ay
        val (cx, cy) = corners[2] to corners[3]
        val (dx, dy) = corners[6] - cx to corners[7] - cy
        val along = ((cx - ax) * dy - (cy - ay) * dx) / (bx * dy - by * dx)
        return floatArrayOf(ax + bx * along, ay + by * along)
    }

    // The left, top, right and bottom of the box around [corners]
    private fun edgesOf(corners: FloatArray) = floatArrayOf(
        minOf(corners[0], corners[2], corners[4], corners[6]),
        minOf(corners[1], corners[3], corners[5], corners[7]),
        maxOf(corners[0], corners[2], corners[4], corners[6]),
        maxOf(corners[1], corners[3], corners[5], corners[7])
    )

    private fun centerOf(corners: FloatArray) = floatArrayOf(
        (corners[0] + corners[2] + corners[4] + corners[6]) / 4,
        (corners[1] + corners[3] + corners[5] + corners[7]) / 4
    )

    // Whether all [corners] stand on the screen, [bottomInset] above its bottom
    private fun isOnScreen(corners: FloatArray, bottomInset: Float) = (0 until 4).all {
        corners[2 * it] in -0.5f..SCREEN.width + 0.5f &&
            corners[2 * it + 1] in -0.5f..SCREEN.height - bottomInset + 0.5f
    }

    private fun isNear(corners: FloatArray, place: FloatArray, distance: Float) =
        corners.indices.all { abs(corners[it] - place[it]) < distance }

    private fun cornersOf(window: StoryWindow): FloatArray {
        val right = window.left + window.width
        val bottom = window.top + window.height
        return floatArrayOf(
            window.left,
            window.top,
            right,
            window.top,
            right,
            bottom,
            window.left,
            bottom
        )
    }

    private companion object {
        // Pixels per dp: the windows below are in dp, as the iOS checks measure them in points
        const val DENSITY = 2f
        const val FRAME = 1.0 / 120
        const val SPEED_INTERVAL = 0.0001

        val SCREEN = window(0f, 0f, 402f, 874f, 55f, 1f)
        val BANNER = window(16f, 120f, 370f, 270f, 26f, 0f)
        val PILL = window(106f, 420f, 190f, 30f, 15f, 0f)

        fun window(
            left: Float,
            top: Float,
            width: Float,
            height: Float,
            radius: Float,
            behind: Float
        ) = StoryWindow(
            left * DENSITY,
            top * DENSITY,
            width * DENSITY,
            height * DENSITY,
            radius * DENSITY,
            behind
        )
    }
}
