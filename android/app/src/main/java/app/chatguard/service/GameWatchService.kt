package app.chatguard.service

import android.accessibilityservice.AccessibilityService
import android.view.accessibility.AccessibilityEvent
import app.chatguard.Notifications
import app.chatguard.capture.ScreenCaptureService

/**
 * Accessibility service used purely as a foreground-app detector (it does not read content). When
 * the child opens a watched game it suggests starting screen capture; when they leave, it stops
 * capture so OCR runs only while a watched game is on screen — the main battery saving.
 *
 * Screen capture itself can't be started silently (MediaProjection needs a one-time user gesture),
 * so entering a game posts a one-tap suggestion rather than starting capture automatically. Chat
 * apps are handled separately (ChatNotificationListener), so they are not in this list.
 *
 * The user must enable this in Settings > Accessibility; it cannot turn itself on. That, plus a
 * clear Play Console declaration of the child-safety purpose, is what keeps it overt.
 */
class GameWatchService : AccessibilityService() {

    private val watchedGames = mapOf(
        "com.roblox.client" to "Roblox",
        "com.dts.freefireth" to "Free Fire",
        "com.garena.game.kgvn" to "ROV",
        "com.mojang.minecraftpe" to "Minecraft",
    )

    private var currentPkg: String? = null

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null || event.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return
        val pkg = event.packageName?.toString() ?: return

        // Ignore sub-windows that aren't a real foreground app switch (keyboard, system UI, self).
        if (pkg == packageName || pkg.contains("inputmethod") || pkg.contains("systemui")) return
        if (pkg == currentPkg) return

        val wasInGame = currentPkg in watchedGames
        val nowInGame = pkg in watchedGames
        currentPkg = pkg

        when {
            nowInGame && !wasInGame -> onEnterGame(pkg)
            wasInGame && !nowInGame -> onLeaveGame()
        }
    }

    private fun onEnterGame(pkg: String) {
        if (ScreenCaptureService.running) return // already watching
        Notifications.showCaptureSuggestion(this, watchedGames[pkg] ?: "เกม")
    }

    private fun onLeaveGame() {
        if (ScreenCaptureService.running) ScreenCaptureService.stop(this)
    }

    override fun onInterrupt() {}
}
