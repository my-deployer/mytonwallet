package io.mywallet.app_air.uiagent.agentV2

/** While the field shows a recording, the draft under it doesn't change */
internal fun AgentDictationState.filterDraftEdit(
    original: CharSequence,
    start: Int,
    end: Int
): CharSequence? = if (isActive) original.subSequence(start, end) else null

/** The finger holds the microphone, so the field takes no typing; a hands-free recording takes what the user types */
internal val AgentDictationState.isHeld: Boolean
    get() = !locked &&
        (phase == AgentDictationPhase.PRESSING || phase == AgentDictationPhase.RECORDING)
