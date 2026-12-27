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

/**
 * A metadata-only event read back from the server (GET /v1/events) — for example chat captured by
 * the Roblox ingest in an experience the operator owns.
 *
 * There is deliberately no message text in it. Evidence stays where it was captured, so a card built
 * from one of these says what kind of risk was seen and when, and nothing a parent can read as a
 * transcript. Local [AlertRecord]s are the ones that carry the chat.
 */
data class ServerEvent(
    val id: String,
    val atIso: String,
    val platform: String,
    val conversationId: String,
    val riskLevel: Int,
    val severity: String,
    val categories: List<String>,
    val urgent: Boolean,
    val sha256: String,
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
