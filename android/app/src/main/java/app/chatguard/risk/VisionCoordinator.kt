package app.chatguard.risk

import android.content.Context
import app.chatguard.Notifications
import app.chatguard.data.EventApi
import app.chatguard.data.EvidenceStore
import app.chatguard.data.ImageAnalyzeApi
import app.chatguard.data.Prefs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * VISION_MODE pipeline: sends a JPEG of the chat area to the backend vision model, which reads and
 * judges it, then acts on the result the same way [CloudAnalyzeWorker] does (alert child + parent,
 * or add to the daily digest).
 *
 * The backend is slow (tens of seconds on a laptop), so at most ONE request is in flight. Frames
 * that arrive meanwhile replace each other and only the newest is sent next ("latest wins"), so
 * the queue never grows while the child keeps playing.
 *
 * There is no on-device fast tier here (no OCR text to run [PreFilter] on). This is an experiment
 * path for measuring the vision model on real game chat, not the shipping flow.
 */
class VisionCoordinator(
    private val appContext: Context,
    private val warningCountdownSec: Int = 5,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val prefs = Prefs(appContext)
    private val store = EvidenceStore(appContext)
    private val api = ImageAnalyzeApi()

    private val inFlight = AtomicBoolean(false)
    private val pending = AtomicReference<Frame?>(null)

    /** Message texts already acted on, so a chat that stays on screen does not re-alert. */
    private val seen = LinkedHashSet<String>()

    private class Frame(val platform: String, val conversation: String, val jpeg: ByteArray, val atNs: Long)

    /** Capture time of the frame that triggered the latest fast-tier (on-device) alert. */
    @Volatile private var preliminaryAtNs = Long.MAX_VALUE

    /** Called when the fast tier warned on the frame captured at [captureNs]. */
    fun markPreliminary(captureNs: Long) { preliminaryAtNs = captureNs }

    /** [captureNs] = System.nanoTime() when the frame was grabbed. */
    fun submit(platform: String, conversation: String, jpeg: ByteArray, captureNs: Long) {
        pending.set(Frame(platform, conversation, jpeg, captureNs))
        drain()
    }

    private fun drain() {
        if (!inFlight.compareAndSet(false, true)) return
        scope.launch {
            try {
                while (true) {
                    val f = pending.getAndSet(null) ?: break
                    process(f)
                }
            } finally {
                inFlight.set(false)
                // A frame may have landed between the last getAndSet and releasing the flag.
                if (pending.get() != null) drain()
            }
        }
    }

    private fun process(f: Frame) {
        val r = try {
            api.analyze(prefs.childName, f.platform, f.jpeg)
        } catch (e: Exception) {
            android.util.Log.w("ChatGuard", "vision analyze failed: ${e.message}")
            return
        }
        val ms = (System.nanoTime() - f.atNs) / 1_000_000
        if (r == null) {
            android.util.Log.d("ChatGuard", "vision: no chat text in frame (${ms} ms)")
            return
        }
        android.util.Log.i(
            "ChatGuard",
            "vision ${r.classifier} in $ms ms (${f.jpeg.size / 1024} KB): level=${r.result.riskLevel} " +
                "${r.result.categories} lines=${r.lines.size}",
        )

        val fresh = synchronized(seen) {
            val keys = r.lines.map { "${it.sender}\u0000${it.text}" }
            val isNew = keys.any { it !in seen }
            keys.forEach { seen.add(it) }
            while (seen.size > SEEN_MAX) seen.remove(seen.first())
            isNew
        }
        // The on-device fast tier (RiskCoordinator.fastScan) may already have warned the child and
        // sent the parent a provisional alert for this chat. This tier confirms or clears it.
        // Only a frame captured at/after the flagged one may confirm or clear it: an older in-flight
        // frame never contained the flagged message and must not cancel the alert as "safe".
        val hadPreliminary = store.hasPreliminaryFor(f.conversation) && f.atNs >= preliminaryAtNs
        if (!fresh && !hadPreliminary) return // same messages as an earlier frame: already handled

        if (r.result.action == "alert") {
            val alert = store.addAlert(f.conversation, r.result, r.lines, childChoice = "pending")
            // Don't show the child a second warning if the fast tier already did.
            if (!hadPreliminary) {
                Notifications.showChildWarning(appContext, alert.id, f.conversation, warningCountdownSec)
            }
            Notifications.showParentAlert(appContext, alert)
            // Only metadata goes to /v1/events (no chat text, no image).
            runCatching {
                EventApi().post(
                    Integer.toHexString(f.conversation.hashCode()),
                    f.platform,
                    r.result,
                    childId = prefs.childId,
                    deviceToken = prefs.deviceToken,
                )
            }.onFailure { android.util.Log.w("ChatGuard", "event post failed: ${it.message}") }
        } else {
            store.addToDigest(r.result)
            // Vision ruled it safe: withdraw the provisional parent alert.
            if (hadPreliminary) Notifications.cancelParentNotify(appContext, f.conversation)
        }
        if (hadPreliminary) {
            store.removePreliminaryFor(f.conversation)
            preliminaryAtNs = Long.MAX_VALUE
        }
    }

    private companion object {
        const val SEEN_MAX = 200
    }
}
