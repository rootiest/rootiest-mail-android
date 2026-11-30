package com.anonymous.bulwarkmobile

import android.app.ActivityManager
import android.content.Context
import android.os.Build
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
 * `systemPalette` (Android 12 and newer) is the device's Material You tonal
 * palettes, taken from the wallpaper: accent1-3 and neutral1-2, each shade
 * 0 (white) to 1000 (black) as "#rrggbb" (src/theme/material-you).
 */
class BulwarkBuildModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
    override fun getName() = "BulwarkBuild"

    override fun getConstants(): Map<String, Any> = buildMap {
        put("distribution", BuildConfig.DISTRIBUTION)
        put("fcmAvailable", BuildConfig.FCM_AVAILABLE)
        put("versionName", BuildConfig.VERSION_NAME)
        put("lowMemory", lowMemory())
        systemPalette()?.let { put("systemPalette", it) }
    }

    private fun systemPalette(): Map<String, Map<String, String>>? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return null
        val res = reactApplicationContext.resources
        return try {
            PALETTES.associateWith { name ->
                SHADES.associate { shade ->
                    val id = res.getIdentifier("system_${name}_$shade", "color", "android")
                    shade.toString() to String.format("#%06x", 0xFFFFFF and res.getColor(id, null))
                }
            }
        } catch (e: Exception) {
            null
        }
    }

    private fun lowMemory(): Boolean {
        val am = reactApplicationContext.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return false
        if (am.isLowRamDevice) return true
        val info = ActivityManager.MemoryInfo()
        am.getMemoryInfo(info)
        return info.totalMem in 1 until LOW_MEMORY_BYTES
    }

    private companion object {
        const val LOW_MEMORY_BYTES = 3L * 1024 * 1024 * 1024
        val PALETTES = listOf("accent1", "accent2", "accent3", "neutral1", "neutral2")
        val SHADES = listOf(0, 10, 50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000)
    }
}
