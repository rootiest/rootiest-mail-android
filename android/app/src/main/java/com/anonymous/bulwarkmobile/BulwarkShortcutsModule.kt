package com.anonymous.bulwarkmobile

import android.content.Intent
import android.net.Uri
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReactMethod

/**
 * The launcher shortcuts (long-press the app icon): New Email, Search,
 * Calendar, New Contact. JS sets them with labels in the app's language
 * (src/lib/app-shortcuts); each opens a deep link in this app's own
 * MainActivity, so another build that knows the same scheme isn't offered.
 */
class BulwarkShortcutsModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
    override fun getName() = "BulwarkShortcuts"

    @ReactMethod
    fun set(items: ReadableArray) {
        val context = reactApplicationContext
        val shortcuts = (0 until items.size()).mapNotNull { i ->
            val item = items.getMap(i) ?: return@mapNotNull null
            val id = item.getString("id") ?: return@mapNotNull null
            val label = item.getString("label") ?: return@mapNotNull null
            val url = item.getString("url") ?: return@mapNotNull null
            val icon = context.resources.getIdentifier(item.getString("icon"), "drawable", context.packageName)
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url), context, MainActivity::class.java)
            ShortcutInfoCompat.Builder(context, id)
                .setShortLabel(label)
                .setLongLabel(label)
                .setRank(i)
                .setIntent(intent)
                .apply { if (icon != 0) setIcon(IconCompat.createWithResource(context, icon)) }
                .build()
        }
        try {
            ShortcutManagerCompat.setDynamicShortcuts(context, shortcuts)
        } catch (e: Exception) {
            // Rate-limited or refused by the launcher: the shortcuts stay as they were.
        }
    }
}
