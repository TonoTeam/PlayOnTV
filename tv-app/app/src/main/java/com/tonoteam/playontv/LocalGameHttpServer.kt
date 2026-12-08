// SPDX-License-Identifier: MIT
package com.tonoteam.playontv

import android.content.res.AssetManager
import android.util.Log
import com.mobiledebugkit.DebugTelemetry
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.nio.file.Paths
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.ThreadFactory
import java.util.concurrent.atomic.AtomicInteger

/**
 * Loopback-only HTTP/1.1 static server on http://127.0.0.1:8788.
 * - Serves APK-bundled games (assets/games/), SDK (assets/sdk/), and offline vendor bundles (assets/vendor/).
 * - Serves PlayOnTV dynamic apps/games pushed to externalFilesDir/apps/<id>/ at /apps/<id>/.
 * - Rewrites external cdn.jsdelivr.net Three.js URLs to local /vendor/three/ so games load 100% offline.
 * - Auto-injects a lightweight 5s FPS perf reporter into dynamic HTML pages so Phone Agent can read FPS via logcat.
 */
class LocalGameHttpServer(
    private val assets: AssetManager,
    private val port: Int = 8788,
    private val dynamicAppsDir: File? = null,
    private val appListJsonProvider: (() -> String)? = null
) {
    companion object {
        private const val TAG = "LocalGameHTTP"
        private const val THREAD_POOL_SIZE = 12
        private const val STREAM_BUFFER_SIZE = 16 * 1024
        private const val MAX_REWRITE_BYTES = 4 * 1024 * 1024L
        private const val MAX_HEADER_LINE_CHARS = 4096
        private const val MAX_HEADER_LINES = 64
        private const val BIND_RETRIES = 3
        private const val BIND_RETRY_DELAY_MS = 250L
        private const val GAMES_ROOT = "games"
        private const val SDK_ROOT = "sdk"
        private const val VENDOR_ROOT = "vendor"
        private const val OFFLINE_CDN_ROOT = "offline_cdn"
        private val THREE_CDN_REGEX = Regex("""https://cdn\.jsdelivr\.net/npm/three@0\.\d+\.\d+/""")
        private val VIEWPORT_META_REGEX = Regex("""<meta\s+name="viewport"[^>]*>""", RegexOption.IGNORE_CASE)
        private val HTML_OPEN_TAG_REGEX = Regex("""<html\b[^>]*>""", RegexOption.IGNORE_CASE)
        private val DOCTYPE_TAG_REGEX = Regex("""<!doctype\b[^>]*>""", RegexOption.IGNORE_CASE)
        private const val VIEWPORT_META_REPLACEMENT =
            """<meta name="viewport" content="width=1280, initial-scale=1.0, user-scalable=no" />"""

        // Lightweight ES5 FPS reporter injected into dynamic /apps/ HTML pages for Agent logcat inspection
        private const val DYNAMIC_PERF_SCRIPT = """<script>(function(){if(window.__playOnTvPerfHooked)return;window.__playOnTvPerfHooked=1;var f=0,t0=performance.now(),last=t0,maxDt=0,jank=0;function tick(now){var dt=now-last;last=now;if(dt>0&&dt<1000){f++;if(dt>maxDt)maxDt=dt;if(dt>34)jank++;}if(now-t0>=5000){var sec=(now-t0)/1000,fps=Math.round((f/sec)*10)/10,avg=f?Math.round(((now-t0)/f)*10)/10:0;var c=document.querySelector('canvas');if(window.__vsNative&&window.__vsNative.reportPerf){try{window.__vsNative.reportPerf(JSON.stringify({fps:fps,avg_ms:avg,max_ms:Math.round(maxDt*10)/10,jank:jank,frames:f,canvas_w:c?c.width:0,canvas_h:c?c.height:0,dpr:window.devicePixelRatio||1,url:location.href}));}catch(e){}}f=0;maxDt=0;jank=0;t0=now;}requestAnimationFrame(tick);}requestAnimationFrame(tick);})();</script>"""

        private val MIME = mapOf(
            ".html" to "text/html; charset=utf-8",
            ".js" to "text/javascript; charset=utf-8",
            ".mjs" to "text/javascript; charset=utf-8",
            ".css" to "text/css; charset=utf-8",
            ".json" to "application/json; charset=utf-8",
            ".svg" to "image/svg+xml",
            ".png" to "image/png",
            ".jpg" to "image/jpeg",
            ".jpeg" to "image/jpeg",
            ".gif" to "image/gif",
            ".webp" to "image/webp",
            ".ico" to "image/x-icon",
            ".glb" to "model/gltf-binary",
            ".gltf" to "model/gltf+json",
            ".bin" to "application/octet-stream",
            ".hdr" to "application/octet-stream",
            ".wasm" to "application/wasm",
            ".wav" to "audio/wav",
            ".mp3" to "audio/mpeg",
            ".ogg" to "audio/ogg",
            ".m4a" to "audio/mp4",
            ".mp4" to "video/mp4",
            ".webm" to "video/webm",
            ".woff" to "font/woff",
            ".woff2" to "font/woff2",
            ".ttf" to "font/ttf"
        )

        /**
         * Verifies that [targetCanon] resides inside [baseCanon] (or equals it), defending against
         * sibling-prefix attacks (e.g. `/data/apps_secret`) and `..` traversal segments.
         */
        internal fun isWithinDirectory(baseCanon: String, targetCanon: String): Boolean {
            if (baseCanon.isEmpty() || targetCanon.isEmpty()) return false
            if (baseCanon.indexOf('\u0000') >= 0 || targetCanon.indexOf('\u0000') >= 0) return false
            return try {
                val normBase = Paths.get(baseCanon).normalize().toString()
                val normTarget = Paths.get(targetCanon).normalize().toString()
                if (normTarget == normBase) return true
                val prefix = if (normBase.endsWith(File.separator)) normBase else normBase + File.separator
                normTarget.startsWith(prefix)
            } catch (_: Throwable) {
                false
            }
        }

        /**
         * Percent-decodes an HTTP request target path as UTF-8 WITHOUT converting literal `+` to space.
         * Returns `null` if a `%` escape is truncated or contains invalid hex digits.
         */
        internal fun decodeUrlPath(rawPath: String): String? {
            val baos = ByteArrayOutputStream(rawPath.length)
            var i = 0
            val len = rawPath.length
            while (i < len) {
                val c = rawPath[i]
                if (c == '%') {
                    if (i + 2 >= len) return null
                    val hi = hexDigit(rawPath[i + 1])
                    val lo = hexDigit(rawPath[i + 2])
                    if (hi < 0 || lo < 0) return null
                    baos.write((hi shl 4) or lo)
                    i += 3
                } else if (c.code < 0x80) {
                    baos.write(c.code)
                    i++
                } else {
                    val end = if (Character.isHighSurrogate(c) && i + 1 < len && Character.isLowSurrogate(rawPath[i + 1])) {
                        i + 2
                    } else {
                        i + 1
                    }
                    val bytes = rawPath.substring(i, end).toByteArray(StandardCharsets.UTF_8)
                    baos.write(bytes)
                    i = end
                }
            }
            return String(baos.toByteArray(), StandardCharsets.UTF_8)
        }

        private fun hexDigit(c: Char): Int = when (c) {
            in '0'..'9' -> c - '0'
            in 'a'..'f' -> c - 'a' + 10
            in 'A'..'F' -> c - 'A' + 10
            else -> -1
        }

        /**
         * Plain string-splicing HTML injector immune to regex replacement `$` / `\` interpretation.
         */
        internal fun insertBeforeTag(
            html: String,
            closingTag: String,
            snippet: String,
            prependIfMissing: Boolean
        ): String {
            val idx = html.indexOf(closingTag, ignoreCase = true)
            return if (idx >= 0) {
                buildString(html.length + snippet.length) {
                    append(html, 0, idx)
                    append(snippet)
                    append(html, idx, html.length)
                }
            } else if (prependIfMissing) {
                snippet + html
            } else {
                html + snippet
            }
        }

        private fun insertAfterMatchOrPrepend(html: String, snippet: String): String {
            val htmlMatch = HTML_OPEN_TAG_REGEX.find(html)
            if (htmlMatch != null) {
                val pos = htmlMatch.range.last + 1
                return buildString(html.length + snippet.length) {
                    append(html, 0, pos)
                    append(snippet)
                    append(html, pos, html.length)
                }
            }
            val doctypeMatch = DOCTYPE_TAG_REGEX.find(html)
            if (doctypeMatch != null) {
                val pos = doctypeMatch.range.last + 1
                return buildString(html.length + snippet.length) {
                    append(html, 0, pos)
                    append(snippet)
                    append(html, pos, html.length)
                }
            }
            return snippet + html
        }

        internal fun rewriteDynamicHtml(rawHtml: String, perfScript: String = DYNAMIC_PERF_SCRIPT): String {
            var text = THREE_CDN_REGEX.replace(rawHtml) { "/vendor/three/" }
            text = VIEWPORT_META_REGEX.replace(text) { VIEWPORT_META_REPLACEMENT }
            if (!text.contains("/sdk/w3c-bridge.js")) {
                val w3cTag = """<script src="/sdk/w3c-bridge.js"></script>"""
                val headCloseIdx = text.indexOf("</head>", ignoreCase = true)
                text = if (headCloseIdx >= 0) {
                    buildString(text.length + w3cTag.length) {
                        append(text, 0, headCloseIdx)
                        append(w3cTag)
                        append(text, headCloseIdx, text.length)
                    }
                } else {
                    insertAfterMatchOrPrepend(text, w3cTag)
                }
            }
            if (!text.contains("__vsNative.reportPerf")) {
                text = insertBeforeTag(text, "</body>", perfScript, prependIfMissing = false)
            }
            return text
        }

        internal fun rewriteBundledHtml(rawHtml: String): String {
            var text = THREE_CDN_REGEX.replace(rawHtml) { "/vendor/three/" }
            // Ensure crisp desktop 1280px 16:9 viewport scaling on Redmi / Android TV WebViews
            text = VIEWPORT_META_REGEX.replace(text) { VIEWPORT_META_REPLACEMENT }
            return text
        }
    }

    private val lifecycleLock = Any()
    @Volatile
    private var executor: ExecutorService? = null
    @Volatile
    private var running = false
    @Volatile
    private var serverSocket: ServerSocket? = null

    private fun createExecutor(): ExecutorService {
        val threadNum = AtomicInteger(1)
        return Executors.newFixedThreadPool(THREAD_POOL_SIZE, ThreadFactory { r ->
            Thread(r, "local-http-${threadNum.getAndIncrement()}").apply {
                isDaemon = true
            }
        })
    }

    fun start() {
        synchronized(lifecycleLock) {
            if (running) return
            running = true
            val pool = executor?.takeUnless { it.isShutdown || it.isTerminated } ?: createExecutor()
            executor = pool
            pool.execute { acceptLoop() }
        }
    }

    fun stop() {
        val poolToShutdown: ExecutorService?
        synchronized(lifecycleLock) {
            running = false
            try {
                serverSocket?.close()
            } catch (_: Throwable) {
            }
            serverSocket = null
            poolToShutdown = executor
            executor = null
        }
        try {
            poolToShutdown?.shutdownNow()
        } catch (_: Throwable) {
        }
    }

    private enum class LineReadStatus { OK, EOF, TOO_LONG }
    private data class LineReadResult(val status: LineReadStatus, val line: String = "")

    private fun readLineBounded(input: InputStream, maxChars: Int = MAX_HEADER_LINE_CHARS): LineReadResult {
        val sb = StringBuilder(minOf(maxChars, 256))
        var readAny = false
        while (true) {
            val b = input.read()
            if (b == -1) {
                return if (readAny) {
                    if (sb.length > maxChars) LineReadResult(LineReadStatus.TOO_LONG)
                    else LineReadResult(LineReadStatus.OK, sb.toString())
                } else {
                    LineReadResult(LineReadStatus.EOF)
                }
            }
            readAny = true
            if (b == '\n'.code) {
                if (sb.isNotEmpty() && sb[sb.length - 1] == '\r') {
                    sb.setLength(sb.length - 1)
                }
                return if (sb.length > maxChars) {
                    LineReadResult(LineReadStatus.TOO_LONG)
                } else {
                    LineReadResult(LineReadStatus.OK, sb.toString())
                }
            }
            if (sb.length > maxChars) {
                return LineReadResult(LineReadStatus.TOO_LONG)
            }
            sb.append(b.toChar())
        }
    }

    private fun acceptLoop() {
        try {
            var boundSocket: ServerSocket? = null
            var lastBindError: Throwable? = null
            for (attempt in 0..BIND_RETRIES) {
                if (!running) return
                val candidate = ServerSocket()
                try {
                    candidate.reuseAddress = true
                    candidate.bind(InetSocketAddress("127.0.0.1", port), 16)
                    boundSocket = candidate
                    break
                } catch (t: Throwable) {
                    lastBindError = t
                    try {
                        candidate.close()
                    } catch (_: Throwable) {
                    }
                    if (attempt < BIND_RETRIES && running) {
                        Log.w(TAG, "HTTP bind attempt ${attempt + 1} failed on port $port, retrying in ${BIND_RETRY_DELAY_MS}ms: ${t.message}")
                        try {
                            Thread.sleep(BIND_RETRY_DELAY_MS)
                        } catch (_: InterruptedException) {
                            return
                        }
                    }
                }
            }
            val ss = boundSocket ?: run {
                if (running && lastBindError != null) throw lastBindError
                return
            }
            serverSocket = ss
            if (!running) {
                try {
                    ss.close()
                } catch (_: Throwable) {
                }
                return
            }
            Log.i(TAG, "Local Game HTTP server listening on http://127.0.0.1:$port/")
            DebugTelemetry.record("http.server.start", mapOf("port" to port, "ok" to true))
            while (running) {
                val sock = try {
                    ss.accept()
                } catch (_: Throwable) {
                    break
                }
                val pool = executor
                if (pool == null || pool.isShutdown) {
                    try {
                        sock.close()
                    } catch (_: Throwable) {
                    }
                    break
                }
                try {
                    pool.execute { handleClient(sock) }
                } catch (_: Throwable) {
                    try {
                        sock.close()
                    } catch (_: Throwable) {
                    }
                }
            }
        } catch (t: Throwable) {
            if (running) {
                Log.e(TAG, "Failed to start local HTTP server", t)
                DebugTelemetry.record("http.server.start", mapOf("port" to port, "ok" to false, "error" to (t.message ?: t.javaClass.simpleName)))
            }
        }
    }

    private fun handleClient(socket: Socket) {
        try {
            socket.soTimeout = 5000
            val input = BufferedInputStream(socket.getInputStream(), 8192)
            val out = socket.getOutputStream()

            val requestLineRes = readLineBounded(input, MAX_HEADER_LINE_CHARS)
            when (requestLineRes.status) {
                LineReadStatus.EOF -> return
                LineReadStatus.TOO_LONG -> {
                    writeResponse(
                        out,
                        431,
                        "Request Header Fields Too Large",
                        "text/plain; charset=utf-8",
                        "Request line too long".toByteArray(StandardCharsets.UTF_8)
                    )
                    return
                }
                LineReadStatus.OK -> {}
            }
            val requestLine = requestLineRes.line
            val parts = requestLine.split(" ")
            if (parts.size < 2) {
                writeResponse(out, 400, "Bad Request", "text/plain; charset=utf-8", "Bad Request".toByteArray(StandardCharsets.UTF_8))
                return
            }
            val method = parts[0]
            val rawTarget = parts[1]

            var headerCount = 0
            while (true) {
                val lineRes = readLineBounded(input, MAX_HEADER_LINE_CHARS)
                when (lineRes.status) {
                    LineReadStatus.EOF -> break
                    LineReadStatus.TOO_LONG -> {
                        writeResponse(
                            out,
                            431,
                            "Request Header Fields Too Large",
                            "text/plain; charset=utf-8",
                            "Header line too long".toByteArray(StandardCharsets.UTF_8)
                        )
                        return
                    }
                    LineReadStatus.OK -> {
                        if (lineRes.line.isEmpty()) break
                        headerCount++
                        if (headerCount > MAX_HEADER_LINES) {
                            writeResponse(
                                out,
                                431,
                                "Request Header Fields Too Large",
                                "text/plain; charset=utf-8",
                                "Too many headers".toByteArray(StandardCharsets.UTF_8)
                            )
                            return
                        }
                    }
                }
            }

            if (method != "GET" && method != "HEAD") {
                writeResponse(
                    out,
                    405,
                    "Method Not Allowed",
                    "text/plain; charset=utf-8",
                    "Method Not Allowed".toByteArray(StandardCharsets.UTF_8),
                    extraHeaders = "Allow: GET, HEAD\r\n"
                )
                return
            }

            val rawPath = decodeUrlPath(rawTarget.substringBefore('?')) ?: run {
                writeResponse(out, 400, "Bad Request", "text/plain; charset=utf-8", "Bad Request".toByteArray(StandardCharsets.UTF_8))
                return
            }

            if (rawPath == "/favicon.ico") {
                out.write("HTTP/1.1 204 No Content\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n".toByteArray(StandardCharsets.UTF_8))
                out.flush()
                return
            }

            if (rawPath == "/api/apps") {
                val json = appListJsonProvider?.invoke() ?: """{"apps":[]}"""
                val body = json.toByteArray(StandardCharsets.UTF_8)
                writeResponse(
                    out,
                    200,
                    "OK",
                    "application/json; charset=utf-8",
                    if (method == "HEAD") ByteArray(0) else body,
                    body.size.toLong()
                )
                return
            }

            val clean = rawPath.trimStart('/')
            if (clean.contains("..") || clean.indexOf('\u0000') >= 0) {
                writeResponse(out, 403, "Forbidden", "text/plain; charset=utf-8", "Forbidden".toByteArray(StandardCharsets.UTF_8))
                return
            }

            // Dynamic PlayOnTV apps mounted from externalFilesDir/apps/<id>/ at /apps/<id>/...
            if (clean.startsWith("apps/") && dynamicAppsDir != null) {
                serveDynamicAppFile(out, method, rawPath, clean.removePrefix("apps/"), dynamicAppsDir)
                return
            }

            serveBundledAsset(out, method, rawPath, clean)
        } catch (_: Throwable) {
        } finally {
            try {
                socket.close()
            } catch (_: Throwable) {
            }
        }
    }

    private fun serveDynamicAppFile(
        out: OutputStream,
        method: String,
        rawPath: String,
        rel: String,
        appsDir: File
    ) {
        val baseCanon = try {
            appsDir.canonicalPath
        } catch (_: Throwable) {
            ""
        }
        var target = File(appsDir, rel)
        if (target.isDirectory) target = File(target, "index.html")
        val targetCanon = try {
            target.canonicalPath
        } catch (_: Throwable) {
            ""
        }
        if (!isWithinDirectory(baseCanon, targetCanon) || !target.isFile) {
            DebugTelemetry.record("http.not_found", mapOf("path" to rawPath, "method" to method, "ok" to false))
            writeResponse(out, 404, "Not Found", "text/plain; charset=utf-8", "Not found: $rawPath".toByteArray(StandardCharsets.UTF_8))
            return
        }

        val ext = "." + target.name.substringAfterLast('.', "").lowercase()
        val mime = MIME[ext] ?: "application/octet-stream"
        val fileLen = target.length()
        val needsTextRewrite = (ext == ".html" || ext == ".js" || ext == ".mjs") && fileLen <= MAX_REWRITE_BYTES

        if (needsTextRewrite) {
            val rawText = target.readText(StandardCharsets.UTF_8)
            val rewritten = if (ext == ".html") {
                rewriteDynamicHtml(rawText)
            } else {
                THREE_CDN_REGEX.replace(rawText) { "/vendor/three/" }
            }
            val finalData = rewritten.toByteArray(StandardCharsets.UTF_8)
            writeResponse(
                out,
                200,
                "OK",
                mime,
                if (method == "HEAD") ByteArray(0) else finalData,
                finalData.size.toLong()
            )
        } else {
            // Stream binary or oversized files directly with 16 KB buffer to prevent low-RAM TV OOM
            writeStreamingHeaders(out, 200, "OK", mime, fileLen)
            if (method != "HEAD") {
                FileInputStream(target).use { fis ->
                    copyStream(fis, out)
                }
            }
            out.flush()
        }
    }

    private fun serveBundledAsset(
        out: OutputStream,
        method: String,
        rawPath: String,
        clean: String
    ) {
        val candidates = ArrayList<String>(2)
        if (clean.startsWith("$VENDOR_ROOT/") || clean.startsWith("$OFFLINE_CDN_ROOT/") || clean.startsWith("$SDK_ROOT/")) {
            candidates.add(clean)
        } else if (clean.isEmpty()) {
            candidates.add("$GAMES_ROOT/index.html")
        } else if (clean.endsWith("/")) {
            candidates.add("$GAMES_ROOT/${clean}index.html")
        } else {
            candidates.add("$GAMES_ROOT/$clean")
            candidates.add("$GAMES_ROOT/$clean/index.html")
        }

        for (cand in candidates) {
            val ext = "." + cand.substringAfterLast('.', "").lowercase()
            val mime = MIME[ext] ?: "application/octet-stream"
            val isPrebundledJs = cand.endsWith("/tv-vendor-three.js") ||
                cand.endsWith("/tv-bundle.js") ||
                cand.endsWith("/tv-studio-bundle.js")
            val eligibleForRewrite = !isPrebundledJs &&
                !cand.startsWith("$VENDOR_ROOT/") &&
                !cand.startsWith("$OFFLINE_CDN_ROOT/") &&
                (ext == ".html" || ext == ".js" || ext == ".mjs")

            // Fast path: uncompressed APK asset with known length via AssetFileDescriptor
            val afd = try {
                assets.openFd(cand)
            } catch (_: Throwable) {
                null
            }
            if (afd != null) {
                afd.use { fd ->
                    val len = fd.length
                    if (eligibleForRewrite && len in 0L..MAX_REWRITE_BYTES) {
                        val rawBytes = fd.createInputStream().use { it.readBytes() }
                        val finalData = rewriteBundledText(rawBytes, ext)
                        writeResponse(
                            out,
                            200,
                            "OK",
                            mime,
                            if (method == "HEAD") ByteArray(0) else finalData,
                            finalData.size.toLong()
                        )
                    } else if (len >= 0L) {
                        writeStreamingHeaders(out, 200, "OK", mime, len)
                        if (method != "HEAD") {
                            fd.createInputStream().use { stream ->
                                copyStream(stream, out)
                            }
                        }
                        out.flush()
                    } else {
                        fd.createInputStream().use { stream ->
                            streamChunked(out, method, mime, stream)
                        }
                    }
                }
                return
            }

            // Fallback path: compressed APK asset opened via InputStream
            val stream = try {
                assets.open(cand)
            } catch (_: Throwable) {
                null
            }
            if (stream != null) {
                stream.use { input ->
                    if (eligibleForRewrite) {
                        val (prefix, hitLimit) = readBounded(input, MAX_REWRITE_BYTES.toInt())
                        if (!hitLimit) {
                            val finalData = rewriteBundledText(prefix, ext)
                            writeResponse(
                                out,
                                200,
                                "OK",
                                mime,
                                if (method == "HEAD") ByteArray(0) else finalData,
                                finalData.size.toLong()
                            )
                        } else {
                            streamChunkedWithPrefix(out, method, mime, prefix, input)
                        }
                    } else {
                        streamChunked(out, method, mime, input)
                    }
                }
                return
            }
        }

        DebugTelemetry.record("http.not_found", mapOf("path" to rawPath, "method" to method, "ok" to false))
        writeResponse(out, 404, "Not Found", "text/plain; charset=utf-8", "Not found: $rawPath".toByteArray(StandardCharsets.UTF_8))
    }

    private fun rewriteBundledText(rawData: ByteArray, ext: String): ByteArray {
        val text = String(rawData, StandardCharsets.UTF_8)
        val rewritten = if (ext == ".html") {
            rewriteBundledHtml(text)
        } else {
            THREE_CDN_REGEX.replace(text) { "/vendor/three/" }
        }
        return rewritten.toByteArray(StandardCharsets.UTF_8)
    }

    private fun readBounded(input: InputStream, maxBytes: Int): Pair<ByteArray, Boolean> {
        val baos = ByteArrayOutputStream()
        val buf = ByteArray(STREAM_BUFFER_SIZE)
        var total = 0
        while (total <= maxBytes) {
            val toRead = minOf(buf.size, maxBytes - total + 1)
            val n = input.read(buf, 0, toRead)
            if (n < 0) {
                return baos.toByteArray() to false
            }
            baos.write(buf, 0, n)
            total += n
            if (total > maxBytes) {
                return baos.toByteArray() to true
            }
        }
        return baos.toByteArray() to true
    }

    private fun copyStream(input: InputStream, out: OutputStream) {
        val buf = ByteArray(STREAM_BUFFER_SIZE)
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            if (n > 0) out.write(buf, 0, n)
        }
    }

    private fun streamChunked(out: OutputStream, method: String, mime: String, input: InputStream) {
        streamChunkedWithPrefix(out, method, mime, null, input)
    }

    private fun streamChunkedWithPrefix(
        out: OutputStream,
        method: String,
        mime: String,
        prefix: ByteArray?,
        input: InputStream
    ) {
        val header = "HTTP/1.1 200 OK\r\n" +
            "Content-Type: $mime\r\n" +
            "Transfer-Encoding: chunked\r\n" +
            "X-Content-Type-Options: nosniff\r\n" +
            "Cache-Control: no-store\r\n" +
            "Access-Control-Allow-Origin: http://127.0.0.1:$port\r\n" +
            "Connection: close\r\n\r\n"
        out.write(header.toByteArray(StandardCharsets.UTF_8))
        if (method != "HEAD") {
            val crlf = "\r\n".toByteArray(StandardCharsets.US_ASCII)
            if (prefix != null && prefix.isNotEmpty()) {
                out.write("${prefix.size.toString(16)}\r\n".toByteArray(StandardCharsets.US_ASCII))
                out.write(prefix)
                out.write(crlf)
            }
            val buf = ByteArray(STREAM_BUFFER_SIZE)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                if (n > 0) {
                    out.write("${n.toString(16)}\r\n".toByteArray(StandardCharsets.US_ASCII))
                    out.write(buf, 0, n)
                    out.write(crlf)
                }
            }
            out.write("0\r\n\r\n".toByteArray(StandardCharsets.US_ASCII))
        }
        out.flush()
    }

    private fun writeStreamingHeaders(
        out: OutputStream,
        code: Int,
        reason: String,
        mime: String,
        declaredLength: Long,
        extraHeaders: String = ""
    ) {
        val header = "HTTP/1.1 $code $reason\r\n" +
            "Content-Type: $mime\r\n" +
            "Content-Length: $declaredLength\r\n" +
            "X-Content-Type-Options: nosniff\r\n" +
            "Cache-Control: no-store\r\n" +
            "Access-Control-Allow-Origin: http://127.0.0.1:$port\r\n" +
            extraHeaders +
            "Connection: close\r\n\r\n"
        out.write(header.toByteArray(StandardCharsets.UTF_8))
    }

    private fun writeResponse(
        out: OutputStream,
        code: Int,
        reason: String,
        mime: String,
        body: ByteArray,
        declaredLength: Long = body.size.toLong(),
        extraHeaders: String = ""
    ) {
        writeStreamingHeaders(out, code, reason, mime, declaredLength, extraHeaders)
        if (body.isNotEmpty()) out.write(body)
        out.flush()
    }
}
