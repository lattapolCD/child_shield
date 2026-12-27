package app.chatguard.ui

import android.Manifest
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.media.projection.MediaProjectionManager
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import app.chatguard.capture.ScreenCaptureService
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import app.chatguard.BuildConfig
import app.chatguard.data.Prefs

/**
 * Setup screen a parent and child go through together. It states plainly what the app does and
 * reads, which is what separates a safety tool from spyware. Consent and transparency live here.
 */
class OnboardingActivity : AppCompatActivity() {

    // Chat apps that can be monitored, label -> package.
    private val apps = linkedMapOf(
        "Discord" to "com.discord",
        "LINE" to "jp.naver.line.android",
        "Messenger" to "com.facebook.orca",
        "Instagram" to "com.instagram.android",
        "Roblox" to "com.roblox.client",
        "Free Fire" to "com.dts.freefireth",
    )

    private lateinit var captureLauncher: ActivityResultLauncher<Intent>

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val prefs = Prefs(applicationContext)

        // Screen-capture permission result -> start the OCR capture service.
        captureLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
            val data = res.data
            if (res.resultCode == RESULT_OK && data != null) {
                ScreenCaptureService.start(this, res.resultCode, data, "เกม")
                Toast.makeText(this, "เริ่มอ่านแชทในเกมแล้ว (จะมีไอคอนแคปจอค้างไว้)", Toast.LENGTH_LONG).show()
            } else {
                Toast.makeText(this, "ยังไม่ได้อนุญาตการแคปจอ", Toast.LENGTH_SHORT).show()
            }
        }

        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(48, 64, 48, 64) }
        fun label(s: String, size: Float = 16f) = TextView(this).apply {
            text = s; textSize = size; setPadding(0, 16, 0, 8)
        }

        root.addView(label("ChatGuard", 26f))
        root.addView(label(
            "แอปนี้ช่วยดูแลความปลอดภัยในแชท โดยจะอ่านเฉพาะการแจ้งเตือนของแอปที่คุณเลือก " +
                "แล้วส่งให้ AI ช่วยประเมินความเสี่ยง ถ้าพบเรื่องร้ายแรง จะเตือนผู้ใช้ก่อน " +
                "แล้วแจ้งผู้ปกครองพร้อมข้อความที่พบ แอปนี้ไม่ซ่อนตัว และถอนการติดตั้งได้",
            14f))

        root.addView(label("ชื่อของบุตรหลานในแชท (ช่วยให้ AI รู้ว่าใครคือผู้ถูกกระทำ)"))
        val nameField = EditText(this).apply {
            setText(prefs.childName); hint = "เช่น mint_01"
        }
        root.addView(nameField)

        root.addView(label("เลือกแอปที่จะให้ช่วยดูแล"))
        val checks = apps.map { (name, pkg) ->
            CheckBox(this).apply { text = name; isChecked = pkg in prefs.monitoredApps }.also { root.addView(it) }
        }

        root.addView(label("ตั้ง PIN ของผู้ปกครอง (ใช้เปิดดูหลักฐาน)"))
        val pinField = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            hint = "ตัวเลข 4-6 หลัก"
        }
        root.addView(pinField)

        val saveBtn = Button(this).apply {
            text = "บันทึกการตั้งค่า"
            setOnClickListener {
                prefs.childName = nameField.text.toString().trim()
                prefs.monitoredApps = apps.entries.filterIndexed { i, _ -> checks[i].isChecked }
                    .map { it.value }.toSet()
                val pin = pinField.text.toString()
                if (pin.length in 4..6) prefs.setParentPin(pin)
                if (prefs.parentPinHash.isEmpty()) {
                    Toast.makeText(this@OnboardingActivity, "กรุณาตั้ง PIN ผู้ปกครอง", Toast.LENGTH_SHORT).show()
                    return@setOnClickListener
                }
                prefs.onboarded = true
                Toast.makeText(this@OnboardingActivity, "บันทึกแล้ว", Toast.LENGTH_SHORT).show()
            }
        }
        root.addView(saveBtn, lp())

        val accessBtn = Button(this).apply {
            text = "เปิดสิทธิ์อ่านการแจ้งเตือน"
            setOnClickListener { startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }
        }
        root.addView(accessBtn, lp())

        // Android 14+: full-screen intents are no longer granted by default to non-call/alarm apps.
        // Without it the child warning shows only as a heads-up banner, so let the parent enable it.
        if (Build.VERSION.SDK_INT >= 34 &&
            !getSystemService(NotificationManager::class.java).canUseFullScreenIntent()
        ) {
            root.addView(Button(this).apply {
                text = "เปิดสิทธิ์หน้าเตือนเต็มจอ (Android 14+)"
                setOnClickListener {
                    startActivity(
                        Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT)
                            .setData(Uri.parse("package:$packageName")),
                    )
                }
            }, lp())
        }

        // The consent text must match what the build actually does with the screen image.
        val captureNote = if (BuildConfig.VISION_MODE) {
            "อ่านแชทในเกม (Roblox ฯลฯ) — ต้องใช้การแคปหน้าจอ เพราะเกมวาดข้อความเอง " +
                "ไม่ส่งออกมาเป็นการแจ้งเตือน ระบบอ่านตัวอักษรบนจอด้วย OCR บนเครื่องก่อน และ " +
                "(รุ่นทดลอง) ส่งภาพเฉพาะกล่องแชทไปให้เซิร์ฟเวอร์ตรวจซ้ำ"
        } else {
            "อ่านแชทในเกม (Roblox ฯลฯ) — ต้องใช้การแคปหน้าจอ เพราะเกมวาดข้อความเอง " +
                "ไม่ส่งออกมาเป็นการแจ้งเตือน ระบบจะอ่านตัวอักษรบนจอด้วย OCR บนเครื่อง ไม่ส่งภาพออกไปไหน"
        }
        root.addView(label(captureNote, 13f))
        val gameOnBtn = Button(this).apply {
            text = "เปิดการอ่านแชทในเกม (แคปจอ)"
            setOnClickListener {
                val mpm = getSystemService(MediaProjectionManager::class.java)
                captureLauncher.launch(mpm.createScreenCaptureIntent())
            }
        }
        root.addView(gameOnBtn, lp())

        val gameOffBtn = Button(this).apply {
            text = "หยุดการอ่านแชทในเกม"
            setOnClickListener {
                ScreenCaptureService.stop(this@OnboardingActivity)
                Toast.makeText(this@OnboardingActivity, "หยุดแล้ว", Toast.LENGTH_SHORT).show()
            }
        }
        root.addView(gameOffBtn, lp())

        val inboxBtn = Button(this).apply {
            text = "กล่องแจ้งเตือนผู้ปกครอง"
            setOnClickListener { startActivity(Intent(this@OnboardingActivity, ParentInboxActivity::class.java)) }
        }
        root.addView(inboxBtn, lp())

        setContentView(ScrollView(this).apply { addView(root) })

        // Android 13+: notifications are off until the user allows them; without this neither the
        // child warning nor the parent alert would appear.
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    private val notifPermission =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            if (!granted) {
                Toast.makeText(this, "ต้องอนุญาตการแจ้งเตือน ไม่อย่างนั้นจะไม่มีการเตือนเด็กและผู้ปกครอง", Toast.LENGTH_LONG).show()
            }
        }

    private fun lp() = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = 24 }
}
