// SPDX-License-Identifier: MIT
package com.mobiledebugkit

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.Gravity
import android.view.MotionEvent
import android.view.PixelCopy
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import com.tonoteam.playontv.R
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Zero-Compose native Android View floating issue-reporter + PixelCopy screenshot annotator
 * speaking the exact Mobile Debug Kit `/report` JSON protocol (works on both Android TV & phones).
 */
@SuppressLint("ViewConstructor")
class DebugIssueReporterOverlayView(
    private val activity: Activity,
    private val screenProvider: () -> String,
    private val extraProvider: () -> Map<String, String> = { emptyMap() },
    private val onPickSystemImage: (() -> Unit)? = null,
    private val categories: List<String> = listOf("蓝牙连接", "UI / 显示", "体感识别", "性能 / 卡顿", "其他"),
) : FrameLayout(activity) {

    private enum class Tool { PEN, RECT }

    private sealed class Annotation(val color: Int) {
        class Freehand(color: Int, val points: List<Pair<Float, Float>>) : Annotation(color)
        class RectBox(color: Int, val l: Float, val t: Float, val r: Float, val b: Float) : Annotation(color)
    }

    private val palette = listOf(Color.parseColor("#FF3B30"), Color.parseColor("#FFD60A"), Color.parseColor("#32D2FF"))
    private val mainHandler = Handler(Looper.getMainLooper())
    private val uploadExecutor = Executors.newSingleThreadExecutor()

    private val fab: TextView
    private var editorOverlay: View? = null
    private var canvasView: AnnotationCanvasView? = null
    private var currentBitmap: Bitmap? = null
    private var screenshotSource: String = "in_app_window"
    private var recentEvents: List<Map<String, Any?>> = emptyList()
    private var selectedCategory: String = categories.first()
    private var selectedTool: Tool = Tool.PEN
    private var selectedColor: Int = palette.first()

    init {
        layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
        elevation = dp(40).toFloat()

        fab = TextView(activity).apply {
            text = "🐞"
            textSize = 18f
            gravity = Gravity.CENTER
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#EB181B22"))
                setStroke(dp(2), Color.parseColor("#D9FF453A"))
            }
            val size = dp(44)
            layoutParams = LayoutParams(size, size).apply {
                gravity = Gravity.TOP or Gravity.END
                topMargin = dp(64)
                rightMargin = dp(12)
            }
            setupDraggableFab(this)
        }
        addView(fab)
    }

    override fun onDetachedFromWindow() {
        super.onDetachedFromWindow()
        closeEditor()
        mainHandler.removeCallbacksAndMessages(null)
        uploadExecutor.shutdownNow()
    }

    fun isEditorOpen(): Boolean = editorOverlay != null

    fun closeEditor() {
        editorOverlay?.let { removeView(it) }
        editorOverlay = null
        canvasView = null
        currentBitmap?.let { if (!it.isRecycled) it.recycle() }
        currentBitmap = null
        fab.visibility = View.VISIBLE
    }

    fun onSystemImagePicked(uri: Uri) {
        if (uploadExecutor.isShutdown) return
        uploadExecutor.execute {
            val decoded = runCatching {
                activity.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it) }
            }.getOrNull() ?: return@execute
            mainHandler.post {
                if (!isAttachedToWindow || editorOverlay == null) {
                    if (!decoded.isRecycled) decoded.recycle()
                    return@post
                }
                currentBitmap?.let { if (it !== decoded && !it.isRecycled) it.recycle() }
                currentBitmap = decoded
                screenshotSource = "system_screenshot"
                canvasView?.setBitmap(decoded)
            }
        }
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun setupDraggableFab(v: View) {
        var downRawX = 0f
        var downRawY = 0f
        var startTx = 0f
        var startTy = 0f
        var dragged = false
        v.setOnTouchListener { view, ev ->
            when (ev.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downRawX = ev.rawX
                    downRawY = ev.rawY
                    startTx = view.translationX
                    startTy = view.translationY
                    dragged = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = ev.rawX - downRawX
                    val dy = ev.rawY - downRawY
                    if (!dragged && hypot(dx.toDouble(), dy.toDouble()) > dp(6)) dragged = true
                    if (dragged) {
                        view.translationX = startTx + dx
                        view.translationY = startTy + dy
                    }
                    true
                }
                MotionEvent.ACTION_UP -> {
                    if (!dragged) launchCapture()
                    true
                }
                else -> false
            }
        }
    }

    fun launchCapture() {
        if (editorOverlay != null) return
        fab.visibility = View.INVISIBLE
        recentEvents = DebugTelemetry.recentEventsSnapshot()
        mainHandler.postDelayed({
            captureActivityBitmap { bmp ->
                currentBitmap = bmp
                screenshotSource = "in_app_window"
                openEditorDialog()
            }
        }, 60L)
    }

    private fun captureActivityBitmap(onDone: (Bitmap?) -> Unit) {
        val window = activity.window
        val decor = window?.decorView
        if (window == null || decor == null || decor.width <= 0 || decor.height <= 0) {
            onDone(null)
            return
        }
        val bmp = runCatching { Bitmap.createBitmap(decor.width, decor.height, Bitmap.Config.ARGB_8888) }.getOrNull()
        if (bmp == null) {
            onDone(null)
            return
        }
        try {
            PixelCopy.request(window, bmp, { result ->
                if (result == PixelCopy.SUCCESS) {
                    onDone(bmp)
                } else {
                    runCatching { decor.draw(Canvas(bmp)) }
                    onDone(bmp)
                }
            }, mainHandler)
            return
        } catch (_: Throwable) {
        }
        runCatching { decor.draw(Canvas(bmp)) }
        onDone(bmp)
    }

    private fun openEditorDialog() {
        val root = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#F50D0F14"))
            setPadding(dp(16), dp(12), dp(16), dp(12))
            isClickable = true
            layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
        }

        // Top Bar
        val topBar = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val title = TextView(activity).apply {
            text = resources.getString(R.string.debug_reporter_title, DebugTelemetry.appId())
            setTextColor(Color.WHITE)
            textSize = 15f
            paint.isFakeBoldText = true
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        topBar.addView(title)
        if (onPickSystemImage != null) {
            topBar.addView(makeChipBtn("导入系统图", "#1E293B") { onPickSystemImage.invoke() })
        }
        topBar.addView(makeChipBtn("撤销", "#1E293B") { canvasView?.undo() })
        topBar.addView(makeChipBtn("清空", "#3B1822") { canvasView?.clear() })
        topBar.addView(makeChipBtn("关闭", "#1E293B") { closeEditor() })
        root.addView(topBar)

        // Main Landscape Split: Left = Screenshot Canvas, Right = Controls & Note
        val body = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                0,
                1f
            ).apply { topMargin = dp(8) }
        }

        val cView = AnnotationCanvasView(activity).apply {
            currentBitmap?.let { setBitmap(it) }
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 58f).apply {
                rightMargin = dp(12)
            }
        }
        canvasView = cView
        body.addView(cView)

        val side = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(10), dp(12), dp(10))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#161922"))
                cornerRadius = dp(12).toFloat()
            }
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 42f)
        }

        // Tool + Color row
        val toolRow = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        lateinit var btnPen: TextView
        lateinit var btnRect: TextView
        fun refreshToolBtns() {
            btnPen.background = pillBg(if (selectedTool == Tool.PEN) "#FFFFFF" else "#232938")
            btnPen.setTextColor(if (selectedTool == Tool.PEN) Color.BLACK else Color.WHITE)
            btnRect.background = pillBg(if (selectedTool == Tool.RECT) "#FFFFFF" else "#232938")
            btnRect.setTextColor(if (selectedTool == Tool.RECT) Color.BLACK else Color.WHITE)
        }
        btnPen = makeChipBtn("画笔", "#FFFFFF") { selectedTool = Tool.PEN; refreshToolBtns() }
        btnRect = makeChipBtn("框选", "#232938") { selectedTool = Tool.RECT; refreshToolBtns() }
        refreshToolBtns()
        toolRow.addView(btnPen)
        toolRow.addView(btnRect)

        val colorDots = mutableListOf<View>()
        fun refreshColors() {
            colorDots.forEachIndexed { idx, v ->
                val c = palette[idx]
                v.background = GradientDrawable().apply {
                    shape = GradientDrawable.OVAL
                    setColor(c)
                    setStroke(dp(if (selectedColor == c) 3 else 1), if (selectedColor == c) Color.WHITE else Color.parseColor("#55FFFFFF"))
                }
            }
        }
        for (c in palette) {
            val dot = View(activity).apply {
                val sz = dp(24)
                layoutParams = LinearLayout.LayoutParams(sz, sz).apply { leftMargin = dp(8) }
                setOnClickListener { selectedColor = c; refreshColors() }
            }
            colorDots.add(dot)
            toolRow.addView(dot)
        }
        refreshColors()
        side.addView(toolRow)

        // Category pills
        val catRow = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                topMargin = dp(10)
            }
        }
        val catBtns = mutableListOf<Pair<String, TextView>>()
        fun refreshCats() {
            for ((cat, tv) in catBtns) {
                tv.background = pillBg(if (selectedCategory == cat) "#2563EB" else "#232938")
            }
        }
        for (cat in categories) {
            val tv = makeChipBtn(cat, "#232938") { selectedCategory = cat; refreshCats() }
            catBtns.add(cat to tv)
            catRow.addView(tv)
        }
        refreshCats()
        side.addView(catRow)

        // Note input
        val noteInput = EditText(activity).apply {
            hint = "补充现象或复现步骤（可选）…"
            setHintTextColor(Color.parseColor("#64748B"))
            setTextColor(Color.WHITE)
            textSize = 13f
            gravity = Gravity.TOP or Gravity.START
            setPadding(dp(10), dp(8), dp(10), dp(8))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#0E1016"))
                cornerRadius = dp(10).toFloat()
            }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                0,
                1f
            ).apply { topMargin = dp(10) }
        }
        side.addView(noteInput)

        val statusLabel = TextView(activity).apply {
            text = resources.getString(R.string.debug_reporter_status_attached, recentEvents.size)
            setTextColor(Color.parseColor("#94A3B8"))
            textSize = 11f
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                topMargin = dp(6)
            }
        }
        side.addView(statusLabel)

        val submitBtn = Button(activity).apply {
            text = "上报到电脑"
            textSize = 14f
            setTextColor(Color.WHITE)
            background = pillBg("#2563EB", dp(10))
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(40)).apply {
                topMargin = dp(8)
            }
            setOnClickListener {
                if (uploadExecutor.isShutdown) return@setOnClickListener
                isEnabled = false
                text = "正在上报…"
                val note = noteInput.text.toString().trim()
                val items = cView.snapshotAnnotations()
                val bmpCopy = currentBitmap?.takeIf { !it.isRecycled }?.let { src ->
                    runCatching { src.copy(Bitmap.Config.ARGB_8888, false) }.getOrNull()
                }
                val screen = screenProvider()
                val extra = extraProvider()
                val category = selectedCategory
                val sourceTag = screenshotSource
                val eventsSnapshot = recentEvents
                uploadExecutor.execute {
                    val (ok, msg) = try {
                        uploadReport(bmpCopy, items, screen, extra, category, note, sourceTag, eventsSnapshot)
                    } finally {
                        bmpCopy?.let { if (!it.isRecycled) it.recycle() }
                    }
                    mainHandler.post {
                        isEnabled = true
                        text = "上报到电脑"
                        statusLabel.text = msg
                        statusLabel.setTextColor(if (ok) Color.parseColor("#4ADE80") else Color.parseColor("#F87171"))
                    }
                }
            }
        }
        side.addView(submitBtn)

        body.addView(side)
        root.addView(body)
        editorOverlay = root
        addView(root)
    }

    private fun uploadReport(
        source: Bitmap?,
        items: List<Annotation>,
        screen: String,
        extra: Map<String, String>,
        category: String,
        note: String,
        sourceTag: String,
        eventsSnapshot: List<Map<String, Any?>>
    ): Pair<Boolean, String> {
        val origin = DebugTelemetry.collectorOrigin() ?: DebugTelemetry.DEFAULT_COLLECTOR_ORIGIN
        val appId = DebugTelemetry.appId()
        val b64 = if (source != null && !source.isRecycled) runCatching { renderPngBase64(source, items) }.getOrDefault("") else ""
        val payload = JSONObject().apply {
            put("app_id", appId)
            put("platform", "android")
            put("device", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
            put("os", "Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
            put("screen", screen)
            put("screenshot_source", sourceTag)
            put("category", category)
            put("note", note)
            extra.forEach { (k, v) -> put(k, v) }
            put("recent_events", JSONArray(eventsSnapshot.map { JSONObject(it) }))
            put("screenshot_base64", b64)
        }
        val origins = if (origin.contains("127.0.0.1")) listOf(origin) else listOf(origin, "http://127.0.0.1:18923")
        val bytes = payload.toString().toByteArray(Charsets.UTF_8)
        var lastErr = "无法连接电脑"
        for (target in origins) {
            var conn: HttpURLConnection? = null
            try {
                conn = (URL("${target.trimEnd('/')}/report").openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 2500
                    readTimeout = 10000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                    setRequestProperty("X-App-Id", appId)
                }
                conn.setFixedLengthStreamingMode(bytes.size)
                conn.outputStream.use { it.write(bytes) }
                val code = conn.responseCode
                if (code in 200..299) return true to "已上报到电脑（HTTP $code）"
                lastErr = "HTTP $code"
            } catch (t: Throwable) {
                lastErr = t.message ?: t.javaClass.simpleName
            } finally {
                runCatching { conn?.disconnect() }
            }
        }
        return false to "上报失败：$lastErr"
    }

    private fun renderPngBase64(source: Bitmap, items: List<Annotation>): String {
        val scale = min(1f, 1440f / max(source.width, source.height).coerceAtLeast(1))
        val w = (source.width * scale).roundToInt().coerceAtLeast(1)
        val h = (source.height * scale).roundToInt().coerceAtLeast(1)
        val out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        try {
            val c = Canvas(out)
            c.drawBitmap(source, Rect(0, 0, source.width, source.height), Rect(0, 0, w, h), Paint(Paint.FILTER_BITMAP_FLAG))
            val p = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                strokeWidth = (w * 0.008f).coerceIn(4f, 12f)
                strokeCap = Paint.Cap.ROUND
                strokeJoin = Paint.Join.ROUND
            }
            for (item in items) {
                p.color = item.color
                when (item) {
                    is Annotation.Freehand -> if (item.points.size > 1) {
                        val path = Path().apply {
                            moveTo(item.points[0].first * w, item.points[0].second * h)
                            for (i in 1 until item.points.size) lineTo(item.points[i].first * w, item.points[i].second * h)
                        }
                        c.drawPath(path, p)
                    }
                    is Annotation.RectBox -> c.drawRect(item.l * w, item.t * h, item.r * w, item.b * h, p)
                }
            }
            val baos = ByteArrayOutputStream()
            out.compress(Bitmap.CompressFormat.PNG, 100, baos)
            return Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)
        } finally {
            out.recycle()
        }
    }

    private inner class AnnotationCanvasView(ctx: Context) : View(ctx) {
        private var bmp: Bitmap? = null
        private val items = ArrayList<Annotation>()
        private var activePoints: MutableList<Pair<Float, Float>>? = null
        private var rectStart: Pair<Float, Float>? = null
        private var rectEnd: Pair<Float, Float>? = null
        private val imgRect = Rect()
        private val srcRect = Rect()
        private val bitmapPaint = Paint(Paint.FILTER_BITMAP_FLAG)
        private val strokePath = Path()
        private val drawPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }

        fun setBitmap(b: Bitmap) {
            bmp = b
            items.clear()
            invalidate()
        }

        fun undo() {
            if (items.isNotEmpty()) {
                items.removeAt(items.lastIndex)
                invalidate()
            }
        }

        fun clear() {
            items.clear()
            invalidate()
        }

        fun snapshotAnnotations(): List<Annotation> = items.toList()

        private fun computeImageRect() {
            val b = bmp
            if (b == null || b.isRecycled || width <= 0 || height <= 0) {
                imgRect.set(0, 0, width, height)
                return
            }
            val scale = min(width.toFloat() / b.width, height.toFloat() / b.height)
            val dw = (b.width * scale).roundToInt()
            val dh = (b.height * scale).roundToInt()
            val left = (width - dw) / 2
            val top = (height - dh) / 2
            imgRect.set(left, top, left + dw, top + dh)
        }

        private fun norm(x: Float, y: Float): Pair<Float, Float> {
            computeImageRect()
            val nx = ((x - imgRect.left) / imgRect.width().coerceAtLeast(1)).coerceIn(0f, 1f)
            val ny = ((y - imgRect.top) / imgRect.height().coerceAtLeast(1)).coerceIn(0f, 1f)
            return nx to ny
        }

        @SuppressLint("ClickableViewAccessibility")
        override fun onTouchEvent(event: MotionEvent): Boolean {
            val pt = norm(event.x, event.y)
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    if (selectedTool == Tool.PEN) {
                        activePoints = mutableListOf(pt)
                    } else {
                        rectStart = pt
                        rectEnd = pt
                    }
                    invalidate()
                    return true
                }
                MotionEvent.ACTION_MOVE -> {
                    if (selectedTool == Tool.PEN) activePoints?.add(pt) else rectEnd = pt
                    invalidate()
                    return true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    if (selectedTool == Tool.PEN) {
                        activePoints?.let { if (it.size >= 2) items.add(Annotation.Freehand(selectedColor, it.toList())) }
                        activePoints = null
                    } else {
                        val s = rectStart
                        val e = rectEnd
                        if (s != null && e != null && (abs(e.first - s.first) > 0.01f || abs(e.second - s.second) > 0.01f)) {
                            items.add(Annotation.RectBox(selectedColor, min(s.first, e.first), min(s.second, e.second), max(s.first, e.first), max(s.second, e.second)))
                        }
                        rectStart = null
                        rectEnd = null
                    }
                    invalidate()
                    return true
                }
            }
            return super.onTouchEvent(event)
        }

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            canvas.drawColor(Color.parseColor("#1A1D26"))
            computeImageRect()
            bmp?.takeIf { !it.isRecycled }?.let { b ->
                srcRect.set(0, 0, b.width, b.height)
                canvas.drawBitmap(b, srcRect, imgRect, bitmapPaint)
            }
            drawPaint.strokeWidth = (imgRect.width() * 0.008f).coerceIn(4f, 10f)
            fun fx(nx: Float) = imgRect.left + nx * imgRect.width()
            fun fy(ny: Float) = imgRect.top + ny * imgRect.height()

            fun drawLine(color: Int, pts: List<Pair<Float, Float>>) {
                if (pts.size < 2) return
                drawPaint.color = color
                strokePath.reset()
                strokePath.moveTo(fx(pts[0].first), fy(pts[0].second))
                for (i in 1 until pts.size) strokePath.lineTo(fx(pts[i].first), fy(pts[i].second))
                canvas.drawPath(strokePath, drawPaint)
            }

            for (item in items) {
                when (item) {
                    is Annotation.Freehand -> drawLine(item.color, item.points)
                    is Annotation.RectBox -> {
                        drawPaint.color = item.color
                        canvas.drawRect(fx(item.l), fy(item.t), fx(item.r), fy(item.b), drawPaint)
                    }
                }
            }
            activePoints?.let { drawLine(selectedColor, it) }
            val s = rectStart
            val e = rectEnd
            if (s != null && e != null) {
                drawPaint.color = selectedColor
                canvas.drawRect(fx(min(s.first, e.first)), fy(min(s.second, e.second)), fx(max(s.first, e.first)), fy(max(s.second, e.second)), drawPaint)
            }
        }
    }

    private fun makeChipBtn(text: String, bgHex: String, onClick: () -> Unit): TextView = TextView(activity).apply {
        this.text = text
        setTextColor(Color.WHITE)
        textSize = 11.5f
        setPadding(dp(10), dp(5), dp(10), dp(5))
        background = pillBg(bgHex)
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            rightMargin = dp(6)
        }
        setOnClickListener { onClick() }
    }

    private fun pillBg(hex: String, radiusPx: Int = dp(999)): GradientDrawable = GradientDrawable().apply {
        setColor(Color.parseColor(hex))
        cornerRadius = radiusPx.toFloat()
    }

    private fun dp(v: Int): Int = (v * activity.resources.displayMetrics.density).roundToInt()
}
