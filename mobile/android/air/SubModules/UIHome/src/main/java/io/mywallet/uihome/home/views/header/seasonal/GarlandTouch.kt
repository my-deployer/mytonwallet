package io.mywallet.uihome.home.views.header.seasonal

/**
 * The touch that began on the garland of a card, known by its down time. The card carousel and
 * the tabs of Home ask it before they take a drag over, so that a swipe along the bulbs never
 * pages the cards or the tabs, whichever of them would otherwise win the touch. A touch that the
 * card never got to end leaves nothing behind, since the next one has another down time.
 */
internal object GarlandTouch {
    private var downTime: Long? = null

    /** Whether the touch that went down at [downTime] belongs to the garland */
    fun owns(downTime: Long): Boolean = this.downTime == downTime

    fun begin(downTime: Long) {
        this.downTime = downTime
    }

    fun end() {
        downTime = null
    }
}
