package app.chatguard.capture

import app.chatguard.data.ChatLine
import java.time.Instant

/**
 * Turns a block of OCR text into chat lines, and remembers recent lines so the same message
 * read from several frames is not sent twice. OCR is noisy, so this is best-effort: short or
 * garbled lines are dropped, and a line is kept as one message whether or not a sender is found.
 */
class ChatTextParser(private val memory: Int = 60) {

    private val recent = ArrayDeque<String>()
    private val recentSet = HashSet<String>()

    // "name: message" (sender up to 20 chars). OCR often misses this, so it is optional.
    private val senderRe = Regex("^([^:：]{1,20})[:：]\\s*(.+)$")

    /** New lines seen in this frame (not seen recently), as ChatLine. */
    fun newLines(ocrText: String): List<ChatLine> {
        val out = ArrayList<ChatLine>()
        for (raw in ocrText.split('\n')) {
            val line = raw.trim()
            if (!looksLikeMessage(line)) continue
            val norm = normalize(line)
            if (norm in recentSet) continue
            remember(norm)

            val m = senderRe.find(line)
            out += if (m != null) {
                ChatLine(m.groupValues[1].trim(), m.groupValues[2].trim(), Instant.now().toString())
            } else {
                ChatLine("(ในเกม)", line, Instant.now().toString())
            }
        }
        return out
    }

    private fun looksLikeMessage(line: String): Boolean {
        if (line.length < 3) return false
        // Need at least a few letters; skip lines that are mostly digits/symbols (scores, timers).
        val letters = line.count { it.isLetter() }
        return letters >= 3
    }

    private fun normalize(s: String) = s.lowercase().replace(Regex("\\s+"), " ")

    private fun remember(norm: String) {
        if (recentSet.add(norm)) {
            recent.addLast(norm)
            while (recent.size > memory) recentSet.remove(recent.removeFirst())
        }
    }
}
