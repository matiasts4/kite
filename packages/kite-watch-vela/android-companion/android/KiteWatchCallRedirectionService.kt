package com.kite.mobile.watch

import android.content.Intent
import android.net.Uri
import android.telecom.CallRedirectionService
import android.telecom.PhoneAccountHandle

/**
 * Optional zero-sideload fallback for Xiaomi Watch S4 (`M2425W1`) firmware
 * that blocks `.rpk` sideloading.
 *
 * Users save two Favorite Contacts on the watch:
 * - `*54831` -> Continuous Call mode (`Llamar`)
 * - `*54832` -> 1-Turn Dictation mode (`Hablar`)
 *
 * Dialing from the Watch S4 triggers Android's `CallRedirectionService`, which
 * cancels the PSTN call immediately and launches Kite's HFP/SCO voice session.
 */
class KiteWatchCallRedirectionService : CallRedirectionService() {

    companion object {
        const val SHORTCODE_CALL = "*54831"
        const val SHORTCODE_DICTATE = "*54832"
        const val ACTION_WATCH_VOICE_TRIGGER = "com.kite.mobile.action.WATCH_VOICE_TRIGGER"
        const val EXTRA_VOICE_MODE = "voiceMode"
    }

    override fun onPlaceCall(
        handle: Uri,
        initialPhoneAccount: PhoneAccountHandle,
        allowInteractiveResponse: Boolean
    ) {
        val dialed = handle.schemeSpecificPart?.trim() ?: ""
        when (dialed) {
            SHORTCODE_CALL -> {
                cancelCall()
                dispatchVoiceTrigger("call")
            }
            SHORTCODE_DICTATE -> {
                cancelCall()
                dispatchVoiceTrigger("dictate")
            }
            else -> placeCallUnmodified()
        }
    }

    private fun dispatchVoiceTrigger(mode: String) {
        val intent = Intent(ACTION_WATCH_VOICE_TRIGGER).apply {
            setPackage(packageName)
            putExtra(EXTRA_VOICE_MODE, mode)
        }
        sendBroadcast(intent)
    }
}
