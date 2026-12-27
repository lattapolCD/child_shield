package app.chatguard.capture

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import android.os.PowerManager

/**
 * Picks capture settings for the device so the app keeps working on low-end phones while the
 * child plays a (heavy) game. Decided once at capture start from RAM / CPU cores, then adjusted
 * at run time from the measured OCR time and the thermal state (Android 10+).
 *
 * Tiers (by total RAM, or ActivityManager.isLowRamDevice):
 *   LOW  (< 4 GB or low-RAM flag or <= 4 cores): capture at ~0.5x, CPU duty cap 40%
 *   MID  (4-6 GB):                               capture at ~0.75x, CPU duty cap 60%
 *   HIGH (> 6 GB):                               capture at 1x, CPU duty cap 80%
 * All tiers poll every 250 ms: a poll is only grab + text-profile diff (a few ms); the expensive
 * OCR runs only when new text appears, and only on that band, so the duty cap rarely kicks in.
 */
class DeviceProfile private constructor(
    val tier: Tier,
    /** Scale of the virtual display vs. the real screen. Smaller = less copying and less OCR work. */
    val captureScale: Float,
    /** Target capture period in VISION_MODE. */
    val baseIntervalMs: Long,
    /**
     * Max share of one CPU core the OCR loop may use (0..1). After a frame that took T ms we wait
     * at least T * (1 - duty) / duty, so the game keeps most of the CPU on slow phones.
     */
    val maxDuty: Float,
) {
    enum class Tier { LOW, MID, HIGH }

    /** Delay before the next capture, given how long this one took and the current heat. */
    fun nextDelayMs(context: Context, elapsedMs: Long): Long {
        val dutyWait = (elapsedMs * (1f - maxDuty) / maxDuty).toLong()
        var delay = maxOf(baseIntervalMs - elapsedMs, dutyWait, 0L)
        // Back off when the phone is hot: protects the device and the game's frame rate.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val pm = context.getSystemService(PowerManager::class.java)
            when (pm?.currentThermalStatus ?: PowerManager.THERMAL_STATUS_NONE) {
                PowerManager.THERMAL_STATUS_MODERATE -> delay = maxOf(delay, baseIntervalMs * 2)
                PowerManager.THERMAL_STATUS_SEVERE -> delay = maxOf(delay, baseIntervalMs * 4)
                PowerManager.THERMAL_STATUS_CRITICAL,
                PowerManager.THERMAL_STATUS_EMERGENCY,
                PowerManager.THERMAL_STATUS_SHUTDOWN -> delay = maxOf(delay, 5_000L)
                else -> Unit
            }
        }
        return delay
    }

    override fun toString() =
        "DeviceProfile($tier scale=$captureScale interval=${baseIntervalMs}ms duty=$maxDuty sdk=${Build.VERSION.SDK_INT})"

    companion object {
        /** Never capture narrower than this: Tesseract needs readable glyphs for Thai. */
        private const val MIN_CAPTURE_WIDTH = 720

        fun detect(context: Context, screenWidth: Int): DeviceProfile {
            val am = context.getSystemService(ActivityManager::class.java)
            val mem = ActivityManager.MemoryInfo().also { am.getMemoryInfo(it) }
            val gb = mem.totalMem / (1024.0 * 1024 * 1024)
            val cores = Runtime.getRuntime().availableProcessors()
            val tier = when {
                am.isLowRamDevice || gb < 3.6 || cores <= 4 -> Tier.LOW // "4 GB" phones report ~3.6-3.8
                gb < 5.6 -> Tier.MID
                else -> Tier.HIGH
            }
            val wanted = when (tier) { Tier.LOW -> 0.5f; Tier.MID -> 0.75f; Tier.HIGH -> 1f }
            val minScale = (MIN_CAPTURE_WIDTH.toFloat() / screenWidth).coerceAtMost(1f)
            return when (tier) {
                Tier.LOW -> DeviceProfile(tier, maxOf(wanted, minScale), 250L, 0.4f)
                Tier.MID -> DeviceProfile(tier, maxOf(wanted, minScale), 250L, 0.6f)
                Tier.HIGH -> DeviceProfile(tier, maxOf(wanted, minScale), 250L, 0.8f)
            }
        }
    }
}
