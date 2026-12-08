// SPDX-License-Identifier: MIT
package com.tonoteam.playontv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.file.Files

class LocalGameHttpServerPathTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun isWithinDirectory_allowsNestedPathsAndBaseDir() {
        assertTrue(LocalGameHttpServer.isWithinDirectory("/data/apps", "/data/apps/game1/index.html"))
        assertTrue(LocalGameHttpServer.isWithinDirectory("/data/apps", "/data/apps"))
        assertTrue(LocalGameHttpServer.isWithinDirectory("/data/apps/", "/data/apps/game1/sub/asset.glb"))
        assertTrue(LocalGameHttpServer.isWithinDirectory("/", "/data/apps/game1/index.html"))
    }

    @Test
    fun isWithinDirectory_rejectsSiblingPrefixAndTraversalAttacks() {
        assertFalse(LocalGameHttpServer.isWithinDirectory("/data/apps", "/data/apps_secret/token.txt"))
        assertFalse(LocalGameHttpServer.isWithinDirectory("/data/apps", "/data/apps/../secret"))
        assertFalse(LocalGameHttpServer.isWithinDirectory("/data/apps", "/data/apps/game1/../../secret/token.txt"))
        assertFalse(LocalGameHttpServer.isWithinDirectory("/data/apps", ""))
        assertFalse(LocalGameHttpServer.isWithinDirectory("", "/data/apps/index.html"))
        assertFalse(LocalGameHttpServer.isWithinDirectory("/data/apps", "/data/apps/a\u0000b"))
    }

    @Test
    fun htmlInjectionHelper_handlesRegexSpecialCharsSafely() {
        val htmlWithDollarAndBackslash =
            "<html><head><title>Price \$1 / \$& \\test</title></head><body><p>\$0 \\1</p></body></html>"
        val snippetWithSpecialChars =
            "<script>var price = '\$1 \$& \$0 \\\\path\\\\to\\\\file';</script>"

        val injected = LocalGameHttpServer.insertBeforeTag(
            html = htmlWithDollarAndBackslash,
            closingTag = "</head>",
            snippet = snippetWithSpecialChars,
            prependIfMissing = true
        )
        assertTrue(injected.contains(snippetWithSpecialChars + "</head>"))
        assertTrue(injected.contains("Price \$1 / \$& \\test"))
        assertTrue(injected.contains("<p>\$0 \\1</p>"))

        val rewritten = LocalGameHttpServer.rewriteDynamicHtml(
            rawHtml = htmlWithDollarAndBackslash,
            perfScript = snippetWithSpecialChars
        )
        assertTrue(rewritten.contains("""<script src="/sdk/w3c-bridge.js"></script></head>"""))
        assertTrue(rewritten.contains(snippetWithSpecialChars + "</body>"))
        assertTrue(rewritten.contains("Price \$1 / \$& \\test"))
    }

    @Test
    fun htmlInjectionHelper_handlesMissingTagsAndCaseInsensitiveTags() {
        val upperCaseHtml = "<HTML><HEAD></HEAD><BODY>hi</BODY></HTML>"
        val out = LocalGameHttpServer.insertBeforeTag(upperCaseHtml, "</head>", "<script>x</script>", prependIfMissing = true)
        assertEquals("<HTML><HEAD><script>x</script></HEAD><BODY>hi</BODY></HTML>", out)

        val noHead = "<div>plain</div>"
        assertEquals(
            "<script>a</script><div>plain</div>",
            LocalGameHttpServer.insertBeforeTag(noHead, "</head>", "<script>a</script>", prependIfMissing = true)
        )
        assertEquals(
            "<div>plain</div><script>b</script>",
            LocalGameHttpServer.insertBeforeTag(noHead, "</body>", "<script>b</script>", prependIfMissing = false)
        )
    }

    @Test
    fun isSafeRelativePath_allowsValidFilesInsideAppDir() {
        val appDir = tempFolder.newFolder("apps", "demo-game")
        val subDir = File(appDir, "sub").apply { mkdirs() }
        val indexFile = File(appDir, "index.html").apply { writeText("<html></html>") }
        val coverFile = File(subDir, "cover.png").apply { writeBytes(byteArrayOf(1, 2, 3)) }

        val resolvedIndex = PlayOnTVAppStore.isSafeRelativePath(appDir, "index.html")
        val resolvedCover = PlayOnTVAppStore.isSafeRelativePath(appDir, "sub/cover.png")

        assertNotNull(resolvedIndex)
        assertEquals(indexFile.canonicalPath, resolvedIndex!!.canonicalPath)
        assertNotNull(resolvedCover)
        assertEquals(coverFile.canonicalPath, resolvedCover!!.canonicalPath)
    }

    @Test
    fun isSafeRelativePath_rejectsTraversalAbsoluteAndEscapingSymlinks() {
        val appsRoot = tempFolder.newFolder("apps_root")
        val appDir = File(appsRoot, "demo").apply { mkdirs() }
        val siblingDir = File(appsRoot, "demo_secret").apply { mkdirs() }
        val secretFile = File(siblingDir, "secret.txt").apply { writeText("secret") }

        assertNull(PlayOnTVAppStore.isSafeRelativePath(appDir, "../escape.html"))
        assertNull(PlayOnTVAppStore.isSafeRelativePath(appDir, "../demo_secret/secret.txt"))
        assertNull(PlayOnTVAppStore.isSafeRelativePath(appDir, "/etc/passwd"))
        assertNull(PlayOnTVAppStore.isSafeRelativePath(appDir, "\\etc\\passwd"))
        assertNull(PlayOnTVAppStore.isSafeRelativePath(appDir, "."))
        assertNull(PlayOnTVAppStore.isSafeRelativePath(appDir, ""))
        assertNull(PlayOnTVAppStore.isSafeRelativePath(appDir, "a\u0000b"))

        // Verify symlink escaping appDir is also blocked
        val symlink = File(appDir, "evil_link.html").toPath()
        val createdLink = try {
            Files.createSymbolicLink(symlink, secretFile.toPath())
            true
        } catch (_: Throwable) {
            false
        }
        if (createdLink) {
            assertNull(PlayOnTVAppStore.isSafeRelativePath(appDir, "evil_link.html"))
        }
    }

    @Test
    fun decodeUrlPath_preservesPlusAndRejectsMalformedPercent() {
        assertEquals("/apps/foo+bar/a b.js", LocalGameHttpServer.decodeUrlPath("/apps/foo+bar/a%20b.js"))
        assertEquals("/apps/a+b/中文.html", LocalGameHttpServer.decodeUrlPath("/apps/a%2Bb/%E4%B8%AD%E6%96%87.html"))
        assertEquals("/plain/path", LocalGameHttpServer.decodeUrlPath("/plain/path"))
        assertNull(LocalGameHttpServer.decodeUrlPath("/apps/bad%ZZpath"))
        assertNull(LocalGameHttpServer.decodeUrlPath("/apps/trunc%2"))
        assertNull(LocalGameHttpServer.decodeUrlPath("/apps/trailing%"))
    }

    @Test
    fun rewriteDynamicHtml_withoutClosingHead_preservesDoctypeAtStart() {
        val withHtmlTag = "<!DOCTYPE html><html lang=\"en\"><body><h1>Game</h1></body></html>"
        val rewrittenWithHtml = LocalGameHttpServer.rewriteDynamicHtml(withHtmlTag, perfScript = "<script>perf()</script>")
        assertTrue(rewrittenWithHtml.startsWith("<!DOCTYPE html>"))
        assertTrue(rewrittenWithHtml.contains("""<html lang="en"><script src="/sdk/w3c-bridge.js"></script><body>"""))
        assertTrue(rewrittenWithHtml.contains("<script>perf()</script></body>"))

        val doctypeOnly = "<!DOCTYPE html><body><h1>Minimal</h1></body>"
        val rewrittenDoctypeOnly = LocalGameHttpServer.rewriteDynamicHtml(doctypeOnly, perfScript = "<script>perf()</script>")
        assertTrue(rewrittenDoctypeOnly.startsWith("<!DOCTYPE html>"))
        assertTrue(rewrittenDoctypeOnly.contains("""<!DOCTYPE html><script src="/sdk/w3c-bridge.js"></script><body>"""))
    }

    @Test
    fun isReservedBuiltinId_blocksTennisAndAllowsCustomIds() {
        assertTrue(PlayOnTVAppStore.isReservedBuiltinId("tennis"))
        assertTrue(PlayOnTVAppStore.isReservedBuiltinId("TENNIS"))
        assertTrue(PlayOnTVAppStore.isReservedBuiltinId(" tennis "))
        assertFalse(PlayOnTVAppStore.isReservedBuiltinId("tennis-2"))
        assertFalse(PlayOnTVAppStore.isReservedBuiltinId("my-game"))
    }
}
