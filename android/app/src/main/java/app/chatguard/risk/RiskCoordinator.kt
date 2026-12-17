package app.chatguard.risk

import android.content.Context
import app.chatguard.Notifications
import app.chatguard.data.ChatLine
import app.chatguard.data.EvidenceStore
import app.chatguard.data.Prefs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Two-tier risk handling for a freshly captured conversation window:
 *
 *  Tier 1 — [PreFilter] runs on-device, instantly, with no network. If it sees a clear red flag
 *           (level >= 2) it stores a preliminary alert and warns the child right away, so the
 *           child is protected even when offline or while the cloud call is still in flight.
 *
 *  Tier 2 — [CloudAnalyzeWorker] is enqueued via WorkManager. It runs when the network is up,
 *           retries on failure, and is the authoritative result: it notifies the parent, upgrades
 *           or clears the preliminary alert, and adds low-risk conversations to the digest.
 *
 * The child warning gives a heads-up and a chance to block the sender first; the parent is alerted
 * only once the cloud confirms, which keeps false positives from the keyword tier out of their inbox.
 */
class RiskCoordinator(
    private val appContext: Context,
    private val warningCountdownSec: Int = 5,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val prefs = Prefs(appContext)
    private val store = EvidenceStore(appContext)

    fun submit(platform: String, conversation: String, lines: List<ChatLine>) {
        if (lines.isEmpty()) return
        scope.launch {
            // Tier 1: instant, offline-capable.
            val local = PreFilter.scan(prefs.childName, lines)
            if (local.level >= 2) {
                val alert = store.addPreliminaryAlert(conversation, local.level, local.categories, lines)
                Notifications.showChildWarning(appContext, alert.id, conversation, warningCountdownSec)
            }

            // Tier 2: authoritative, queued + retried until the network is available.
            CloudAnalyzeWorker.enqueue(appContext, platform, conversation, lines)
        }
    }
}
