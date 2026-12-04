package com.anonymous.bulwarkmobile

import android.os.Build
import android.view.View
import android.widget.Toast
import com.facebook.react.R
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.uimanager.UIManagerHelper

/**
 * Android's own tooltip for an icon-only button (src/lib/button-name). React
 * Native draws the button as a plain view and handles its touches in JS, so
 * Android never sees the long press. The text is the button's
 * accessibilityLabel, as a screen reader says it, and the tooltip belongs to
 * the button's window, so it also works in sheets and dialogs.
 */
class BulwarkTooltipModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
    override fun getName() = "BulwarkTooltip"

    /** Shows the name of the button that holds the touched view `reactTag`. */
    @ReactMethod
    fun show(reactTag: Double) {
        UiThreadUtil.runOnUiThread {
            val tag = reactTag.toInt()
            val touched = try {
                UIManagerHelper.getUIManagerForReactTag(reactApplicationContext, tag)?.resolveView(tag)
            } catch (e: Exception) {
                null
            }
            // The touch lands on the icon; the name is on the button around it.
            var button: View? = touched
            while (button != null && nameOf(button) == null) button = button.parent as? View
            val name = button?.let { nameOf(it) } ?: return@runOnUiThread
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) showTooltip(button, name)
            else Toast.makeText(button.context, name, Toast.LENGTH_SHORT).show()
        }
    }

    private fun nameOf(view: View): String? =
        (view.getTag(R.id.accessibility_label) as? String)?.takeIf { it.isNotBlank() }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.O)
    private fun showTooltip(button: View, name: String) {
        // JS has given the haptic, under the app's own setting.
        val haptics = button.isHapticFeedbackEnabled
        button.isHapticFeedbackEnabled = false
        button.tooltipText = name
        button.performLongClick()
        button.isHapticFeedbackEnabled = haptics
        // Clearing the text hides the tooltip; the next touch does too.
        button.postDelayed({ button.tooltipText = null }, SHOWN_MS)
    }

    private companion object {
        const val SHOWN_MS = 2000L
    }
}
