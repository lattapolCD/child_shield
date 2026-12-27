package app.chatguard.risk

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import app.chatguard.Notifications
import app.chatguard.data.AnalyzeApi
import app.chatguard.data.ChatLine
import app.chatguard.data.EventApi
import app.chatguard.data.EvidenceStore
import app.chatguard.data.Prefs
import app.chatguard.data.ScreenApi
import app.chatguard.data.Serde
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.concurrent.TimeUnit

/**
 * Tier two: the authoritative cloud analysis. WorkManager runs it only when the network is up
 * (NetworkType.CONNECTED) and retries with backoff, so a dropped or slow connection just delays
 * the call instead of losing the event. The on-device PreFilter (tier one) has already protected
 * the child in the meantime.
 */
class CloudAnalyzeWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {

    override suspend fun doWork(): Result {
        val linesJson = inputData.getString(KEY_LINES) ?: return Result.failure()
        val platform = inputData.getString(KEY_PLATFORM).orEmpty()
        val conversation = inputData.getString(KEY_CONVERSATION).orEmpty()
        val lines: List<ChatLine> = Serde.decodeLines(linesJson)
        if (lines.isEmpty()) return Result.success()

        val store = EvidenceStore(applicationContext)
        val prefs = Prefs(applicationContext)
        val childName = prefs.childName
        return try {
            // Tier 1b: the embedding screener stand-in. If it (and the keyword tier) say the
            // conversation is safe, nothing leaves the device.
            val verdict = withContext(Dispatchers.IO) { ScreenApi().screen(childName, platform, lines) }
            val hadPreliminary = store.hasPreliminaryFor(conversation)
            if (!verdict.risky && !hadPreliminary) {
                return Result.success()
            }

            // Tier 2: the cloud LLM explains and advises; this is the authoritative result.
            val result = withContext(Dispatchers.IO) { AnalyzeApi().analyze(childName, platform, lines) }

            if (result.action == "alert") {
                val alert = store.addAlert(conversation, result, lines, childChoice = "pending")
                // If tier one already warned the child, don't show the warning twice; always
                // (re)notify the parent now that it is confirmed with the richer cloud detail.
                if (!hadPreliminary) {
                    Notifications.showChildWarning(applicationContext, alert.id, conversation, DEFAULT_COUNTDOWN)
                }
                Notifications.showParentAlert(applicationContext, alert)
                // Send ONLY metadata to the server (no chat text, no media).
                runCatching {
                    withContext(Dispatchers.IO) {
                        EventApi().post(
                            conversationId(conversation),
                            platform,
                            result,
                            childId = prefs.childId,
                            deviceToken = prefs.deviceToken,
                        )
                    }
                }.onFailure { android.util.Log.w("ChatGuard", "event post failed: ${it.message}") }
            } else {
                store.addToDigest(result)
                // Cloud ruled it safe: clear the stage-1 provisional parent alert so an unconfirmed
                // scare does not linger in the parent's notification shade.
                Notifications.cancelParentNotify(applicationContext, conversation)
            }
            // The cloud result supersedes the on-device guess (confirmed or cleared as a false positive).
            store.removePreliminaryFor(conversation)
            Result.success()
        } catch (e: Exception) {
            android.util.Log.w("ChatGuard", "cloud analyze failed: ${e.message}")
            if (runAttemptCount < MAX_ATTEMPTS) Result.retry() else Result.failure()
        }
    }

    /** Opaque id for the conversation — a hash, never the chat content. */
    private fun conversationId(conversation: String): String =
        Integer.toHexString(conversation.hashCode())

    companion object {
        private const val KEY_LINES = "lines"
        private const val KEY_PLATFORM = "platform"
        private const val KEY_CONVERSATION = "conversation"
        private const val MAX_ATTEMPTS = 5
        private const val DEFAULT_COUNTDOWN = 5

        fun enqueue(context: Context, platform: String, conversation: String, lines: List<ChatLine>) {
            val data = Data.Builder()
                .putString(KEY_PLATFORM, platform)
                .putString(KEY_CONVERSATION, conversation)
                .putString(KEY_LINES, Serde.encodeLines(lines))
                .build()
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()
            val req = OneTimeWorkRequestBuilder<CloudAnalyzeWorker>()
                .setInputData(data)
                .setConstraints(constraints)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
            // One in-flight analysis per conversation; a newer window replaces the queued one.
            WorkManager.getInstance(context)
                .enqueueUniqueWork("analyze-${conversation.hashCode()}", ExistingWorkPolicy.REPLACE, req)
        }
    }
}
