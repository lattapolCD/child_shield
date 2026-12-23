package app.chatguard

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import app.chatguard.data.AlertRecord
import app.chatguard.ui.OnboardingActivity
import app.chatguard.ui.ParentInboxActivity
import app.chatguard.ui.WarningActivity

object Notifications {
    const val CH_PARENT = "parent_alerts"   // high importance, heads-up
    const val CH_WARNING = "child_warning"   // full-screen warning to the child
    const val CH_STATUS = "status"           // low importance, "ChatGuard is on"

    const val ID_WARNING = 1001
    const val ID_PARENT_BASE = 2000
    const val ID_CAPTURE_SUGGEST = 1500

    fun createChannels(context: Context) {
        val nm = context.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(
            NotificationChannel(CH_PARENT, "แจ้งเตือนผู้ปกครอง", NotificationManager.IMPORTANCE_HIGH)
        )
        nm.createNotificationChannel(
            NotificationChannel(CH_WARNING, "คำเตือนถึงผู้ใช้", NotificationManager.IMPORTANCE_HIGH)
        )
        nm.createNotificationChannel(
            NotificationChannel(CH_STATUS, "สถานะการทำงาน", NotificationManager.IMPORTANCE_LOW)
        )
    }

    /**
     * Fires the full-screen warning the child sees before a parent alert is sent.
     * A full-screen intent is the supported way to launch an Activity from the background and
     * show it over the lock screen.
     */
    fun showChildWarning(context: Context, alertId: String, conversation: String, countdownSec: Int) {
        val intent = Intent(context, WarningActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .putExtra(WarningActivity.EXTRA_ALERT_ID, alertId)
            .putExtra(WarningActivity.EXTRA_CONVERSATION, conversation)
            .putExtra(WarningActivity.EXTRA_COUNTDOWN, countdownSec)
        val pi = PendingIntent.getActivity(
            context, 0, intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val n = Notification.Builder(context, CH_WARNING)
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setContentTitle("พบข้อความที่อาจเป็นอันตราย")
            .setContentText("แตะเพื่อดู ระบบจะแจ้งผู้ปกครองใน $countdownSec วินาที")
            .setCategory(Notification.CATEGORY_CALL)
            .setFullScreenIntent(pi, true)
            .setAutoCancel(true)
            .build()
        context.getSystemService(NotificationManager::class.java).notify(ID_WARNING, n)
    }

    /**
     * Shown when the child opens a watched game but screen capture isn't running yet. Capture needs
     * a one-time user gesture (MediaProjection consent), so we prompt instead of starting silently.
     */
    fun showCaptureSuggestion(context: Context, gameLabel: String) {
        val intent = Intent(context, OnboardingActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val pi = PendingIntent.getActivity(
            context, 0, intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val n = Notification.Builder(context, CH_STATUS)
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle("เปิดเกม $gameLabel อยู่")
            .setContentText("แตะเพื่อเริ่มให้ ChatGuard ช่วยดูแลแชทในเกมนี้")
            .setContentIntent(pi)
            .setAutoCancel(true)
            .build()
        context.getSystemService(NotificationManager::class.java).notify(ID_CAPTURE_SUGGEST, n)
    }

    // Parent notifications are keyed by conversation (not alert id) so the two stages line up:
    // the fast provisional alert and the later confirmed one share an id, so stage 2 updates
    // stage 1 in place instead of stacking a second notification.
    private fun parentNotifId(conversation: String) = ID_PARENT_BASE + (conversation.hashCode() and 0xFFFF)

    /**
     * Stage 1 of the two-stage parent notify: a FAST provisional alert fired straight from the
     * on-device verdict (regex / embedding), with no network, so the parent hears within ~a second.
     * Marked "กำลังยืนยัน" because the cloud has not confirmed yet; [showParentAlert] (stage 2)
     * replaces it with the confirmed detail, or [cancelParentNotify] clears it if the cloud rules
     * the conversation a false positive — which keeps unconfirmed scares from lingering.
     */
    fun showParentPreliminary(context: Context, conversation: String, riskLevel: Int, categories: List<String>) {
        val intent = Intent(context, ParentInboxActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val pi = PendingIntent.getActivity(
            context, conversation.hashCode(), intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val cats = if (categories.isEmpty()) "" else " (${categories.joinToString(", ")})"
        val n = Notification.Builder(context, CH_PARENT)
            .setSmallIcon(android.R.drawable.stat_sys_warning)
            .setContentTitle("ChatGuard: พบสัญญาณเสี่ยงระดับ $riskLevel — กำลังยืนยัน")
            .setContentText("$conversation$cats — แตะเพื่อดู")
            .setContentIntent(pi)
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .build()
        context.getSystemService(NotificationManager::class.java).notify(parentNotifId(conversation), n)
    }

    /** Stage 2: the confirmed parent alert. Replaces the stage-1 provisional one (same id). */
    fun showParentAlert(context: Context, alert: AlertRecord) {
        val intent = Intent(context, ParentInboxActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val pi = PendingIntent.getActivity(
            context, alert.id.hashCode(), intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val n = Notification.Builder(context, CH_PARENT)
            .setSmallIcon(android.R.drawable.stat_sys_warning)
            .setContentTitle("ChatGuard: พบความเสี่ยงระดับ ${alert.riskLevel}")
            .setContentText("${alert.conversation} — แตะเพื่อดูหลักฐาน")
            .setContentIntent(pi)
            .setAutoCancel(true)
            .build()
        context.getSystemService(NotificationManager::class.java)
            .notify(parentNotifId(alert.conversation), n)
    }

    /** Clears the stage-1 provisional parent alert when the cloud rules the conversation safe. */
    fun cancelParentNotify(context: Context, conversation: String) {
        context.getSystemService(NotificationManager::class.java).cancel(parentNotifId(conversation))
    }
}
