package app.chatguard.data

/** One message pulled from a chat-app notification. */
data class ChatLine(val sender: String, val text: String, val timeIso: String)

/** Result of /v1/analyze that the device acts on. */
data class RiskResult(
    val riskLevel: Int,          // 0..3
    val action: String,          // "summarize" | "alert"
    val severity: String,
    val categories: List<String>,
    val summary: String,
    val urgent: Boolean,
    val sha256: String,
    val analyzedAtIso: String,
)

/** A stored alert shown in the parent inbox. Holds the evidence snippet. */
data class AlertRecord(
    val id: String,
    val conversation: String,    // package + top sender, e.g. "Discord · darkking99"
    val riskLevel: Int,
    val categories: List<String>,
    val summary: String,
    val lines: List<ChatLine>,   // the evidence
    val sha256: String,
    val createdAtIso: String,
    val childChoice: String,     // "pending" | "acknowledged" | "blocked"
    val source: String = "cloud", // "cloud" (confirmed by LLM) | "preliminary" (on-device, awaiting confirm)
)

object Categories {
    /** Thai labels for the category ids the backend returns. */
    val TH = mapOf(
        "insult_bullying" to "ด่าทอ / กลั่นแกล้ง",
        "threat_violence" to "ข่มขู่ทำร้าย",
        "sexual_harassment" to "คุกคามทางเพศ",
        "grooming" to "ตีสนิทหวังผล (grooming)",
        "sextortion" to "แบล็กเมล์ด้วยภาพ",
        "doxxing" to "เปิดเผยข้อมูลส่วนตัว",
        "scam" to "หลอกลวง",
        "self_harm" to "เสี่ยงทำร้ายตัวเอง",
        "none" to "ไม่พบ",
    )
    fun th(id: String): String = TH[id] ?: id
}
