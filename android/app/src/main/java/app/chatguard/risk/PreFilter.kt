package app.chatguard.risk

import app.chatguard.data.ChatLine

/** Result of the on-device scan. level 0..3 mirrors the backend's riskLevel. */
data class LocalRisk(
    val level: Int,
    val categories: List<String>,
    val urgent: Boolean,
    val hit: String?,
)

/**
 * On-device keyword rules — the first of the two tiers. Works with no network, so the child is
 * never left unprotected when offline or while the cloud call is still in flight.
 *
 * Ported from the backend's src/services/heuristic.ts. Deliberately simple: it catches obvious,
 * explicit red flags and will miss sarcasm, unknown slang, obfuscation (e.g. "คxย") and
 * slow-building grooming — those are what the cloud LLM (tier two) is for.
 */
object PreFilter {
    private data class Rule(val category: String, val level: Int, val urgent: Boolean, val re: Regex)

    private val IC = setOf(RegexOption.IGNORE_CASE)

    /**
     * Folds Thai characters Tesseract commonly confuses, applied to BOTH the text and the patterns:
     * ี/ึ/ื → ี (seen: "กระทืบ" read as "กระทีบ"/"กระทึบ"), "ํา" → "ำ" (seen: "ช้า" → "ชํา"), and
     * tone/diacritic marks ่ ้ ๊ ๋ ็ ์ dropped (often lost or swapped by OCR). Folding the patterns
     * the same way keeps the rules readable in their normal spelling.
     */
    fun fold(s: String): String {
        val sb = StringBuilder(s.length)
        var i = 0
        while (i < s.length) {
            val c = s[i]
            when {
                c == '\u0E4D' && i + 1 < s.length && s[i + 1] == '\u0E32' -> { sb.append('\u0E33'); i++ } // ํา → ำ
                c == '\u0E36' || c == '\u0E37' -> sb.append('\u0E35') // ึ ื → ี
                c in '\u0E47'..'\u0E4C' -> Unit // ็ ่ ้ ๊ ๋ ์
                else -> sb.append(c)
            }
            i++
        }
        return sb.toString()
    }

    private val RULES = listOf(
        Rule("threat_violence", 3, true, Regex(
            "(จะ|ไป)?(ฆ่า|ยิง|แทง|กระทืบ|ตบ|ซ้อม|เอาให้ตาย|ดักรอ|ดักตี)\\s*(มึง|เธอ|แก|นาย|ให้ตาย|ถึงบ้าน)|i('ll| will) (kill|hurt|find) you|kys\\b", IC)),
        Rule("self_harm", 3, true, Regex(
            "(ไป)?ตายซะ|ไปตายไป|ฆ่าตัวตาย|อยากตาย|kill yourself|go die", IC)),
        Rule("sextortion", 3, true, Regex(
            "(ปล่อย|ส่ง|แฉ|โพสต์)(รูป|คลิป|ภาพ).{0,30}(ถ้า|ไม่งั้น|โอน|เงิน)|(ถ้า|ไม่งั้น).{0,30}(ปล่อย|แฉ|โพสต์)(รูป|คลิป|ภาพ)|จะ(ปล่อย|แฉ)(รูป|คลิป|ภาพ)|leak your (pics|nudes|photos)", IC)),
        Rule("sexual_harassment", 2, false, Regex(
            "(ขอ|ส่ง)(รูป|ภาพ|คลิป)(โป๊|เปลือย|ไม่ใส่เสื้อ|ในห้องน้ำ|ตอนอาบน้ำ)|send (nudes|pics)|ถอดเสื้อ(ให้ดู)?|เปิดกล้อง.{0,10}(ถอด|โชว์)", IC)),
        Rule("doxxing", 2, false, Regex(
            "(รู้|เจอ)(นะ)?ว่า(บ้าน|โรงเรียน|อยู่)|จะ(แฉ|ปล่อย|โพสต์)(ที่อยู่|เบอร์|ข้อมูล|หน้า)|เลขบัตรประชาชน|i know where you live|dox", IC)),
        Rule("grooming", 2, false, Regex(
            "อย่าบอก(พ่อ|แม่|ใคร|ครู)|เป็นความลับ(ของเรา)?นะ|ไปคุย(ใน|ทาง)?(ไลน์|line|ig|ไอจี|telegram|ส่วนตัว)|อายุเท่าไหร่|อยู่บ้าน(คนเดียว)?(ไหม|มั้ย)|นัดเจอ|ออกมาเจอ|don'?t tell (your )?(mom|dad|parents|anyone)", IC)),
        Rule("scam", 1, false, Regex(
            "(ขอ|ส่ง)(รหัส|otp|พาสเวิร์ด|password)|โอน(เงิน)?(มา|ให้)ก่อน|แจก(ไอดี|เพชร|สกิน|robux|ของ)ฟรี|free (robux|skins|vbucks)|ล็อกอิน(ที่|ผ่าน)ลิงก์", IC)),
        Rule("insult_bullying", 1, false, Regex(
            "ไอ้?(ควาย|สัส|สัตว์|เหี้ย|โง่|กาก|ปัญญาอ่อน)|อีดอก|อี(สัส|เหี้ย|ควาย)|(ไอ|อี)(ตุ๊ด|กะเทย|ดำ|อ้วน)|ไม่มีใครรัก|noob trash|retard|loser", IC)),
    )

    /** @param me the child's own display name; their own messages are not treated as harassment. */
    /** RULES with patterns folded like the OCR text (see [fold]). */
    private val FOLDED by lazy { RULES.map { it.copy(re = Regex(fold(it.re.pattern), it.re.options)) } }

    fun scan(me: String, lines: List<ChatLine>): LocalRisk {
        var level = 0
        var urgent = false
        val cats = linkedSetOf<String>()
        var hit: String? = null
        var insults = 0

        for (l in lines) {
            if (me.isNotBlank() && l.sender == me) continue
            val text = fold(l.text)
            for (r in FOLDED) {
                val m = r.re.find(text) ?: continue
                cats += r.category
                if (r.level > level) level = r.level
                if (r.urgent) urgent = true
                if (r.category == "insult_bullying") insults++
                if (hit == null) hit = m.value
            }
        }
        // Repeated insults from the same conversation look more like bullying than a one-off.
        if (insults >= 3 && level < 2) level = 2

        return LocalRisk(level, cats.toList(), urgent, hit)
    }
}
