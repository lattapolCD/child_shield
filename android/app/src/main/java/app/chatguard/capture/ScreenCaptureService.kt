package app.chatguard.capture

import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.os.Build
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import app.chatguard.BuildConfig
import app.chatguard.Notifications
import app.chatguard.data.ChatLine
import app.chatguard.risk.RiskCoordinator
import app.chatguard.risk.VisionCoordinator
import java.io.ByteArrayOutputStream

/**
 * Foreground service that captures the screen while the child plays and OCRs the chat area,
 * then feeds new lines to the analyzer. Started only after the user grants screen capture, and
 * the system shows a persistent cast indicator the whole time — this is overt monitoring the
 * family set up together, not covert spying.
 *
 * To keep load and battery reasonable it samples on an interval (not every frame) and only
 * sends text it has not seen recently.
 */
class ScreenCaptureService : Service() {

    private lateinit var projectionManager: MediaProjectionManager
    private var projection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null

    private val thread = HandlerThread("screen-capture").apply { start() }
    private val handler by lazy { Handler(thread.looper) }

    private val ocr by lazy { OcrEngine(applicationContext) }
    private val parser = ChatTextParser()
    private val coordinator by lazy { RiskCoordinator(applicationContext) }
    private val vision by lazy { VisionCoordinator(applicationContext) }
    private val diff = FrameDiff()
    private val textBand = TextBand()
    private val window = ArrayDeque<ChatLine>() // rolling context sent to the backend

    private var width = 0
    private var height = 0
    private var profile: DeviceProfile? = null
    /** Reused every frame: allocating full-screen bitmaps at 2-4 fps thrashes GC on low-end phones. */
    private var frameBitmap: Bitmap? = null
    private var platform = "เกม"
    @Volatile private var busy = false

    private val tick = object : Runnable {
        override fun run() {
            // Fixed rate: subtract the time spent so OCR does not stretch the capture period.
            // On slow / hot phones DeviceProfile stretches the delay so the game keeps the CPU.
            val t0 = android.os.SystemClock.uptimeMillis()
            captureOnce()
            val elapsed = android.os.SystemClock.uptimeMillis() - t0
            val p = profile
            val delay = if (BuildConfig.VISION_MODE && p != null) p.nextDelayMs(applicationContext, elapsed)
                else (INTERVAL_MS - elapsed).coerceAtLeast(0)
            handler.postDelayed(this, delay)
        }
    }

    override fun onCreate() {
        super.onCreate()
        projectionManager = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) { stopEverything(); return START_NOT_STICKY }

