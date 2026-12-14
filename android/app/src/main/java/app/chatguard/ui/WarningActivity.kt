package app.chatguard.ui

import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.CountDownTimer
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import app.chatguard.data.EvidenceStore
import app.chatguard.data.Prefs

/**
 * Full-screen heads-up the child sees before the parent alert lands. It is NOT a punishment
 * screen: it explains what was found, that a trusted adult will be told, and lets the child
 * mute the sender right away. The parent alert is already queued by RiskCoordinator, so the
 * child cannot silently cancel it — but they are told, which is the point of a consented tool.
 */
class WarningActivity : AppCompatActivity() {

    private var timer: CountDownTimer? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true); setTurnScreenOn(true)
        }

        val alertId = intent.getStringExtra(EXTRA_ALERT_ID).orEmpty()
        val conversation = intent.getStringExtra(EXTRA_CONVERSATION).orEmpty()
        val seconds = intent.getIntExtra(EXTRA_COUNTDOWN, 5)
        val store = EvidenceStore(applicationContext)
        val prefs = Prefs(applicationContext)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#B3000000"))
            setPadding(48, 96, 48, 48)
            gravity = Gravity.CENTER_HORIZONTAL
        }
        fun text(s: String, size: Float, color: Int = Color.WHITE) = TextView(this).apply {
            this.text = s; textSize = size; setTextColor(color)
            setPadding(0, 12, 0, 12); gravity = Gravity.CENTER
        }

        root.addView(text("⚠️ พบข้อความที่อาจเป็นอันตราย", 24f))
        root.addView(text(conversation, 16f, Color.parseColor("#FFD54F")))
        root.addView(text("เราจะแจ้งผู้ปกครองของคุณพร้อมข้อความนี้ เพื่อช่วยดูแลคุณ", 18f))
        val count = text("", 40f, Color.parseColor("#FF8A80"))
        root.addView(count)
        root.addView(text("ถ้านี่เป็นเรื่องเข้าใจผิด คุณคุยกับผู้ปกครองได้ และคุณไม่ได้ทำอะไรผิด", 14f,
            Color.parseColor("#CCCCCC")))

        val blockBtn = Button(this).apply {
            text = "เงียบ/บล็อกคนนี้"
            setOnClickListener {
                val sender = conversation.substringAfter(" · ", "").trim()
                if (sender.isNotEmpty()) prefs.mutedSenders = prefs.mutedSenders + sender
                store.updateChildChoice(alertId, "blocked")
                finish()
            }
        }
        val okBtn = Button(this).apply {
            text = "รับทราบ"
            setOnClickListener { store.updateChildChoice(alertId, "acknowledged"); finish() }
        }
        root.addView(blockBtn, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = 32 })
        root.addView(okBtn, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = 16 })

        setContentView(root, LinearLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))

        timer = object : CountDownTimer(seconds * 1000L, 1000L) {
            override fun onTick(ms: Long) { count.text = "${ms / 1000 + 1}" }
            override fun onFinish() {
                // Parent was already notified; mark acknowledged if the child didn't choose.
                store.updateChildChoice(alertId, "acknowledged")
                count.text = "ส่งแล้ว"
            }
        }.start()
    }

    override fun onDestroy() { timer?.cancel(); super.onDestroy() }

    companion object {
        const val EXTRA_ALERT_ID = "alert_id"
        const val EXTRA_CONVERSATION = "conversation"
        const val EXTRA_COUNTDOWN = "countdown"
    }
}
