// SPDX-License-Identifier: MIT
package com.voicestick.tv

import android.content.Context
import android.content.res.AssetManager
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.charset.StandardCharsets

/**
 * PlayOnTV unified app registry:
 * - Preinstalled games bundled inside APK assets/games/
 * - Dynamic web games & apps pushed via ADB (or future LAN MCP) into:
 *   /sdcard/Android/data/<package>/files/apps/<app-id>/
 *
 * Each dynamic app folder may contain an optional `playontv.json`:
 *   { "id": "my-game", "name": "我的体感游戏", "entry": "index.html", "cover": "cover.jpg", "type": "game" }
 * If `playontv.json` is omitted, any folder containing `index.html` is automatically discovered.
 */
object PlayOnTVAppStore {
    private const val TAG = "PlayOnTVAppStore"
    private val ID_REGEX = Regex("^[A-Za-z0-9._-]{1,64}$")

    data class AppEntry(
        val id: String,
        val title: String,
        val url: String,
        val type: String, // "game" | "app"
        val isDynamic: Boolean,
        val coverAssetPath: String? = null,
        val coverFilePath: String? = null
    )

    fun getDynamicAppsDir(context: Context): File {
        val base = context.getExternalFilesDir(null) ?: context.filesDir
        val dir = File(base, "apps")
        if (!dir.exists()) {
            try {
                dir.mkdirs()
            } catch (t: Throwable) {
                Log.w(TAG, "Could not create dynamic apps dir ${dir.absolutePath}: ${t.message}")
            }
        }
        return dir
    }

    fun isValidAppId(id: String): Boolean = ID_REGEX.matches(id) && id != "." && id != ".."

    /**
     * Resolves [relPath] beneath [appDir] and verifies its canonical path stays strictly inside
     * `appDir.canonicalPath + File.separator`, blocking absolute paths, `../` traversal, and
     * symlinks escaping [appDir].
     */
    internal fun isSafeRelativePath(appDir: File, relPath: String): File? {
        if (relPath.isBlank()) return null
        if (relPath.indexOf('\u0000') >= 0) return null
        if (relPath.startsWith("/") || relPath.startsWith("\\") || File(relPath).isAbsolute) return null
        return try {
            val baseCanon = appDir.canonicalPath
            val candidate = File(appDir, relPath)
            val targetCanon = candidate.canonicalPath
            val prefix = if (baseCanon.endsWith(File.separator)) baseCanon else baseCanon + File.separator
            if (targetCanon.startsWith(prefix)) candidate else null
        } catch (_: Throwable) {
            null
        }
    }

    fun loadAllApps(context: Context, assets: AssetManager, baseUrl: String): List<AppEntry> {
        val out = ArrayList<AppEntry>()
        val seen = HashSet<String>()

        // Keep preinstalled in familiar top row, dynamic apps right after (sorted by mtime desc)
        val preinstalled = loadPreinstalledGames(assets, baseUrl)
        for (item in preinstalled) {
            if (seen.add(item.id)) out.add(item)
        }

        val dynamic = loadDynamicApps(getDynamicAppsDir(context), baseUrl)
        for (item in dynamic) {
            if (seen.add(item.id)) {
                out.add(item)
            } else {
                // Allow a dynamic app with the same id to override a preinstalled entry for live dev
                val idx = out.indexOfFirst { it.id == item.id }
                if (idx >= 0) out[idx] = item
            }
        }
        return out
    }

    fun resolveAppById(context: Context, assets: AssetManager, baseUrl: String, rawId: String): AppEntry? {
        val id = rawId.trim()
        if (!isValidAppId(id)) return null
        return loadAllApps(context, assets, baseUrl).firstOrNull { it.id == id }
    }

    fun deleteDynamicApp(context: Context, id: String): Boolean {
        if (!isValidAppId(id)) return false
        val target = File(getDynamicAppsDir(context), id)
        if (!target.exists() || !target.isDirectory) return false
        return try {
            target.deleteRecursively()
        } catch (t: Throwable) {
            Log.w(TAG, "Failed to delete dynamic app $id: ${t.message}")
            false
        }
    }

    fun toJsonArray(apps: List<AppEntry>): String {
        val arr = JSONArray()
        for (a in apps) {
            arr.put(
                JSONObject()
                    .put("id", a.id)
                    .put("name", a.title)
                    .put("url", a.url)
                    .put("type", a.type)
                    .put("dynamic", a.isDynamic)
            )
        }
        return JSONObject().put("apps", arr).toString()
    }

