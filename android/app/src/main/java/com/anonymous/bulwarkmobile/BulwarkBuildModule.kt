package com.anonymous.bulwarkmobile

import android.app.ActivityManager
import android.content.Context
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule

/**
 * Facts about this build that JS can't see on its own. `distribution` is the
 * product flavor (app/build.gradle): "github" for the sideloaded APK with its
 * own updater, "play" for the Google Play bundle, which must not update
 * itself (lib/platform-capabilities). `fcmAvailable` is false in a build
 * without a google-services.json for its package (the rootiest flavor until
 * it has a Firebase project), which can only push over UnifiedPush.
 * `versionName` is the build's own (the rootiest flavor adds "-r<revision>").
 * `lowMemory` is true on a phone Android calls low-RAM or with under 3 GB:
 * the main tabs then load when first opened instead of all at start-up
 * (Settings > Accessibility > Load all tabs at start-up).
 */
class BulwarkBuildModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
    override fun getName() = "BulwarkBuild"

    override fun getConstants(): Map<String, Any> = mapOf(
        "distribution" to BuildConfig.DISTRIBUTION,
        "fcmAvailable" to BuildConfig.FCM_AVAILABLE,
        "versionName" to BuildConfig.VERSION_NAME,
        "lowMemory" to lowMemory(),
    )

    private fun lowMemory(): Boolean {
        val am = reactApplicationContext.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return false
        if (am.isLowRamDevice) return true
        val info = ActivityManager.MemoryInfo()
        am.getMemoryInfo(info)
        return info.totalMem in 1 until LOW_MEMORY_BYTES
    }

    private companion object {
        const val LOW_MEMORY_BYTES = 3L * 1024 * 1024 * 1024
    }
}
