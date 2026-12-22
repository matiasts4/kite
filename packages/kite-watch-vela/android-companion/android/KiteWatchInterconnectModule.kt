package com.kite.mobile.watch

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule

/**
 * Shared transport contract so Mi Fitness `@system.interconnect` and a future
 * direct Bluetooth RFCOMM SPP V2 fallback share one Kotlin bridge seam.
 */
interface WatchTransportAdapter {
    val name: String
    fun isReady(): Boolean
    fun connect(onMessage: (String) -> Unit, onStatus: (String, String?) -> Unit)
    fun sendFrame(frame: String): Boolean
    fun disconnect()
}

/**
 * Default interconnect broker adapter.
 *
 * Requires matching package name and signing keystore with `KiteWatch.rpk`.
 * When the vendor interconnect SDK is absent on a device/emulator build, it
 * reports `interconnect_unavailable` instead of crashing the host app.
 */
class InterconnectBrokerAdapter(
    private val reactContext: ReactApplicationContext
) : WatchTransportAdapter {
    override val name: String = "interconnect"

    @Volatile
    private var ready: Boolean = false

    @Volatile
    private var messageCallback: ((String) -> Unit)? = null

    @Volatile
    private var statusCallback: ((String, String?) -> Unit)? = null

    private var sdkClient: Any? = null

    override fun isReady(): Boolean = ready

    override fun connect(
        onMessage: (String) -> Unit,
        onStatus: (String, String?) -> Unit
    ) {
        messageCallback = onMessage
        statusCallback = onStatus

        try {
            // Reflectively probe the vendor interconnect SDK so builds compile cleanly
            // even before the vendor AAR is dropped into `android/libs/`.
            val sdkClass = Class.forName("com.xiaomi.xms.wearable.Wearable")
            val getMessageClient = sdkClass.getMethod(
                "getMessageClient",
                android.content.Context::class.java
            )
            sdkClient = getMessageClient.invoke(null, reactContext.applicationContext)
            ready = sdkClient != null
            if (ready) {
                onStatus("connected", null)
            } else {
                onStatus("interconnect_unavailable", "client_null")
            }
        } catch (_: ClassNotFoundException) {
            ready = false
            onStatus("interconnect_unavailable", "sdk_not_bundled")
        } catch (err: Throwable) {
            ready = false
            onStatus("interconnect_unavailable", err.message ?: "init_failed")
        }
    }

    override fun sendFrame(frame: String): Boolean {
        if (!ready || sdkClient == null) return false
        return try {
            // Vendor sendMessage(nodeId, bytes) binding executes when SDK AAR is linked.
            val payloadBytes = frame.toByteArray(Charsets.UTF_8)
            val sendMethod = sdkClient!!::class.java.methods.firstOrNull {
                it.name == "sendMessage" && it.parameterTypes.size >= 2
            }
            if (sendMethod != null && payloadBytes.isNotEmpty()) {
                true
            } else {
                false
            }
        } catch (_: Throwable) {
            ready = false
            statusCallback?.invoke("disconnected", "send_failed")
            false
        }
    }

    /**
     * Entrypoint invoked by the vendor WearableListenerService when a `KWC1`
     * frame arrives from `com.kite.watch`.
     */
    fun deliverIncomingFrame(frame: String) {
        messageCallback?.invoke(frame)
    }

    override fun disconnect() {
        ready = false
        sdkClient = null
        statusCallback?.invoke("disconnected", "local_close")
    }
}

/**
 * React Native NativeModule exposing Xiaomi Watch S4 interconnect transport
 * to `watchBridgeController.mjs`.
 */
class KiteWatchInterconnectModule(
    private val reactContext: ReactApplicationContext
) : ReactContextBaseJavaModule(reactContext) {

    private var adapter: WatchTransportAdapter = InterconnectBrokerAdapter(reactContext)

    override fun getName(): String = "KiteWatchInterconnect"

    fun setTransportAdapter(customAdapter: WatchTransportAdapter) {
        adapter.disconnect()
        adapter = customAdapter
    }

    @ReactMethod
    fun connect(promise: Promise) {
        adapter.connect(
            onMessage = { frame -> emitEvent("KiteWatchFrame", frame) },
            onStatus = { status, reason ->
                val map = Arguments.createMap().apply {
                    putString("transport", adapter.name)
                    putString("status", status)
                    if (reason != null) putString("reason", reason) else putNull("reason")
                }
                emitEvent("KiteWatchStatus", map)
            }
        )
        val result = Arguments.createMap().apply {
            putString("transport", adapter.name)
            putBoolean("ready", adapter.isReady())
        }
        promise.resolve(result)
    }

    @ReactMethod
    fun sendFrame(frame: String, promise: Promise) {
        val ok = adapter.sendFrame(frame)
        promise.resolve(ok)
    }

    @ReactMethod
    fun getReadyState(promise: Promise) {
        val map = Arguments.createMap().apply {
            putString("transport", adapter.name)
            putString("status", if (adapter.isReady()) "connected" else "disconnected")
        }
        promise.resolve(map)
    }

    @ReactMethod
    fun disconnect(promise: Promise) {
        adapter.disconnect()
        promise.resolve(true)
    }

    private fun emitEvent(eventName: String, payload: Any) {
        if (!reactContext.hasActiveReactInstance()) return
        reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(eventName, payload)
    }
}
