package app.chatguard.data

import android.content.Context

/**
 * Local settings. Nothing here is secret enough for the keystore except the parent PIN,
 * which is stored only as a salted hash (see hashPin).
 */
class Prefs(context: Context) {
    private val sp = context.getSharedPreferences("chatguard", Context.MODE_PRIVATE)

    var onboarded: Boolean
        get() = sp.getBoolean("onboarded", false)
        set(v) = sp.edit().putBoolean("onboarded", v).apply()

    /** Child's display name in chats, so the analyzer knows who the possible victim is. */
    var childName: String
        get() = sp.getString("child_name", "") ?: ""
        set(v) = sp.edit().putString("child_name", v).apply()

    /** Package names of the chat apps the user chose to monitor. */
    var monitoredApps: Set<String>
        get() = sp.getStringSet("monitored_apps", emptySet()) ?: emptySet()
        set(v) = sp.edit().putStringSet("monitored_apps", v).apply()

    /** Senders the child chose to stop monitoring/alerting on (not a real block in the chat app). */
    var mutedSenders: Set<String>
        get() = sp.getStringSet("muted_senders", emptySet()) ?: emptySet()
        set(v) = sp.edit().putStringSet("muted_senders", v).apply()

    var parentPinHash: String
        get() = sp.getString("parent_pin_hash", "") ?: ""
        set(v) = sp.edit().putString("parent_pin_hash", v).apply()

    fun setParentPin(pin: String) { parentPinHash = Security.hashPin(pin) }
    fun checkParentPin(pin: String): Boolean =
        parentPinHash.isNotEmpty() && Security.hashPin(pin) == parentPinHash
}
