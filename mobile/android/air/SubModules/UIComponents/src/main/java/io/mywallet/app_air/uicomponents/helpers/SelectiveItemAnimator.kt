package io.mywallet.app_air.uicomponents.helpers

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import androidx.recyclerview.widget.DefaultItemAnimator
import androidx.recyclerview.widget.RecyclerView
import io.mywallet.app_air.uicomponents.AnimationConstants

class SelectiveItemAnimator : DefaultItemAnimator() {

    var enableAdd: Boolean = false
    var enableRemove: Boolean = false
    var enableMove: Boolean = false
    var enableChange: Boolean = false

    /**
     * Added rows fade in along with the moves and removals, rather than once they are over, so a layout that adds rows
     * as it moves the others shows no empty frame meanwhile
     */
    var addsWithMoves: Boolean = false

    private val runningAdditions = mutableListOf<RecyclerView.ViewHolder>()

    fun setAll(enabled: Boolean) {
        enableAdd = enabled
        enableRemove = enabled
        enableMove = enabled
        enableChange = enabled
    }

    init {
        supportsChangeAnimations = false
        changeDuration = 0
        addDuration = AnimationConstants.SUPER_QUICK_ANIMATION
        removeDuration = AnimationConstants.SUPER_QUICK_ANIMATION
        moveDuration = AnimationConstants.VERY_VERY_QUICK_ANIMATION
    }

    // Items of a screen that is not shown yet, or is being revealed, take their final state at once.
    private fun isSuspended(holder: RecyclerView.ViewHolder) =
        AnimationSuspension.covers(holder.itemView)

    override fun animateAdd(holder: RecyclerView.ViewHolder): Boolean {
        if (!enableAdd || isSuspended(holder)) {
            dispatchAddFinished(holder)
            return false
        }
        if (!addsWithMoves) return super.animateAdd(holder)
        val view = holder.itemView
        view.animate().cancel()
        view.alpha = 0f
        runningAdditions += holder
        dispatchAddStarting(holder)
        view.animate()
            .alpha(1f)
            .setDuration(addDuration)
            .setListener(object : AnimatorListenerAdapter() {
                override fun onAnimationCancel(animation: Animator) {
                    view.alpha = 1f
                }

                override fun onAnimationEnd(animation: Animator) {
                    view.animate().setListener(null)
                    if (!runningAdditions.remove(holder)) return
                    dispatchAddFinished(holder)
                    if (!isRunning()) dispatchAnimationsFinished()
                }
            })
            .start()
        return false
    }

    override fun endAnimation(item: RecyclerView.ViewHolder) {
        if (item in runningAdditions) item.itemView.animate().cancel()
        super.endAnimation(item)
    }

    override fun endAnimations() {
        runningAdditions.toList().forEach { it.itemView.animate().cancel() }
        super.endAnimations()
    }

    override fun isRunning(): Boolean = super.isRunning() || runningAdditions.isNotEmpty()

    override fun animateRemove(holder: RecyclerView.ViewHolder): Boolean {
        if (!enableRemove || isSuspended(holder)) {
            dispatchRemoveFinished(holder)
            return false
        }
        return super.animateRemove(holder)
    }

    override fun animateMove(
        holder: RecyclerView.ViewHolder,
        fromX: Int,
        fromY: Int,
        toX: Int,
        toY: Int
    ): Boolean {
        if (!enableMove || isSuspended(holder)) {
            dispatchMoveFinished(holder)
            return false
        }
        return super.animateMove(holder, fromX, fromY, toX, toY)
    }

    override fun animateChange(
        oldHolder: RecyclerView.ViewHolder,
        newHolder: RecyclerView.ViewHolder?,
        fromX: Int,
        fromY: Int,
        toX: Int,
        toY: Int
    ): Boolean {
        if (!enableChange || isSuspended(oldHolder)) {
            dispatchChangeFinished(oldHolder, true)
            if (newHolder != null) {
                dispatchChangeFinished(newHolder, false)
            }
            return false
        }
        return super.animateChange(oldHolder, newHolder, fromX, fromY, toX, toY)
    }

    inline fun with(
        recyclerView: RecyclerView,
        add: Boolean = enableAdd,
        remove: Boolean = enableRemove,
        move: Boolean = enableMove,
        change: Boolean = enableChange,
        block: () -> Unit
    ) {
        val prevAdd = enableAdd
        val prevRemove = enableRemove
        val prevMove = enableMove
        val prevChange = enableChange

        enableAdd = add
        enableRemove = remove
        enableMove = move
        enableChange = change

        block()

        recyclerView.post {
            isRunning {
                enableAdd = prevAdd
                enableRemove = prevRemove
                enableMove = prevMove
                enableChange = prevChange
            }
        }
    }
}
