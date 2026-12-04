package com.anonymous.bulwarkmobile

import androidx.activity.BackEventCompat
import androidx.activity.OnBackPressedCallback
import androidx.activity.findViewTreeOnBackPressedDispatcherOwner
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.UIManagerHelper

/**
 * Predictive back for the app's own overlays (side drawers, dialogs, alerts),
 * each in its own Modal window. JS names a view inside the overlay; while the
 * overlay is open, the Back gesture's progress goes to JS as "bulwarkBack"
 * events (src/lib/predictive-back), which move the overlay with the finger.
 * When the gesture completes, Back goes on to the window's own handler, the
 * Modal's onRequestClose. Progress comes on Android 14 and newer; before that
 * Back arrives as a plain "commit".
 */
class BulwarkBackModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
    override fun getName() = "BulwarkBack"

    private val callbacks = HashMap<Int, OnBackPressedCallback>()
    // Unwatched before its view was found: stop looking.
    private val cancelled = HashSet<Int>()

    // For NativeEventEmitter.
    @ReactMethod
    fun addListener(eventName: String) = Unit

    @ReactMethod
    fun removeListeners(count: Double) = Unit

    @ReactMethod
    fun watch(id: Double, reactTag: Double) {
        UiThreadUtil.runOnUiThread {
            cancelled.remove(id.toInt())
            attach(id.toInt(), reactTag.toInt(), 0)
        }
    }

    // The overlay's view can reach its window a frame or two after JS asks.
    private fun attach(key: Int, tag: Int, attempt: Int) {
        if (callbacks.containsKey(key) || cancelled.remove(key)) return
        val view = try {
            UIManagerHelper.getUIManagerForReactTag(reactApplicationContext, tag)?.resolveView(tag)
        } catch (e: Exception) {
            null
        }
        // The Modal's ComponentDialog, not the activity: only overlays are watched.
        val owner = view?.findViewTreeOnBackPressedDispatcherOwner()
        if (owner == null) {
            if (attempt < 10) UiThreadUtil.runOnUiThread({ attach(key, tag, attempt + 1) }, 32)
            return
        }
        if (owner === reactApplicationContext.currentActivity) return
        val dispatcher = owner.onBackPressedDispatcher
        val callback = object : OnBackPressedCallback(true) {
            override fun handleOnBackStarted(backEvent: BackEventCompat) =
                send(key, "start", backEvent.progress, backEvent.swipeEdge)

            override fun handleOnBackProgressed(backEvent: BackEventCompat) =
                send(key, "progress", backEvent.progress, backEvent.swipeEdge)

            override fun handleOnBackCancelled() = send(key, "cancel", 0f, 0)

            override fun handleOnBackPressed() {
                send(key, "commit", 1f, 0)
                // On to the Modal's own handler (onRequestClose).
                isEnabled = false
                dispatcher.onBackPressed()
                isEnabled = true
            }
        }
        dispatcher.addCallback(owner, callback)
        callbacks[key] = callback
    }

    /**
     * Whether JS would take Back now (src/lib/back-claim). While it would not,
     * the activity leaves Back to Android, which on Android 14 and newer
     * previews going to the home screen (MainActivity.applyBackClaim).
     */
    @ReactMethod
    fun setBackClaimed(claimed: Boolean) {
        UiThreadUtil.runOnUiThread { MainActivity.setBackClaimed(claimed) }
    }

    // A reload or teardown: JS can't say anything until it is back, so it takes Back.
    override fun invalidate() {
        UiThreadUtil.runOnUiThread { MainActivity.setBackClaimed(true) }
        super.invalidate()
    }

    @ReactMethod
    fun unwatch(id: Double) {
        UiThreadUtil.runOnUiThread {
            val callback = callbacks.remove(id.toInt())
            if (callback != null) callback.remove() else cancelled.add(id.toInt())
        }
    }

    private fun send(id: Int, phase: String, progress: Float, edge: Int) {
        val event = Arguments.createMap().apply {
            putInt("id", id)
            putString("phase", phase)
            putDouble("progress", progress.toDouble())
            putInt("edge", edge)
        }
        reactApplicationContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit("bulwarkBack", event)
    }
}
