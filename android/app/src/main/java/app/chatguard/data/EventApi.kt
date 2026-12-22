package app.chatguard.data

import app.chatguard.BuildConfig
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * Posts a metadata-only safety event to the server (/v1/events).
 *
 * Deliberately sends NO chat text and NO media — only the category/severity/level/time and the
 * evidence hash. The conversation itself stays on the device. This is the only thing that leaves
 * the phone when a risk is confirmed, which keeps the server side PDPA-friendly.
 */
class EventApi(private val baseUrl: String = BuildConfig.ANALYZE_BASE_URL) {

    private val client = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .build()

    private val json = "application/json".toMediaType()

    /** @param conversationId an opaque id (e.g. a hash) for the conversation — never its content. */
    fun post(conversationId: String, platform: String, result: RiskResult): Boolean {
        val cats = JSONArray().apply { result.categories.forEach { put(it) } }
        val body = JSONObject()
            .put("categories", cats)
            .put("severity", result.severity)
            .put("riskLevel", result.riskLevel)
            .put("urgent", result.urgent)
            .put("source", "text")
            .apply {
                if (platform.isNotBlank()) put("platform", platform)
                if (conversationId.isNotBlank()) put("conversationId", conversationId)
                if (result.sha256.isNotBlank()) put("sha256", result.sha256)
            }
            .toString()

        val req = Request.Builder()
            .url("$baseUrl/v1/events")
            .post(body.toRequestBody(json))
            .build()

        return client.newCall(req).execute().use { res -> res.isSuccessful }
    }
}
