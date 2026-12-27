package io.mywallet.app_air.uiagent.viewControllers.agent

import io.mywallet.app_air.walletcore.moshi.agentV2.AgentV2EntryPoint

data class AgentHint(
    val id: String,
    val title: String,
    val subtitle: String,
    val prompt: String,
    val catalogVersion: String? = null
) {
    val isSupportRequest: Boolean
        get() = id == AGENT_SUPPORT_HINT_ID

    private val isSnowRequest: Boolean
        get() = id == AGENT_SNOW_HINT_ID

    /** Where the hint's question comes from; the server doesn't know Let it snow, which goes as a typed question */
    val entryPoint: AgentV2EntryPoint
        get() = if (isSnowRequest) {
            AgentV2EntryPoint()
        } else {
            AgentV2EntryPoint(
                kind = "emptyState",
                surface = "agentTab",
                hintId = id,
                catalogVersion = catalogVersion
            )
        }
}
