package app.chatguard.data

import app.chatguard.BuildConfig
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

/**
 * Posts a metadata-only safety event to the server (/v1/events), and reads events back for the
 * guardian inbox.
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

    /**
     * @param conversationId an opaque id (e.g. a hash) for the conversation — never its content.
     * @param childId the enrolled child's opaque id; without it the event reaches no scoped guardian.
     * @param deviceToken sent as x-device-token when the server requires one.
     */
    fun post(
        conversationId: String,
        platform: String,
        result: RiskResult,
        childId: String = "",
        deviceToken: String = "",
    ): Boolean {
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
                if (childId.isNotBlank()) put("childId", childId)
                if (result.sha256.isNotBlank()) put("sha256", result.sha256)
            }
            .toString()

        val req = Request.Builder()
            .url("$baseUrl/v1/events")
            .apply { if (deviceToken.isNotBlank()) addHeader("x-device-token", deviceToken) }
            .post(body.toRequestBody(json))
            .build()

        return client.newCall(req).execute().use { res -> res.isSuccessful }
    }

    /**
     * Reads events the server holds, newest first. Pass the newest `atIso` already shown as
     * [sinceIso] to get only what is new.
     *
     * Throws on a network failure — the caller decides what an unreachable server looks like in the
     * UI. An empty list means "nothing to show", never "could not reach the server"; do not collapse
     * the two, or a parent sees a reassuring empty inbox while the backend is down.
     */
    fun fetch(sinceIso: String?, token: String): List<ServerEvent> {
        val url = StringBuilder("$baseUrl/v1/events?limit=100")
        if (!sinceIso.isNullOrBlank()) url.append("&since=").append(URLEncoder.encode(sinceIso, "UTF-8"))

        val req = Request.Builder().url(url.toString()).get()
            .apply { if (token.isNotBlank()) addHeader("x-guardian-token", token) }
            .build()

        return client.newCall(req).execute().use { res ->
            if (!res.isSuccessful) throw IllegalStateException("events HTTP ${res.code}")
            val arr = JSONObject(res.body?.string() ?: "{}").optJSONArray("events") ?: JSONArray()
            List(arr.length()) { i ->
                val o = arr.getJSONObject(i)
                val cats = o.optJSONArray("categories") ?: JSONArray()
                ServerEvent(
                    id = o.optString("id"),
                    atIso = o.optString("at"),
                    platform = o.optString("platform", ""),
                    conversationId = o.optString("conversationId", ""),
                    riskLevel = o.optInt("riskLevel", 0),
                    severity = o.optString("severity", "none"),
                    categories = List(cats.length()) { cats.getString(it) },
                    urgent = o.optBoolean("urgent", false),
                    sha256 = o.optString("sha256", ""),
                )
            }
        }
    }
}
