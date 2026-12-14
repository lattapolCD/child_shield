package app.chatguard.data

import java.security.MessageDigest

object Security {
    // A fixed app salt is enough to stop casual reading of a 4-6 digit PIN in shared prefs.
    // For production use the Android Keystore + a per-install random salt.
    private const val SALT = "chatguard.v1.pin"

    fun hashPin(pin: String): String = sha256("$SALT:$pin")

    fun sha256(input: String): String {
        val md = MessageDigest.getInstance("SHA-256")
        return md.digest(input.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
    }
}
