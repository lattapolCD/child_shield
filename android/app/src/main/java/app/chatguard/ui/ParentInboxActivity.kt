package app.chatguard.ui

import android.graphics.Color
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import app.chatguard.data.AlertRecord
import app.chatguard.data.Categories
import app.chatguard.data.EvidenceStore
import app.chatguard.data.Prefs

/** PIN-gated list of alerts with the chat evidence. */
class ParentInboxActivity : AppCompatActivity() {

    private lateinit var prefs: Prefs
    private lateinit var store: EvidenceStore

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(applicationContext)
        store = EvidenceStore(applicationContext)
        showPinGate()
    }

    private fun showPinGate() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; setPadding(48, 96, 48, 48); gravity = Gravity.CENTER_HORIZONTAL
        }
        root.addView(TextView(this).apply { text = "ใส่ PIN ผู้ปกครอง"; textSize = 20f; setPadding(0, 0, 0, 24) })
        val pin = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            hint = "PIN"
        }
        root.addView(pin, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        root.addView(Button(this).apply {
            text = "เข้าสู่กล่องข้อความ"
            setOnClickListener {
                if (prefs.checkParentPin(pin.text.toString())) showInbox()
                else Toast.makeText(this@ParentInboxActivity, "PIN ไม่ถูกต้อง", Toast.LENGTH_SHORT).show()
            }
        }, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = 24 })
        setContentView(root)
    }

    private fun showInbox() {
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(40, 56, 40, 56) }
        root.addView(TextView(this).apply { text = "การแจ้งเตือน"; textSize = 24f; setPadding(0, 0, 0, 16) })

        val alerts = store.alerts()
        if (alerts.isEmpty()) {
            root.addView(TextView(this).apply { text = "ยังไม่มีการแจ้งเตือน"; textSize = 16f })
        } else {
            alerts.forEach { root.addView(card(it)) }
        }
        setContentView(ScrollView(this).apply { addView(root) })
    }

    private fun card(a: AlertRecord): LinearLayout {
        val color = when (a.riskLevel) { 3 -> "#C0362C"; 2 -> "#B65A00"; else -> "#6B6B70" }
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(32, 28, 32, 28)
            setBackgroundColor(Color.parseColor("#1F000000"))
        }
        fun t(s: String, size: Float, c: Int = Color.DKGRAY) = TextView(this).apply {
            text = s; textSize = size; setTextColor(c); setPadding(0, 4, 0, 4)
        }
        box.addView(t("ระดับ ${a.riskLevel} · ${a.conversation}", 18f, Color.parseColor(color)))
        box.addView(t(a.categories.joinToString(", ") { Categories.th(it) }, 14f))
        box.addView(t(a.summary, 15f, Color.BLACK))
        box.addView(t("สถานะฝั่งผู้ใช้: ${childChoiceTh(a.childChoice)}", 13f))

        box.addView(t("— ข้อความที่พบ —", 13f))
        a.lines.forEach { box.addView(t("${it.sender}: ${it.text}", 14f, Color.BLACK)) }

        box.addView(t("เวลา ${a.createdAtIso}", 12f))
        box.addView(t("SHA-256: ${a.sha256}", 11f))
        return box.also { it.setPadding(0, 0, 0, 24) }
    }

    private fun childChoiceTh(c: String) = when (c) {
        "blocked" -> "ผู้ใช้เลือกบล็อก/เงียบคนนี้"
        "acknowledged" -> "ผู้ใช้รับทราบแล้ว"
        else -> "รอผู้ใช้"
    }
}