        val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, 0) ?: 0
        val data = intent?.getParcelableExtra<Intent>(EXTRA_DATA)
        platform = intent?.getStringExtra(EXTRA_PLATFORM) ?: "เกม"
        if (resultCode == 0 || data == null) { stopSelf(); return START_NOT_STICKY }

        // Android 10+ requires declaring the mediaProjection type when going foreground, and the
        // projection must be obtained after this call (Android 14+).
        val n = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(FG_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        } else {
            startForeground(FG_ID, n)
        }

        val metrics = resources.displayMetrics
        val p = DeviceProfile.detect(applicationContext, metrics.widthPixels)
        profile = p
        android.util.Log.i("ChatGuard", "capture start: $p screen=${metrics.widthPixels}x${metrics.heightPixels}")
        // Capture at reduced resolution on weaker phones: less to copy, crop and OCR per frame.
        // Only VISION_MODE scales; the legacy 6 s path keeps full resolution.
        val scale = if (BuildConfig.VISION_MODE) p.captureScale else 1f
        width = (metrics.widthPixels * scale).toInt().coerceAtLeast(1)
        height = (metrics.heightPixels * scale).toInt().coerceAtLeast(1)
        val dpi = (metrics.densityDpi * scale).toInt().coerceAtLeast(1)

        val proj = projectionManager.getMediaProjection(resultCode, data) ?: run { stopSelf(); return START_NOT_STICKY }
        // Required on Android 14+ before creating a VirtualDisplay.
        proj.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() { stopEverything() }
        }, handler)
        projection = proj

        imageReader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
        virtualDisplay = proj.createVirtualDisplay(
            "chatguard-capture", width, height, dpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            imageReader!!.surface, null, handler,
        )

        ocr.ensureReady() // copies traineddata; no-op if already done (VISION_MODE uses it for tier 1)
        handler.post(tick)
        running = true
        return START_STICKY
    }

    private fun captureOnce() {
        if (busy) return
        val image = imageReader?.acquireLatestImage() ?: return
        val captureNs = System.nanoTime() // latency clock: frame grabbed -> alert shown
        busy = true
        try {
            val bitmap = imageToBitmap(image) ?: return
            val chat = cropChatArea(bitmap)
            if (BuildConfig.VISION_MODE) {
                // Change detection: skip frames where the chat box looks the same as last time,
                // so an idle chat costs nothing.
                val conversation = "$platform · แชทในเกม"
                // Tier 1 (target < 1000 ms): on-device OCR + keyword rules, no network. Warns the
                // child and sends the parent a provisional alert right away. OCR reads only the
                // band with NEW text (see TextBand), which is what makes it fast on low-end phones.
                val band = textBand.detect(chat)
                val text = if (band == null) null else {
                    val sub = if (band.top == 0 && band.bottom >= chat.height) chat
                        else Bitmap.createBitmap(chat, 0, band.top, chat.width, (band.bottom - band.top).coerceAtLeast(1))
                    ocr.recognize(sub, singleBlock = true).also {
                        android.util.Log.d(
                            "ChatGuard",
                            "tier1 ocr band ${band.bottom - band.top}/${chat.height}px (${band.reason}) " +
                                "frame age ${(System.nanoTime() - captureNs) / 1_000_000} ms",
                        )
                    }
                }
                // Debug builds only: the raw OCR text, to tune OCR/regex. Never in release (chat content).
                if (BuildConfig.DEBUG && text != null) android.util.Log.v("ChatGuardOcr", text.replace('\n', '⏎'))
                if (text != null) {
                    val lines = parser.newLines(text)
                    if (lines.isNotEmpty()) {
                        for (l in lines) { window.addLast(l); while (window.size > WINDOW) window.removeFirst() }
                        if (coordinator.fastScan(conversation, lines, window.toList(), captureNs)) {
                            vision.markPreliminary(captureNs)
                        }
                    }
                }
                // Tier 2 (seconds): the backend vision model reads the same frame, catches what
                // OCR/regex missed (incl. emoji/stickers that are not bright text), and confirms
                // or clears the tier-1 alert. Any visual change counts here, not just text.
                if (diff.changed(chat)) vision.submit(platform, conversation, toJpeg(chat), captureNs)
                return
            }
            val text = ocr.recognize(chat) ?: return // OCR models not bundled yet
            val lines = parser.newLines(text)
            if (lines.isEmpty()) return
            for (l in lines) { window.addLast(l); while (window.size > WINDOW) window.removeFirst() }
            coordinator.submit(platform, "$platform · แชทในเกม", window.toList())
        } catch (e: Exception) {
            android.util.Log.w("ChatGuard", "capture failed: ${e.message}")
        } finally {
            image.close()
            busy = false
        }
    }

    private fun imageToBitmap(image: android.media.Image): Bitmap? {
        val plane = image.planes.firstOrNull() ?: return null
        val pixelStride = plane.pixelStride
        val rowStride = plane.rowStride
        val rowPadding = rowStride - pixelStride * width
        val paddedW = width + rowPadding / pixelStride
        val bmp = frameBitmap?.takeIf { it.width == paddedW && it.height == height }
            ?: Bitmap.createBitmap(paddedW, height, Bitmap.Config.ARGB_8888).also { frameBitmap?.recycle(); frameBitmap = it }
        plane.buffer.rewind()
        bmp.copyPixelsFromBuffer(plane.buffer)
        // Row padding sits on the right edge, outside the chat crop (cropChatArea uses width, not
        // bmp.width), so no full-size unpadded copy is needed.
        return bmp
    }

    /** JPEG of the chat crop, scaled to at most [VISION_MAX_WIDTH] px wide to keep uploads small. */
    private fun toJpeg(chat: Bitmap): ByteArray {
        val scaled = if (chat.width <= VISION_MAX_WIDTH) chat else Bitmap.createScaledBitmap(
            chat, VISION_MAX_WIDTH, (chat.height * VISION_MAX_WIDTH.toFloat() / chat.width).toInt().coerceAtLeast(1), true,
        )
        return ByteArrayOutputStream().use { out ->
            scaled.compress(Bitmap.CompressFormat.JPEG, 85, out)
            out.toByteArray()
        }
    }

    /** Chat usually sits in the lower-left. Cropping cuts OCR cost and noise from the game HUD. */
    private fun cropChatArea(full: Bitmap): Bitmap {
        // Use the real capture width, not full.width: the reused frame bitmap may carry row padding.
        val top = (full.height * 0.52f).toInt()
        val w = (width * 0.72f).toInt().coerceAtLeast(1)
        val h = (full.height - top).coerceAtLeast(1)
        return Bitmap.createBitmap(full, 0, top, w.coerceAtMost(full.width), h)
    }

    private fun buildNotification(): Notification {
        val stop = PendingIntent.getService(
            this, 0,
            Intent(this, ScreenCaptureService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, Notifications.CH_STATUS)
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle("ChatGuard กำลังช่วยดูแลแชทในเกม")
            .setContentText("อ่านข้อความบนหน้าจอเพื่อประเมินความเสี่ยง")
            .addAction(Notification.Action.Builder(null as android.graphics.drawable.Icon?, "หยุด", stop).build())
            .setOngoing(true)
            .build()
    }

    private fun stopEverything() {
        running = false
        handler.removeCallbacks(tick)
        virtualDisplay?.release(); virtualDisplay = null
        imageReader?.close(); imageReader = null
        projection?.stop(); projection = null
        ocr.close()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() { thread.quitSafely(); super.onDestroy() }
    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val EXTRA_RESULT_CODE = "result_code"
        const val EXTRA_DATA = "data"
        const val EXTRA_PLATFORM = "platform"
        const val ACTION_STOP = "app.chatguard.STOP_CAPTURE"
        private const val FG_ID = 3001
        private const val INTERVAL_MS = 6000L
        private const val WINDOW = 12
        private const val VISION_MAX_WIDTH = 1024

        /** True while a capture session is live, so GameWatchService doesn't re-prompt. */
        @Volatile
        var running = false
            private set

        fun start(context: Context, resultCode: Int, data: Intent, platform: String) {
            val i = Intent(context, ScreenCaptureService::class.java)
                .putExtra(EXTRA_RESULT_CODE, resultCode)
                .putExtra(EXTRA_DATA, data)
                .putExtra(EXTRA_PLATFORM, platform)
            context.startForegroundService(i)
        }

        fun stop(context: Context) {
            context.startService(Intent(context, ScreenCaptureService::class.java).setAction(ACTION_STOP))
        }
    }
}
