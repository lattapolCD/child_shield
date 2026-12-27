package app.chatguard.capture

import android.content.Context
import android.graphics.Bitmap
import com.googlecode.tesseract.android.TessBaseAPI
import java.io.File

/**
 * On-device OCR via Tesseract. Reads Thai + English, which is what in-game chat uses.
 *
 * Requires traineddata in assets/tessdata/ : tha.traineddata and eng.traineddata
 * (download the "best"/"fast" models from https://github.com/tesseract-ocr/tessdata ).
 * They are copied to filesDir/tessdata on first use. Nothing is sent off the device.
 */
class OcrEngine(private val context: Context) {

    private var tess: TessBaseAPI? = null

    @Synchronized
    fun ensureReady(): Boolean {
        if (tess != null) return true
        val dataParent = context.filesDir // must contain a "tessdata" subfolder
        val tessdata = File(dataParent, "tessdata").apply { mkdirs() }
        if (!copyIfMissing(tessdata, "tha.traineddata") || !copyIfMissing(tessdata, "eng.traineddata")) {
            return false // models not bundled yet
        }
        val api = TessBaseAPI()
        if (!api.init(dataParent.absolutePath, "tha+eng")) {
            api.recycle(); return false
        }
        // Treat the image as a block of text (chat lines).
        api.pageSegMode = TessBaseAPI.PageSegMode.PSM_AUTO
        tess = api
        return true
    }

    /**
     * Returns recognized text, or null if OCR is not ready. Safe to call off the main thread.
     * [singleBlock] skips Tesseract's page-layout analysis (PSM 6): faster, and right for a small
     * band of chat lines.
     */
    @Synchronized
    fun recognize(bitmap: Bitmap, singleBlock: Boolean = false): String? {
        val api = tess ?: return null
        api.pageSegMode = if (singleBlock) TessBaseAPI.PageSegMode.PSM_SINGLE_BLOCK else TessBaseAPI.PageSegMode.PSM_AUTO
        return try {
            api.setImage(bitmap)
            api.getUTF8Text()?.trim()
        } finally {
            api.clear()
        }
    }

    @Synchronized
    fun close() { tess?.recycle(); tess = null }

    private fun copyIfMissing(dir: File, name: String): Boolean {
        val out = File(dir, name)
        if (out.exists() && out.length() > 0) return true
        return try {
            context.assets.open("tessdata/$name").use { input ->
                out.outputStream().use { input.copyTo(it) }
            }
            true
        } catch (e: Exception) {
            false // asset not present
        }
    }
}
