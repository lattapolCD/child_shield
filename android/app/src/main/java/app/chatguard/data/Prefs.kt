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

    /**
     * Token for reading server-side safety events (GET /v1/events). The guardian types it into the
     * inbox instead of it being compiled in: a token in BuildConfig ships inside every APK and can
     * be read straight out of the file. Plain SharedPreferences is still not a secure store — move
     * this to EncryptedSharedPreferences before shipping.
     */
    var guardianToken: String
        get() = sp.getString("guardian_token", "") ?: ""
        set(v) = sp.edit().putString("guardian_token", v).apply()

    /**
     * Opaque id this child was given at enrollment. It goes on every event so the server can route
     * it to the right guardian; an event without one reaches no scoped guardian's inbox.
     * Not a name and not a UserId — those would put the child's identity in every event.
     */
    var childId: String
        get() = sp.getString("child_id", "") ?: ""
        set(v) = sp.edit().putString("child_id", v).apply()

    /**
     * Token the device sends when posting events (x-device-token), so a stranger can't inject a fake
     * alert. TODO: provision this during enrollment — there is no UI for it yet, so if the operator
     * sets DEVICE_TOKEN on the server, posting from this app starts failing with 401.
     */
    var deviceToken: String
        get() = sp.getString("device_token", "") ?: ""
        set(v) = sp.edit().putString("device_token", v).apply()

    /** Newest event timestamp already seen, so polling asks only for what is new. */
    var lastServerEventAt: String
        get() = sp.getString("last_server_event_at", "") ?: ""
        set(v) = sp.edit().putString("last_server_event_at", v).apply()

    fun setParentPin(pin: String) { parentPinHash = Security.hashPin(pin) }
    fun checkParentPin(pin: String): Boolean =
        parentPinHash.isNotEmpty() && Security.hashPin(pin) == parentPinHash
}
