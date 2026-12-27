package app.chatguard.capture

import android.graphics.Bitmap
import kotlin.math.abs

/**
 * Finds the band of the chat crop that holds the NEWEST text, so tier-1 OCR reads only that small
 * band instead of the whole chat box (the main cost on low-end phones).
 *
 * In-game chat adds new messages at the BOTTOM of the box. So when the text changes, we OCR only
 * the last [linesToRead] text lines. Lines are found from a per-row "text profile": how many times
 * the row flips from dark to bright (chat text is light on a dark translucent box). Text strokes
 * flip dozens of times per row; a solid bright game object (a coin, a sky patch) flips only at its
 * edges, so the profile ignores most of the game scene and its motion.
 *
 * History: a first version tried to detect the scroll offset and OCR the revealed rows. On the
 * Android 10 emulator the scroll match rarely held (6/50 frames), so most frames OCR'd ~55% of the
 * box (~530 ms) and Tesseract misread the long band, delaying a grooming hit by ~7 s.
 *
 * Returns null when the text did not change (skip OCR), otherwise the band in crop pixel rows.
 */
class TextBand(
    private val linesToRead: Int = 2,
    /** Rows are sampled every [rowStep] px; columns every [colStep] px. */
    private val rowStep: Int = 2,
    private val colStep: Int = 1,
    /** Luma above this counts as a text pixel. White and yellow chat text both pass. */
    private val textLuma: Int = 185,
) {
    private var prev: IntArray? = null

    data class Band(val top: Int, val bottom: Int, val reason: String)

    fun detect(chat: Bitmap): Band? {
        val prof = profile(chat)
        val old = prev
        prev = prof
        val n = prof.size
        val h = chat.height
        if (old != null && old.size == n) {
            val total = prof.sum().coerceAtLeast(1)
            // Ignore tiny differences: anti-aliasing and background bleeding through the box.
            val noise = (total * 0.02).toInt() + n
            var d = 0
            for (i in 0 until n) d += abs(prof[i] - old[i])
            if (d <= noise) return null
        }

        val lines = textLines(prof, chat.width)
        if (lines.isEmpty()) return null
        val last = lines.takeLast(linesToRead)
        val pitch = (last.last().second - last.last().first + 1).coerceAtLeast(4)
        val margin = pitch / 3 + 1 // a little air so tone marks / descenders are not clipped
        val top = ((last.first().first - margin).coerceAtLeast(0)) * rowStep
        val bottom = ((last.last().second + 1 + margin) * rowStep).coerceAtMost(h)
        return Band(top, bottom, "last ${last.size}/${lines.size} lines")
    }

    /**
     * Groups "ink" rows into text lines (in sampled-row units, inclusive). Thai stacks vowel and
     * tone marks above/below the base glyphs with small gaps, so thin groups are merged into the
     * neighbouring line instead of counting as lines of their own.
     */
    private fun textLines(prof: IntArray, width: Int): List<Pair<Int, Int>> {
        val minInk = 4 // dark->bright flips; a few glyph strokes, more than any blob edge
        val raw = ArrayList<IntArray>()
        var start = -1
        var gap = 0
        for (y in prof.indices) {
            if (prof[y] >= minInk) {
                if (start < 0) start = y
                gap = 0
            } else if (start >= 0) {
                gap++
                if (gap > 1) { raw += intArrayOf(start, y - gap); start = -1; gap = 0 }
            }
        }
        if (start >= 0) raw += intArrayOf(start, prof.size - 1)
        if (raw.isEmpty()) return emptyList()

        val tallest = raw.maxOf { it[1] - it[0] + 1 }
        val merged = ArrayList<IntArray>()
        for (g in raw) {
            val tall = g[1] - g[0] + 1
            val prevG = merged.lastOrNull()
            if (prevG != null && (tall < tallest * 0.45 || prevG[1] - prevG[0] + 1 < tallest * 0.45) &&
                g[0] - prevG[1] <= tallest / 2
            ) {
                prevG[1] = g[1] // thin mark row (or previous was one): same line
            } else {
                merged += intArrayOf(g[0], g[1])
            }
        }
        return merged.map { it[0] to it[1] }
    }

    private fun profile(b: Bitmap): IntArray {
        val w = b.width
        val rows = b.height / rowStep
        val out = IntArray(rows)
        val line = IntArray(w)
        for (r in 0 until rows) {
            b.getPixels(line, 0, w, 0, r * rowStep, w, 1)
            var c = 0
            var wasBright = false
            var x = 0
            while (x < w) {
                val p = line[x]
                val luma = (((p shr 16) and 0xff) * 299 + ((p shr 8) and 0xff) * 587 + (p and 0xff) * 114) / 1000
                val bright = luma > textLuma
                if (bright && !wasBright) c++
                wasBright = bright
                x += colStep
            }
            out[r] = c
        }
        return out
    }
}
