// SPDX-License-Identifier: MIT
package com.voicestick.tv

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.provider.Settings
import android.util.Log
import androidx.core.content.ContextCompat
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Boot / STR-wakeup Network ADB self-healing helper for Android TVs (especially
 * Xiaomi / Redmi TVs whose `SettingsBroadcastReceiver` resets `adb_enabled` to 0
 * on `BOOT_COMPLETED` / `mitv.action.STR_BOOT_COMPLETED`).
 *
 * Strictly permission-gated: only runs when the TV owner has explicitly granted
 * `WRITE_SECURE_SETTINGS` once via ADB:
 *   adb shell pm grant com.voicestick.tv android.permission.WRITE_SECURE_SETTINGS
 *
 * Also sets `adb_allowed_connection_time = 0` so trusted keys in
 * `/data/misc/adb/adb_keys` do not auto-expire after 7 days on Android 9+.
 */
object AdbAutoHeal {
    private const val TAG = "PlayOnTVAdbHeal"
    private const val PREFS_NAME = "playontv_adb_heal"
    private const val KEY_ENABLED = "auto_heal_adb"
    private const val KEY_ADB_ALLOWED_CONNECTION_TIME = "adb_allowed_connection_time"

    @Volatile
    private var writeDeniedBySystem: Boolean = false

    fun hasWriteSecureSettings(context: Context): Boolean =
        ContextCompat.checkSelfPermission(
            context.applicationContext,
            Manifest.permission.WRITE_SECURE_SETTINGS,
        ) == PackageManager.PERMISSION_GRANTED

    fun isEnabled(context: Context): Boolean =
        context.applicationContext
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getBoolean(KEY_ENABLED, true)

    fun setEnabled(context: Context, enabled: Boolean) {
        context.applicationContext
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_ENABLED, enabled)
            .apply()
    }

    /**
     * Ensures `Settings.Global.ADB_ENABLED == 1` and `adb_allowed_connection_time == 0`
     * when `WRITE_SECURE_SETTINGS` is granted. Safe no-op otherwise.
     */
    fun healIfPermitted(context: Context, reason: String = "manual"): Boolean {
        val app = context.applicationContext ?: context
        if (!isEnabled(app) || writeDeniedBySystem) return false
        if (!hasWriteSecureSettings(app)) return false

        var changed = false
        try {
            val resolver = app.contentResolver
            val curAdb = Settings.Global.getInt(resolver, Settings.Global.ADB_ENABLED, 0)
            if (curAdb == 0) {
                Settings.Global.putInt(resolver, Settings.Global.ADB_ENABLED, 1)
                changed = true
                Log.i(TAG, "adb_enabled healed: 0 -> 1 (reason=$reason)")
            }

            val curExpire = Settings.Global.getLong(resolver, KEY_ADB_ALLOWED_CONNECTION_TIME, -1L)
            if (curExpire != 0L) {
                Settings.Global.putLong(resolver, KEY_ADB_ALLOWED_CONNECTION_TIME, 0L)
                changed = true
                Log.i(TAG, "adb_allowed_connection_time set to 0 (never expire, reason=$reason)")
            }
        } catch (e: SecurityException) {
            writeDeniedBySystem = true
            Log.w(TAG, "WRITE_SECURE_SETTINGS rejected by ROM ($reason): ${e.message}")
        } catch (t: Throwable) {
            Log.w(TAG, "ADB auto-heal failed ($reason): ${t.message}")
        }
        return changed
    }
}

/**
 * Receives cold-boot and TV STR-wakeup broadcasts to restore Network ADB.
 * Performs an immediate check plus delayed follow-up checks (at +2s and +5s)
 * to win races against vendor receivers (such as Xiaomi's `SettingsBroadcastReceiver`)
 * that reset `adb_enabled` a few seconds after `BOOT_COMPLETED` / `STR_BOOT_COMPLETED`,
 * while staying safely inside the 10s `goAsync()` limit.
 */
class AdbHealBootReceiver : BroadcastReceiver() {
    companion object {
        private const val TAG = "PlayOnTVAdbHeal"
        private val ALLOWED_ACTIONS = setOf(
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_LOCKED_BOOT_COMPLETED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            "mitv.action.STR_BOOT_COMPLETED",
            "android.intent.action.QUICKBOOT_POWERON",
            "com.htc.intent.action.QUICKBOOT_POWERON",
            "com.tcl.android.intent.action.BOOT_COMPLETED",
            "com.hisense.intent.action.BOOT_COMPLETED",
        )
        private val inFlight = AtomicBoolean(false)
        private val executor = Executors.newSingleThreadExecutor { r ->
            Thread(r, "playontv-adb-heal").apply { isDaemon = true }
        }
    }

    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (action !in ALLOWED_ACTIONS) {
            Log.w(TAG, "Ignoring unexpected broadcast action: $action")
            return
        }
        val app = context.applicationContext ?: context
        if (!AdbAutoHeal.isEnabled(app) || !AdbAutoHeal.hasWriteSecureSettings(app)) {
            return
        }
        if (!inFlight.compareAndSet(false, true)) {
            Log.d(TAG, "Skipping duplicate heal broadcast ($action): already in flight")
            return
        }

        val pending = goAsync()
        try {
            executor.execute {
                try {
                    AdbAutoHeal.healIfPermitted(app, reason = "$action#0s")
                    Thread.sleep(2_000L)
                    AdbAutoHeal.healIfPermitted(app, reason = "$action#2s")
                    Thread.sleep(3_000L)
                    AdbAutoHeal.healIfPermitted(app, reason = "$action#5s")
                } catch (_: InterruptedException) {
                    Thread.currentThread().interrupt()
                } catch (t: Throwable) {
                    Log.w(TAG, "Receiver follow-up failed ($action): ${t.message}")
                } finally {
                    inFlight.set(false)
                    pending.finish()
                }
            }
        } catch (t: Throwable) {
            inFlight.set(false)
            pending.finish()
            Log.w(TAG, "Failed to schedule heal task ($action): ${t.message}")
        }
    }
}
