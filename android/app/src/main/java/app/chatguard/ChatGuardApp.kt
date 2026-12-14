package app.chatguard

import android.app.Application

class ChatGuardApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Notifications.createChannels(this)
    }
}
