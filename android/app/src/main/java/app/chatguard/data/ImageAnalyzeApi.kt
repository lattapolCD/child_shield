package app.chatguard.data

import app.chatguard.BuildConfig
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.time.Instant
import java.util.concurrent.TimeUnit

/** What /v1/analyze-image returns: the verdict plus the messages the vision model read. */
data class ImageRiskResult(val result: RiskResult, val lines: List<ChatLine>, val classifier: String)

/**
 * Calls the backend POST /v1/analyze-image with a JPEG of the chat area (VISION_MODE).
 * The vision model on the backend reads the screenshot itself, so no on-device OCR is needed.
 * Long read timeout: a local Qwen-VL on a laptop takes 40-80 s per image.
 */
class ImageAnalyzeApi(private val baseUrl: String = BuildConfig.ANALYZE_BASE_URL) {

    private val client = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(150, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()

    private val jpeg = "image/jpeg".toMediaType()

    /** Returns null when the backend found no chat text in the image (HTTP 422). */
    fun analyze(childName: String, platform: String, jpegBytes: ByteArray): ImageRiskResult? {
        val body = MultipartBody.Builder()
            .setType(MultipartBody.FORM)
            .addFormDataPart("image", "chat.jpg", jpegBytes.toRequestBody(jpeg))
            .apply {
                if (childName.isNotBlank()) addFormDataPart("me", childName)
                if (platform.isNotBlank()) addFormDataPart("platform", platform)
            }
            .build()

        val req = Request.Builder().url("$baseUrl/v1/analyze-image").post(body).build()

        client.newCall(req).execute().use { res ->
            val text = res.body?.string() ?: error("empty response")
            if (res.code == 422) return null
            if (!res.isSuccessful) error("analyze-image failed: HTTP ${res.code}")
            val o = JSONObject(text)
            val a = o.getJSONObject("analysis")
            val cats = a.getJSONArray("categories").let { arr -> List(arr.length()) { arr.getString(it) } }
            val ev = o.getJSONObject("evidence")
            val result = RiskResult(
                riskLevel = o.getInt("riskLevel"),
                action = o.getString("action"),
                severity = a.getString("severity"),
                categories = cats,
                summary = a.getString("summary"),
                urgent = a.getBoolean("urgent"),
                sha256 = ev.getString("sha256"),
                analyzedAtIso = ev.getString("analyzedAt"),
            )
            val now = Instant.now().toString()
            val msgs = o.getJSONArray("messages")
            val lines = List(msgs.length()) {
                val m = msgs.getJSONObject(it)
                ChatLine(m.getString("sender"), m.getString("text"), m.optString("time").ifBlank { now })
            }
            return ImageRiskResult(result, lines, o.optString("classifier"))
        }
    }
}
