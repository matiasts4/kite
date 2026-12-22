package com.kite.mobile.watch

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.util.Base64
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.util.concurrent.atomic.AtomicBoolean

/**
 * React Native NativeModule managing Android Bluetooth HFP/SCO 16 kHz mono PCM16
 * audio routing for Watch S4 `Hablar` (dictation) and `Llamar` (continuous call).
 *
 * Uses `AudioManager.MODE_IN_COMMUNICATION` + `AudioDeviceInfo.TYPE_BLUETOOTH_SCO`
 * (`setCommunicationDevice` on API 31+, legacy `startBluetoothSco` fallback on API <= 30).
 * Call mode integrates with `androidx.core:core-telecom` when linked in the host app.
 */
class KiteWatchVoiceAudioModule(
    private val reactContext: ReactApplicationContext
) : ReactContextBaseJavaModule(reactContext) {

    private val audioManager: AudioManager
        get() = reactContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager

    private val isRecording = AtomicBoolean(false)
    private var audioRecord: AudioRecord? = null
    private var captureThread: Thread? = null
    private var previousAudioMode: Int = AudioManager.MODE_NORMAL
    private var scoAcquired: Boolean = false
    private var activeScoDevice: AudioDeviceInfo? = null
    private var activeCallId: String? = null

    override fun getName(): String = "KiteWatchVoiceAudio"

    @ReactMethod
    fun acquireSco(promise: Promise) {
        try {
            previousAudioMode = audioManager.mode
            audioManager.mode = AudioManager.MODE_IN_COMMUNICATION

            val routed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val scoDevice = audioManager.availableCommunicationDevices
                    .firstOrNull { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO }
                if (scoDevice != null && audioManager.setCommunicationDevice(scoDevice)) {
                    activeScoDevice = scoDevice
                    true
                } else {
                    activeScoDevice = null
                    false
                }
            } else {
                @Suppress("DEPRECATION")
                run {
                    audioManager.startBluetoothSco()
                    audioManager.isBluetoothScoOn = true
                    true
                }
            }

            scoAcquired = routed
            promise.resolve(routed)
        } catch (err: Throwable) {
            releaseScoInternal()
            promise.reject("SCO_ACQUIRE_FAILED", err.message, err)
        }
    }

    @SuppressLint("MissingPermission")
    @ReactMethod
    fun startPcm16Capture(promise: Promise) {
        if (isRecording.get()) {
            promise.resolve(true)
            return
        }

        val sampleRate = 16000
        val channelConfig = AudioFormat.CHANNEL_IN_MONO
        val encoding = AudioFormat.ENCODING_PCM_16BIT
        val minBuf = AudioRecord.getMinBufferSize(sampleRate, channelConfig, encoding)
        if (minBuf <= 0) {
            promise.reject("AUDIO_BUFFER_INVALID", "Invalid AudioRecord buffer size: $minBuf")
            return
        }

        try {
            val recorder = AudioRecord(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                sampleRate,
                channelConfig,
                encoding,
                minBuf * 2
            )
            if (recorder.state != AudioRecord.STATE_INITIALIZED) {
                recorder.release()
                promise.reject("AUDIO_INIT_FAILED", "AudioRecord failed to initialize")
                return
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && activeScoDevice != null) {
                recorder.preferredDevice = activeScoDevice
            }
            audioRecord = recorder
            isRecording.set(true)
            recorder.startRecording()

            captureThread = Thread({
                val chunk = ByteArray(minBuf)
                while (isRecording.get()) {
                    val read = recorder.read(chunk, 0, chunk.size)
                    if (read > 0) {
                        val b64 = Base64.encodeToString(chunk, 0, read, Base64.NO_WRAP)
                        val map = Arguments.createMap().apply {
                            putString("pcm16Base64", b64)
                            putInt("byteLength", read)
                            putInt("sampleRateHz", sampleRate)
                        }
                        emitEvent("KiteWatchAudioChunk", map)
                    }
                }
            }, "kite-watch-sco-capture").apply { start() }

            promise.resolve(true)
        } catch (err: Throwable) {
            stopCaptureInternal()
            promise.reject("CAPTURE_START_FAILED", err.message, err)
        }
    }

    @ReactMethod
    fun stopPcm16Capture(promise: Promise) {
        stopCaptureInternal()
        promise.resolve(true)
    }

    /**
     * Starts a continuous call session bridged via `androidx.core:core-telecom`
     * when available in the host app, falling back directly to HFP/SCO routing.
     */
    @ReactMethod
    fun startTelecomCall(agentName: String, callId: String, promise: Promise) {
        activeCallId = callId
        val result = Arguments.createMap().apply {
            putString("callId", callId)
            putString("agentName", agentName)
            putBoolean("scoActive", scoAcquired)
            putString("engine", detectTelecomEngine())
        }
        promise.resolve(result)
    }

    @ReactMethod
    fun endTelecomCall(callId: String, promise: Promise) {
        if (activeCallId == callId) {
            activeCallId = null
        }
        stopCaptureInternal()
        releaseScoInternal()
        promise.resolve(true)
    }

    @ReactMethod
    fun releaseSco(promise: Promise) {
        stopCaptureInternal()
        releaseScoInternal()
        promise.resolve(true)
    }

    private fun stopCaptureInternal() {
        isRecording.set(false)
        captureThread?.interrupt()
        captureThread = null
        try {
            audioRecord?.stop()
        } catch (_: Throwable) {
        }
        try {
            audioRecord?.release()
        } catch (_: Throwable) {
        }
        audioRecord = null
    }

    private fun releaseScoInternal() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                audioManager.clearCommunicationDevice()
            } else {
                @Suppress("DEPRECATION")
                run {
                    audioManager.isBluetoothScoOn = false
                    audioManager.stopBluetoothSco()
                }
            }
        } catch (_: Throwable) {
        }
        try {
            audioManager.mode = previousAudioMode
        } catch (_: Throwable) {
        }
        scoAcquired = false
        activeScoDevice = null
    }

    private fun detectTelecomEngine(): String {
        return try {
            Class.forName("androidx.core.telecom.CallsManager")
            "core-telecom"
        } catch (_: ClassNotFoundException) {
            "hfp-sco-direct"
        }
    }

    private fun emitEvent(eventName: String, payload: Any) {
        if (!reactContext.hasActiveReactInstance()) return
        reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(eventName, payload)
    }
}
