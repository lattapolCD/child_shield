package app.chatguard.risk

import android.content.Context
import app.chatguard.Notifications
import app.chatguard.data.ChatLine
import app.chatguard.data.EvidenceStore
import app.chatguard.data.Prefs
import app.chatguard.data.ScreenApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Two-SPEED, two-tier risk handling for a freshly captured conversation window. The child warning
 * (the "interrupt") must fire as fast as possible and NEVER wait on the network; the parent alert
 * can be slower, so it waits for the authoritative cloud result.
 *
 *  Speed 1 — [PreFilter] keyword rules: on-device, instant (µs), offline. A clear red flag
 *            (level >= 2) warns the child immediately. This is the lowest-latency path for the
 *            obvious cases.
 *
 *  Speed 2 — [ScreenApi] embedding screener (tier 1b, on-device in the target architecture):
 *            runs ONLY when Speed 1 did not already warn, to catch evasions / paraphrases the
 *            regex misses (e.g. spaced-out "อย่า บอก แม่ นะ"). It fires the child warning directly,
 *            without waiting for the queued cloud worker, so an evasive message still interrupts
 *            within ~a second instead of whenever WorkManager next runs. Offline/unreachable just
 *            falls through — Speed 1 has already covered the explicit cases.
 *
 *  Tier 2  — [CloudAnalyzeWorker] via WorkManager: authoritative. Runs when the network is up,
 *            retries on failure, notifies the PARENT, and upgrades or clears the preliminary alert.
 *
 * The child warning gives a heads-up and a chance to block the sender first; the parent is alerted
 * only once the cloud confirms, which keeps false positives from the fast tiers out of their inbox.
 *
 * Note: Speed 2 and the cloud worker both call the screener today; on-device that is a cheap
 * forward pass, but it is a small duplication worth collapsing later (pass the Speed-2 verdict
 * into the worker) if it ever matters.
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
        val startNs = System.nanoTime()   // latency clock for the fast (stage-1) on-device alert
        scope.launch {
            val me = prefs.childName

            // Speed 1: keyword rules — instant, offline. Warns on obvious red flags right away.
            val local = PreFilter.scan(me, lines)
            var warned = false
            if (local.level >= 2) {
                raiseOnDeviceAlert(conversation, local.level, local.categories, lines, startNs, "regex")
                warned = true
            }

            // Tier 2: schedule the authoritative cloud result now (non-blocking — just enqueues).
            CloudAnalyzeWorker.enqueue(appContext, platform, conversation, lines)

            // Speed 2: on-device embedding screener catches what the regex missed and fires the
            // warning fast, without waiting for the queued worker. Skip when Speed 1 already warned.
            if (!warned) {
                try {
                    val verdict = ScreenApi().screen(me, platform, lines)
                    if (verdict.risky && !store.hasPreliminaryFor(conversation)) {
                        raiseOnDeviceAlert(conversation, verdict.riskLevel, verdict.categories, lines, startNs, "embedding")
                    }
                } catch (e: Exception) {
                    // Offline or screener unreachable: the explicit cases are already covered by
                    // Speed 1, and the cloud worker will still run when the network returns.
                    android.util.Log.d("ChatGuard", "speed-2 screen skipped: ${e.message}")
                }
            }
        }
    }

    /**
     * Speed 1 ONLY, synchronously, no network and no cloud enqueue: the sub-second path used by
     * VISION_MODE, where the vision model (not [CloudAnalyzeWorker]) is the confirming tier.
     * Returns true when it warned. [startNs] should be the frame's capture time.
     *
     * Only [newLines] (unseen in this frame) can trigger a warning; [context] (the rolling window)
     * is just the evidence attached. Scanning the whole window re-warned on an old message as soon
     * as any harmless new line arrived (seen on the Android 10 emulator).
     */
    fun fastScan(conversation: String, newLines: List<ChatLine>, context: List<ChatLine>, startNs: Long): Boolean {
        val lines = newLines
        // No "already has a preliminary" guard: in-game chat is one long conversation, and if the
        // vision tier is down the guard would silence this tier for the rest of the session.
        // Repeats are already prevented upstream (ChatTextParser only yields unseen lines).
        if (lines.isEmpty()) return false
        val local = PreFilter.scan(prefs.childName, lines)
        if (local.level < 2) return false
        // OCR reads the same message slightly differently frame to frame, so ChatTextParser can
        // yield it again as "new" and the rolling window still holds it. Without this cooldown the
        // child got a second warning ~1 s later (seen on the Android 10 emulator). Re-warn only for
        // a higher level or a category not warned in the last FAST_COOLDOWN_MS.
        val now = android.os.SystemClock.elapsedRealtime()
        val last = lastFast[conversation]
        if (last != null && now - last.atMs < FAST_COOLDOWN_MS &&
            local.level <= last.level && last.categories.containsAll(local.categories)
        ) return false
        lastFast[conversation] = FastAlert(now, local.level, local.categories.toSet())
        raiseOnDeviceAlert(conversation, local.level, local.categories, context.ifEmpty { lines }, startNs, "regex")
        return true
    }

    private data class FastAlert(val atMs: Long, val level: Int, val categories: Set<String>)
    private val lastFast = java.util.concurrent.ConcurrentHashMap<String, FastAlert>()

    /**
     * Stage 1 of both notifies, straight from the on-device verdict with no network: warn the child
     * AND send the parent a provisional alert ("กำลังยืนยัน"). The cloud worker (stage 2) then
     * confirms or clears it. Logs the elapsed time from [submit] so the ~1s target is verifiable on
     * a real device (`adb logcat -s ChatGuard`).
     */
    private fun raiseOnDeviceAlert(
        conversation: String,
        level: Int,
        categories: List<String>,
        lines: List<ChatLine>,
        startNs: Long,
        via: String,
    ) {
        val alert = store.addPreliminaryAlert(conversation, level, categories, lines)
        Notifications.showChildWarning(appContext, alert.id, conversation, warningCountdownSec)
        Notifications.showParentPreliminary(appContext, conversation, level, categories)
        val ms = (System.nanoTime() - startNs) / 1_000_000.0
        android.util.Log.i(
            "ChatGuard",
            "on-device alert via $via in ${"%.1f".format(ms)} ms (child + parent preliminary) — " +
                "$conversation level=$level $categories",
        )
    }

    private companion object {
        /** How long the same (or a lesser) on-device verdict for a chat is not re-warned. */
        const val FAST_COOLDOWN_MS = 60_000L
    }
}
