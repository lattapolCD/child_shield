package app.chatguard.data

import app.chatguard.BuildConfig
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/** Calls the backend POST /v1/analyze. Runs on a background thread (blocking OkHttp call). */
class AnalyzeApi(private val baseUrl: String = BuildConfig.ANALYZE_BASE_URL) {

    private val client = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build()

    private val json = "application/json".toMediaType()

    fun analyze(childName: String, platform: String, lines: List<ChatLine>): RiskResult {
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
            .url("$baseUrl/v1/analyze")
            .post(body.toRequestBody(json))
            .build()

        client.newCall(req).execute().use { res ->
            val text = res.body?.string() ?: error("empty response")
            if (!res.isSuccessful) error("analyze failed: HTTP ${res.code}")
            val o = JSONObject(text)
            val a = o.getJSONObject("analysis")
            val cats = a.getJSONArray("categories").let { arr ->
                List(arr.length()) { arr.getString(it) }
            }
            return RiskResult(
                riskLevel = o.getInt("riskLevel"),
                action = o.getString("action"),
                severity = a.getString("severity"),
                categories = cats,
                summary = a.getString("summary"),
                urgent = a.getBoolean("urgent"),
                sha256 = o.getJSONObject("evidence").getString("sha256"),
                analyzedAtIso = o.getJSONObject("evidence").getString("analyzedAt"),
            )
        }
    }
}
