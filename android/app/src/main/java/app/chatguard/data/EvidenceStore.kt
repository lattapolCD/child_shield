package app.chatguard.data

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

/**
 * Persists alerts (level 2-3) and the low-risk digest (level 0-1) to app-private files.
 * Evidence never leaves the device in this prototype; sending it to a remote parent account
 * is a later step (see README) and must be an explicit, consented upload.
 */
class EvidenceStore(context: Context) {
    private val alertsFile = File(context.filesDir, "alerts.json")
    private val digestFile = File(context.filesDir, "digest.json")

    @Synchronized
    fun addAlert(
        conversation: String,
        result: RiskResult,
        lines: List<ChatLine>,
        childChoice: String,
    ): AlertRecord {
        val rec = AlertRecord(
            id = UUID.randomUUID().toString(),
            conversation = conversation,
            riskLevel = result.riskLevel,
            categories = result.categories,
            summary = result.summary,
            lines = lines,
            sha256 = result.sha256,
            createdAtIso = result.analyzedAtIso,
            childChoice = childChoice,
        )
        val arr = readArray(alertsFile)
        arr.put(alertToJson(rec))
        alertsFile.writeText(arr.toString())
        return rec
    }

    @Synchronized
    fun updateChildChoice(id: String, choice: String) {
        val arr = readArray(alertsFile)
        for (i in 0 until arr.length()) {
            val o = arr.getJSONObject(i)
            if (o.getString("id") == id) { o.put("childChoice", choice); break }
        }
        alertsFile.writeText(arr.toString())
    }

    @Synchronized
    fun alerts(): List<AlertRecord> {
        val arr = readArray(alertsFile)
        return List(arr.length()) { jsonToAlert(arr.getJSONObject(it)) }.sortedByDescending { it.createdAtIso }
    }

    /** Low-risk events are aggregated, not alerted. One counter per category per day. */
    @Synchronized
    fun addToDigest(result: RiskResult) {
        val day = result.analyzedAtIso.substringBefore("T")
        val root = if (digestFile.exists()) JSONObject(digestFile.readText()) else JSONObject()
        val dayObj = root.optJSONObject(day) ?: JSONObject().also { root.put(day, it) }
        val cats = if (result.categories.isEmpty()) listOf("none") else result.categories
        for (c in cats) dayObj.put(c, dayObj.optInt(c, 0) + 1)
        digestFile.writeText(root.toString())
    }

    @Synchronized
    fun digestForDay(day: String): Map<String, Int> {
        if (!digestFile.exists()) return emptyMap()
        val dayObj = JSONObject(digestFile.readText()).optJSONObject(day) ?: return emptyMap()
        return dayObj.keys().asSequence().associateWith { dayObj.getInt(it) }
    }

    private fun readArray(f: File): JSONArray = if (f.exists()) JSONArray(f.readText()) else JSONArray()

    private fun alertToJson(r: AlertRecord) = JSONObject().apply {
        put("id", r.id); put("conversation", r.conversation); put("riskLevel", r.riskLevel)
        put("categories", JSONArray(r.categories)); put("summary", r.summary)
        put("sha256", r.sha256); put("createdAtIso", r.createdAtIso); put("childChoice", r.childChoice)
        put("lines", JSONArray().apply {
            r.lines.forEach { put(JSONObject().put("sender", it.sender).put("text", it.text).put("timeIso", it.timeIso)) }
        })
    }

    private fun jsonToAlert(o: JSONObject) = AlertRecord(
        id = o.getString("id"),
        conversation = o.getString("conversation"),
        riskLevel = o.getInt("riskLevel"),
        categories = o.getJSONArray("categories").let { a -> List(a.length()) { a.getString(it) } },
        summary = o.getString("summary"),
        lines = o.getJSONArray("lines").let { a ->
            List(a.length()) {
                val l = a.getJSONObject(it)
                ChatLine(l.getString("sender"), l.getString("text"), l.getString("timeIso"))
            }
        },
        sha256 = o.getString("sha256"),
        createdAtIso = o.getString("createdAtIso"),
        childChoice = o.optString("childChoice", "pending"),
    )
}
