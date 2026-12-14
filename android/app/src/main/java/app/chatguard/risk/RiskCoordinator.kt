package app.chatguard.risk

import android.content.Context
import app.chatguard.Notifications
import app.chatguard.data.AnalyzeApi
import app.chatguard.data.ChatLine
import app.chatguard.data.EvidenceStore
import app.chatguard.data.Prefs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Decides what happens with an analyzed conversation:
 *  - level 0-1  -> add to the daily digest, no interruption
 *  - level 2-3  -> store evidence, show the child a full-screen warning with a countdown,
 *                  then alert the parent with the evidence.
 *
 * The parent alert is created immediately (so nothing is lost if the child dismisses the
 * screen); the warning gives the child a heads-up and a chance to block the sender first.
 */
class RiskCoordinator(
    private val appContext: Context,
    private val warningCountdownSec: Int = 5,
    private val api: AnalyzeApi = AnalyzeApi(),
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val prefs = Prefs(appContext)
    private val store = EvidenceStore(appContext)

    fun submit(platform: String, conversation: String, lines: List<ChatLine>) {
        if (lines.isEmpty()) return
        scope.launch {
            val result = try {
                api.analyze(prefs.childName, platform, lines)
            } catch (e: Exception) {
                android.util.Log.w("ChatGuard", "analyze failed: ${e.message}")
                return@launch
            }

            if (result.action == "summarize") {
                store.addToDigest(result)
                return@launch
            }

            // Alert path (level 2-3).
            val alert = store.addAlert(conversation, result, lines, childChoice = "pending")
            Notifications.showChildWarning(appContext, alert.id, conversation, warningCountdownSec)
            Notifications.showParentAlert(appContext, alert)
        }
    }
}