    private fun loadDynamicApps(appsDir: File, baseUrl: String): List<AppEntry> {
        if (!appsDir.exists() || !appsDir.isDirectory) return emptyList()
        val children = appsDir.listFiles()?.filter { it.isDirectory && !it.name.startsWith(".") && isValidAppId(it.name) }
            ?.sortedByDescending { it.lastModified() }
            ?: return emptyList()

        val result = ArrayList<AppEntry>()
        for (dir in children) {
            parseDynamicAppDir(dir, baseUrl)?.let { result.add(it) }
        }
        return result
    }

    private fun parseDynamicAppDir(dir: File, baseUrl: String): AppEntry? {
        val folderId = dir.name
        val manifestFile = File(dir, "playontv.json")
        var title = folderId
        var entry = "index.html"
        var type = "app"
        var coverRel: String? = null

        if (manifestFile.isFile) {
            try {
                val obj = JSONObject(manifestFile.readText(StandardCharsets.UTF_8))
                title = obj.optString("name", obj.optString("title", folderId)).trim().ifEmpty { folderId }
                entry = obj.optString("entry", "index.html").trim().removePrefix("./").ifEmpty { "index.html" }
                type = obj.optString("type", "game").trim().lowercase().let { if (it == "app") "app" else "game" }
                coverRel = obj.optString("cover", "").trim().removePrefix("./").ifEmpty { null }
            } catch (t: Throwable) {
                Log.w(TAG, "Invalid playontv.json in $folderId: ${t.message}")
            }
        }

        val entryFile = isSafeRelativePath(dir, entry)?.takeIf { it.isFile } ?: return null
        val baseCanon = try {
            dir.canonicalPath
        } catch (_: Throwable) {
            return null
        }
        val prefix = if (baseCanon.endsWith(File.separator)) baseCanon else baseCanon + File.separator
        val normalizedEntry = try {
            entryFile.canonicalPath.removePrefix(prefix).replace(File.separatorChar, '/')
        } catch (_: Throwable) {
            return null
        }

        val coverFile = when {
            coverRel != null -> isSafeRelativePath(dir, coverRel)?.takeIf { it.isFile }
                ?: isSafeRelativePath(dir, "cover.jpg")?.takeIf { it.isFile }
                ?: isSafeRelativePath(dir, "cover.png")?.takeIf { it.isFile }
            else -> isSafeRelativePath(dir, "cover.jpg")?.takeIf { it.isFile }
                ?: isSafeRelativePath(dir, "cover.png")?.takeIf { it.isFile }
        }

        return AppEntry(
            id = folderId,
            title = title,
            url = "$baseUrl/apps/$folderId/$normalizedEntry",
            type = type,
            isDynamic = true,
            coverFilePath = coverFile?.absolutePath
        )
    }

    private fun loadPreinstalledGames(assets: AssetManager, baseUrl: String): List<AppEntry> {
        val priorityOrder = listOf("tennis")
        val fallback = listOf(
            AppEntry("tennis", "阳光海滨网球赛", "$baseUrl/tennis/", "game", false, coverAssetPath = "games/assets/covers/tennis.jpg")
        )
        return try {
            val raw = assets.open("games/games.json").use { String(it.readBytes(), StandardCharsets.UTF_8) }
            val arr = JSONObject(raw).optJSONArray("games") ?: return fallback
            val seenIds = HashSet<String>()
            val parsed = ArrayList<AppEntry>()
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                if (!obj.optBoolean("playable", false)) continue
                val id = obj.optString("id", "").trim()
                val rawUrl = obj.optString("url", "").trim()
                if (id.isEmpty() || rawUrl.isEmpty() || !seenIds.add(id)) continue
                val title = obj.optString("title", id).trim().ifEmpty { id }
                val normUrl = if (rawUrl.startsWith("http")) {
                    rawUrl
                } else {
                    "$baseUrl/${rawUrl.removePrefix("./").removePrefix("/")}"
                }
                val rawCover = obj.optString("cover", "./assets/covers/$id.jpg").trim()
                val coverAsset = "games/${rawCover.removePrefix("./").removePrefix("/")}"
                parsed.add(AppEntry(id = id, title = title, url = normUrl, type = "game", isDynamic = false, coverAssetPath = coverAsset))
            }
            if (parsed.isEmpty()) fallback else parsed.sortedBy { e ->
                val idx = priorityOrder.indexOf(e.id)
                if (idx >= 0) idx else priorityOrder.size + 10
            }
        } catch (t: Throwable) {
            Log.w(TAG, "Failed to parse games/games.json: ${t.message}")
            fallback
        }
    }
}
