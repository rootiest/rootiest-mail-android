package com.anonymous.bulwarkmobile

import android.content.Intent
import android.net.Uri
import android.provider.Browser
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * Opens a web address in the browser, never in this app (src/lib/open-in-browser.ts).
 * Android finds the activity by the selector, an http address without a host,
 * and hands it the real address. Only browsers take every address; an app
 * that claims the links of one host, as this one does, doesn't match.
 */
class BulwarkBrowserModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
    override fun getName() = "BulwarkBrowser"

    @ReactMethod
    fun open(url: String, promise: Promise) {
        val uri = Uri.parse(url)
        if (uri.scheme != "https" || uri.host.isNullOrEmpty()) {
            promise.resolve(false)
            return
        }
        val intent = Intent(Intent.ACTION_VIEW, uri)
            .addCategory(Intent.CATEGORY_BROWSABLE)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .putExtra(Browser.EXTRA_APPLICATION_ID, reactApplicationContext.packageName)
        intent.selector = Intent(Intent.ACTION_VIEW, Uri.fromParts("http", "", null))
            .addCategory(Intent.CATEGORY_BROWSABLE)
        try {
            reactApplicationContext.startActivity(intent)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.resolve(false)
        }
    }
}
