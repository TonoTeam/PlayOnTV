// SPDX-License-Identifier: MIT
package com.mobiledebugkit

import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ExecutorService
import java.util.concurrent.ThreadFactory
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * Reusable DEBUG-only Android telemetry client for Mobile Debug Kit.
 * Disabled by default (Release builds never call [enable], so [record] is a zero-cost no-op).
 */
public object DebugTelemetry {
    public const val DEFAULT_COLLECTOR_ORIGIN: String = "http://127.0.0.1:18923"

    private const val RING_CAPACITY = 80
    private val stateLock = Any()
    private val ringLock = Any()

    @Volatile private var enabled = false
    @Volatile private var origin: String? = null
    @Volatile private var appId: String = "default"
    @Volatile private var deviceLabel: String = ""
    @Volatile private var executor: ExecutorService? = null

    private val ring = ArrayDeque<Map<String, Any?>>(RING_CAPACITY)

    public fun enable(
        appId: String,
        collectorOrigin: String = DEFAULT_COLLECTOR_ORIGIN,
        deviceLabel: String = "",
    ) {
        val cleanOrigin = collectorOrigin.trim().trimEnd('/').ifEmpty { DEFAULT_COLLECTOR_ORIGIN }
        val cleanApp = appId.trim().ifEmpty { "default" }
        synchronized(stateLock) {
            this.appId = cleanApp
            this.origin = cleanOrigin
            this.deviceLabel = deviceLabel.trim()
            this.enabled = true
        }
    }

    public fun disable() {
        synchronized(stateLock) { enabled = false; origin = null }
    }

    public fun appId(): String = appId
    public fun collectorOrigin(): String? = if (enabled) origin else null

    public fun record(event: String, fields: Map<String, Any?> = emptyMap(), appIdOverride: String? = null) {
        if (!enabled) return
        val targetOrigin = origin ?: return
        val payload = LinkedHashMap<String, Any?>(fields.size + 5).apply {
            put("app_id", appIdOverride ?: appId)
            put("event", event)
            put("platform", "android")
            put("device", deviceLabel)
            put("ts_ms", System.currentTimeMillis())
            for ((k, v) in fields) put(k, v)
        }
        synchronized(ringLock) {
            if (ring.size >= RING_CAPACITY) ring.removeFirst()
            ring.addLast(payload)
        }
        val body = runCatching { encodeJson(payload).toByteArray(Charsets.UTF_8) }.getOrNull() ?: return
        runCatching { ensureExecutor().execute { postJson(targetOrigin, body) } }
    }

    public fun recentEventsSnapshot(): List<Map<String, Any?>> = synchronized(ringLock) { ring.toList() }

    private fun ensureExecutor(): ExecutorService = executor ?: synchronized(stateLock) {
        executor ?: ThreadPoolExecutor(
            1, 1, 0L, TimeUnit.MILLISECONDS, ArrayBlockingQueue(128),
            ThreadFactory { r -> Thread(r, "mdk-telemetry").apply { isDaemon = true } },
            ThreadPoolExecutor.DiscardOldestPolicy(),
        ).also { executor = it }
    }

    private fun postJson(targetOrigin: String, body: ByteArray) {
        if (postJsonOnce(targetOrigin, body)) return
        // Fallback to adb reverse loopback when testing over USB in airplane mode / isolated Wi-Fi
        if (!targetOrigin.contains("127.0.0.1")) {
            postJsonOnce("http://127.0.0.1:18923", body)
        }
    }

    private fun postJsonOnce(targetOrigin: String, body: ByteArray): Boolean {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL("$targetOrigin/ingest").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 900
                readTimeout = 1200
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setFixedLengthStreamingMode(body.size)
            }
            conn.outputStream.use { it.write(body) }
            conn.responseCode in 200..299
        } catch (_: Throwable) {
            false
        } finally {
            runCatching { conn?.disconnect() }
        }
    }

    private fun encodeJson(value: Any?): String = buildString(256) { appendJson(this, value) }

    private fun appendJson(sb: StringBuilder, value: Any?) {
        when (value) {
            null -> sb.append("null")
            is Boolean, is Int, is Long, is Short, is Byte -> sb.append(value.toString())
            is Double -> sb.append(if (value.isFinite()) value.toString() else "null")
            is Float -> sb.append(if (value.isFinite()) value.toString() else "null")
            is Map<*, *> -> {
                sb.append('{')
                var first = true
                for ((k, v) in value) {
                    if (!first) sb.append(',')
                    first = false
                    appendStr(sb, k?.toString() ?: "null")
                    sb.append(':')
                    appendJson(sb, v)
                }
                sb.append('}')
            }
            is Iterable<*> -> {
                sb.append('[')
                var first = true
                for (item in value) {
                    if (!first) sb.append(',')
                    first = false
                    appendJson(sb, item)
                }
                sb.append(']')
            }
            else -> appendStr(sb, value.toString())
        }
    }

    private fun appendStr(sb: StringBuilder, s: String) {
        sb.append('"')
        for (ch in s) {
            when (ch) {
                '"' -> sb.append("\\\"")
                '\\' -> sb.append("\\\\")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                else -> if (ch.code < 0x20) sb.append("\\u%04x".format(ch.code)) else sb.append(ch)
            }
        }
        sb.append('"')
    }
}
