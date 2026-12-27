package app.chatguard.capture

import android.graphics.Bitmap
import kotlin.math.abs

/**
 * Cheap change detection for the chat crop: shrink to a tiny grayscale thumbnail and compare it
 * with the previous one. Used in VISION_MODE so an unchanged chat box is never sent to the
 * (slow, costly) vision model. Costs well under a millisecond per frame.
 */
class FrameDiff(
    private val w: Int = 48,
    private val h: Int = 24,
    /** Mean absolute gray difference (0-255) that counts as "changed". */
    private val threshold: Double = 6.0,
) {
    private var last: IntArray? = null

    fun changed(bitmap: Bitmap): Boolean {
        val thumb = Bitmap.createScaledBitmap(bitmap, w, h, true)
        val px = IntArray(w * h)
        thumb.getPixels(px, 0, w, 0, 0, w, h)
        if (thumb !== bitmap) thumb.recycle()
        for (i in px.indices) {
            val c = px[i]
            px[i] = (((c shr 16) and 0xff) * 299 + ((c shr 8) and 0xff) * 587 + (c and 0xff) * 114) / 1000
        }
        val prev = last
        last = px
        if (prev == null) return true
        var sum = 0L
        for (i in px.indices) sum += abs(px[i] - prev[i])
        return sum.toDouble() / px.size >= threshold
    }
}
