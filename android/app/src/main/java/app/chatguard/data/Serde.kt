package app.chatguard.data

import org.json.JSONArray
import org.json.JSONObject

/** Serializes a conversation window to/from JSON so it can ride through WorkManager Data. */
object Serde {
    fun encodeLines(lines: List<ChatLine>): String {
        val arr = JSONArray()
        for (l in lines) {
            arr.put(JSONObject().put("sender", l.sender).put("text", l.text).put("timeIso", l.timeIso))
        }
        return arr.toString()
    }

    fun decodeLines(s: String): List<ChatLine> {
        val arr = JSONArray(s)
        return List(arr.length()) {
            val o = arr.getJSONObject(it)
            ChatLine(o.getString("sender"), o.getString("text"), o.getString("timeIso"))
        }
    }
}
