package app.chatguard.data

import app.chatguard.BuildConfig
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/** Verdict from the on-device screener stand-in (/v1/screen). */
data class ScreenVerdict(
    val riskLevel: Int,
    val risky: Boolean,
    val categories: List<String>,
)

/**
 * Tier 1b: the embedding screener. In the target architecture this runs on-device and no media
 * leaves the phone; today it calls the local service so the flow is wired end-to-end. It returns
 * only a verdict (risky? which categories?) — the explanation comes later from [AnalyzeApi].
 */
class ScreenApi(private val baseUrl: String = BuildConfig.ANALYZE_BASE_URL) {

    private val client = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build()

    private val json = "application/json".toMediaType()

    fun screen(childName: String, platform: String, lines: List<ChatLine>): ScreenVerdict {
        val msgs = JSONArray()
        for (l in lines) {
            msgs.put(JSONObject().put("sender", l.sender).put("text", l.text).put("time", l.timeIso))
        }
        val body = JSONObject()
            .put("messages", msgs)
            .apply {
                if (childName.isNotBlank()) put("me", childName)
                if (platform.isNotBlank()) put("platform", platform)
            }
            .toString()

        val req = Request.Builder()
            .url("$baseUrl/v1/screen")
            .post(body.toRequestBody(json))
            .build()

        client.newCall(req).execute().use { res ->
            val text = res.body?.string() ?: error("empty response")
            if (!res.isSuccessful) error("screen failed: HTTP ${res.code}")
            val o = JSONObject(text)
            val cats = o.optJSONObject("modalities")?.optJSONObject("text")
                ?.optJSONArray("categories")
                ?.let { arr -> List(arr.length()) { arr.getString(it) } }
                ?: emptyList()
            return ScreenVerdict(
                riskLevel = o.getInt("riskLevel"),
                risky = o.getBoolean("risky"),
                categories = cats,
            )
        }
    }
}
