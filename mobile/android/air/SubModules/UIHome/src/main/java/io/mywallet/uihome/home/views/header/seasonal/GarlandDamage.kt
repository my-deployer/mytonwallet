package io.mywallet.uihome.home.views.header.seasonal

import kotlin.random.Random

/**
 * The wear of the garland from bulbs pulled until they slip away: after a few such snaps it sparks, after a few more
 * its wire breaks and it goes dark, and a few snaps after each break the wire tears again. One state for the garlands
 * of every card, kept in memory only, so a restart mends the garland and draws new thresholds.
 */
class GarlandDamage private constructor() {
    companion object {
        private const val SPARK_AT_MIN = 3
        private const val SPARK_AT_MAX = 15
        private const val BREAK_AT_MIN = 5
        private const val BREAK_AT_MAX = 25

        // Two snaps at least lie between the first sparks and the break
        private const val BREAK_AFTER_SPARK = 3

        // After each break the wire tears again this many snaps later
        private const val TEAR_AGAIN_MIN = 2
        private const val TEAR_AGAIN_MAX = 5

        // A shower of sparks comes from the socket of a pulled bulb this often, and from any bulb's otherwise
        private const val SPARK_AT_PULLED = 0.9f

        val shared = GarlandDamage()
    }

    /** The snap from which the garland sparks */
    val sparkAt = Random.nextInt(SPARK_AT_MIN, SPARK_AT_MAX + 1)

    /** The snap that breaks the wire first */
    val breakAt = Random.nextInt(maxOf(BREAK_AT_MIN, sparkAt + BREAK_AFTER_SPARK), BREAK_AT_MAX + 1)

    var snapCount = 0
        private set

    /** The snap that tears the wire next */
    var nextBreakAt = breakAt
        private set

    private val pulled = mutableListOf<Int>()

    /** The bulbs pulled until they snapped away at least once */
    val pulledBulbs: List<Int> get() = pulled

    private val breaks = mutableListOf<Int>()

    /** The torn links of the wire in the order they tore, each between rope nodes `link` and `link + 1` */
    val breakLinks: List<Int> get() = breaks

    val isBroken: Boolean get() = breaks.isNotEmpty()

    val isSparking: Boolean get() = !isBroken && snapCount >= sparkAt

    /** Counts a snap of the pulled bulb and tells whether it tears the wire */
    fun recordSnap(bulb: Int): Boolean {
        snapCount++
        if (bulb !in pulled) pulled.add(bulb)
        return snapCount >= nextBreakAt
    }

    fun addBreak(link: Int) {
        if (link in breaks) return
        breaks.add(link)
        nextBreakAt = snapCount + Random.nextInt(TEAR_AGAIN_MIN, TEAR_AGAIN_MAX + 1)
    }

    /** The bulb whose socket throws the next shower of sparks: mostly one of the pulled bulbs, each as likely */
    fun nextSparkBulb(): Int = if (pulled.isNotEmpty() && Random.nextFloat() < SPARK_AT_PULLED) {
        pulled[Random.nextInt(pulled.size)]
    } else {
        Random.nextInt(GarlandSimulation.BULB_COUNT)
    }
}
