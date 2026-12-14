package app.chatguard.service

import android.app.Notification
import android.os.Handler
import android.os.Looper
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import app.chatguard.data.ChatLine
import app.chatguard.data.Prefs
import app.chatguard.risk.RiskCoordinator
import java.time.Instant

/**
 * Reads notifications from the chat apps the user selected and forwards short windows of
 * conversation to the analyzer. The user enables this in Settings > Notification access, and
 * the system keeps ChatGuard visible there, so it is never hidden monitoring.
 *
 * It only reads notifications of packages in Prefs.monitoredApps and never dismisses or alters them.
 */
class ChatNotificationListener : NotificationListenerService() {

    private val main = Handler(Looper.getMainLooper())
    private val buffers = HashMap<String, ArrayDeque<ChatLine>>()
    private val pending = HashMap<String, Runnable>()
    private lateinit var prefs: Prefs
    private lateinit var coordinator: RiskCoordinator

    override fun onCreate() {
        super.onCreate()
        prefs = Prefs(applicationContext)
        coordinator = RiskCoordinator(applicationContext)
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val pkg = sbn.packageName
        if (pkg == packageName) return
        if (pkg !in prefs.monitoredApps) return

        val extras = sbn.notification.extras ?: return
        val sender = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
        val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim().orEmpty()
        if (text.isEmpty()) return
        if (sender in prefs.mutedSenders) return

        val key = "$pkg|$sender"
        val buf = buffers.getOrPut(key) { ArrayDeque() }
        buf.addLast(ChatLine(sender.ifEmpty { "ไม่ทราบ" }, text, Instant.now().toString()))
        while (buf.size > WINDOW) buf.removeFirst()

        // Debounce: analyze the window once the conversation goes quiet, not on every message.
        pending.remove(key)?.let { main.removeCallbacks(it) }
        val run = Runnable {
            pending.remove(key)
            val lines = buffers[key]?.toList().orEmpty()
            if (lines.isNotEmpty()) coordinator.submit(platformLabel(pkg), conversationLabel(pkg, sender), lines)
        }
        pending[key] = run
        main.postDelayed(run, DEBOUNCE_MS)
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification) { /* no-op: we keep the window */ }

    private fun conversationLabel(pkg: String, sender: String) =
        "${platformLabel(pkg)} · ${sender.ifEmpty { "ไม่ทราบ" }}"

    private fun platformLabel(pkg: String): String = when (pkg) {
        "com.discord" -> "Discord"
        "jp.naver.line.android" -> "LINE"
        "com.facebook.orca" -> "Messenger"
        "com.instagram.android" -> "Instagram"
        "com.roblox.client" -> "Roblox"
        "com.dts.freefireth", "com.dts.freefiremax" -> "Free Fire"
        else -> pkg
    }

    companion object {
        private const val WINDOW = 12       // messages kept per conversation for context
        private const val DEBOUNCE_MS = 4000L
    }
}
