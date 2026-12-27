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
import app.chatguard.data.EventApi
import app.chatguard.data.EvidenceStore
import app.chatguard.data.Prefs
import app.chatguard.data.ServerEvent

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
            root.addView(TextView(this).apply { text = "ยังไม่มีการแจ้งเตือนจากเครื่องนี้"; textSize = 16f })
        } else {
            alerts.forEach { root.addView(card(it)) }
        }

        val serverSection = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, 40, 0, 0)
        }
        root.addView(serverSection)
        setContentView(ScrollView(this).apply { addView(root) })
        loadServerEvents(serverSection)
    }

    private fun label(s: String, size: Float, c: Int = Color.DKGRAY) = TextView(this).apply {
        text = s; textSize = size; setTextColor(c); setPadding(0, 4, 0, 4)
    }

    /**
     * Events held by the server — today that means chat captured by the Roblox ingest in an
     * experience the operator owns. These are metadata only, so the cards carry no transcript.
     *
     * Everything recent is fetched rather than only what is newer than the saved cursor: a parent
     * reopening the inbox must not find it empty because the first open already "consumed" the
     * events. The cursor is used to mark which ones are new. (`fetch` also takes a `since` for a
     * background poller, which is a different job.)
     */
    private fun loadServerEvents(section: LinearLayout) {
        section.addView(label("จากเกมที่เชื่อมกับระบบ (ข้อมูลสรุป ไม่มีข้อความแชท)", 18f, Color.BLACK))

        val token = prefs.guardianToken
        if (token.isBlank()) {
            section.addView(tokenPrompt(section))
            return
        }

        val status = label("กำลังโหลด…", 14f)
        section.addView(status)
        val seenBefore = prefs.lastServerEventAt

        Thread {
            val result = runCatching { EventApi().fetch(null, token) }
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                section.removeView(status)
                result.onSuccess { events ->
                    if (events.isEmpty()) {
                        section.addView(label("ยังไม่มีเหตุการณ์", 14f))
                    } else {
                        events.forEach { section.addView(serverCard(it, isNew = it.atIso > seenBefore)) }
                        prefs.lastServerEventAt = events.maxOf { it.atIso }
                    }
                }.onFailure {
                    // An unreachable server is not an empty inbox. Say so, or a parent reads silence
                    // as "nothing happened" while the backend is down.
                    section.addView(
                        label("⚠️ ติดต่อเซิร์ฟเวอร์ไม่ได้ ยังไม่ทราบว่ามีเหตุการณ์หรือไม่", 14f, Color.parseColor("#C0362C")),
                    )
                    section.addView(Button(this).apply {
                        text = "ลองอีกครั้ง"
                        setOnClickListener { section.removeAllViews(); loadServerEvents(section) }
                    })
                }
            }
        }.start()
    }

    /**
     * Asks for the enrollment details once. Neither is compiled into the APK: a token in BuildConfig
     * ships to every device, and a childId baked in would tie one build to one child.
     */
    private fun tokenPrompt(section: LinearLayout): LinearLayout {
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(0, 8, 0, 8) }
        box.addView(label("ใส่ข้อมูลจากการลงทะเบียน เพื่ออ่านเหตุการณ์จากเซิร์ฟเวอร์", 14f))

        val tokenField = EditText(this).apply { hint = "token ผู้ปกครอง" }
        box.addView(tokenField, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))

        box.addView(label("รหัสเด็ก (childId) — ใช้ติดไปกับเหตุการณ์ที่ส่งจากเครื่องนี้", 13f))
        val childField = EditText(this).apply { hint = "childId"; setText(prefs.childId) }
        box.addView(childField, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))

        box.addView(Button(this).apply {
            text = "บันทึกแล้วโหลด"
            setOnClickListener {
                val t = tokenField.text.toString().trim()
                if (t.isEmpty()) {
                    Toast.makeText(this@ParentInboxActivity, "ยังไม่ได้ใส่ token", Toast.LENGTH_SHORT).show()
                } else {
                    prefs.guardianToken = t
                    prefs.childId = childField.text.toString().trim()
                    section.removeAllViews()
                    loadServerEvents(section)
                }
            }
        }, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        return box
    }

    private fun serverCard(e: ServerEvent, isNew: Boolean): LinearLayout {
        val color = when (e.riskLevel) { 3 -> "#C0362C"; 2 -> "#B65A00"; else -> "#6B6B70" }
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(32, 28, 32, 28)
            setBackgroundColor(Color.parseColor("#1F000000"))
        }
        val head = "ระดับ ${e.riskLevel} · ${e.platform.ifBlank { "ไม่ระบุแพลตฟอร์ม" }}" + if (isNew) " · ใหม่" else ""
        box.addView(label(head, 18f, Color.parseColor(color)))
        box.addView(label(e.categories.joinToString(", ") { Categories.th(it) }, 14f))
        if (e.urgent) box.addView(label("ต้องรีบดู", 15f, Color.parseColor("#C0362C")))
        box.addView(label("เหตุการณ์นี้ไม่มีข้อความแชทเก็บไว้ หลักฐานอยู่ที่ต้นทางที่ตรวจพบ", 13f))
        box.addView(label("เวลา ${e.atIso}", 12f))
        if (e.sha256.isNotBlank()) box.addView(label("SHA-256: ${e.sha256}", 11f))
        return box.also { it.setPadding(0, 0, 0, 24) }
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
