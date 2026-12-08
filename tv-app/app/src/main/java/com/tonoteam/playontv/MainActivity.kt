// SPDX-License-Identifier: MIT
package com.tonoteam.playontv

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Outline
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.TextUtils
import android.util.DisplayMetrics
import android.util.Log
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewCompat
import com.mobiledebugkit.DebugIssueReporterOverlayView
import com.mobiledebugkit.DebugTelemetry
import com.tonoteam.playontv.protocol.DeepLinkPolicy
import org.json.JSONObject
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.Executors
import kotlin.math.roundToInt

class MainActivity : AppCompatActivity(), VoiceStickBleManager.Listener, PhoneImuReceiver.Listener, DsuMotionReceiver.Listener {

    companion object {
        private const val TAG = "PlayOnTV"
        private const val REQ_BLE_PERMS = 1001
        private const val BASE_URL = "http://127.0.0.1:8788"
    }

    private lateinit var homeDashboard: FrameLayout
    private lateinit var lobbyView: LinearLayout
    private lateinit var controllerView: LinearLayout
    private lateinit var lobbyGridContainer: LinearLayout
    private lateinit var btnResumeGame: Button
    private lateinit var btnControllerHub: LinearLayout
    private lateinit var lobbyCtrlDot: View
    private lateinit var lobbyCtrlText: TextView
    private lateinit var btnBackToLobby: Button

    private lateinit var gameStage: FrameLayout
    private lateinit var webView: WebView
    private lateinit var gameStatusPill: LinearLayout
    private lateinit var gameStatusDot: View
    private lateinit var gameStatusText: TextView

    private lateinit var bleDiagText: TextView
    private lateinit var phoneLanText: TextView
    private lateinit var connectedList: LinearLayout
    private lateinit var availableSection: LinearLayout
    private lateinit var scannedList: LinearLayout
    private lateinit var btnRescan: Button
    private lateinit var btnSysBt: Button

    private lateinit var httpServer: LocalGameHttpServer
    private lateinit var bleManager: VoiceStickBleManager
    private lateinit var phoneReceiver: PhoneImuReceiver
    private lateinit var dsuReceiver: DsuMotionReceiver
    private lateinit var wsServer: MotionWebSocketServer

    private val coverExecutor = Executors.newFixedThreadPool(2)
    private val lobbyGameCardViews = ArrayList<View>()
    private var lastLobbyAppsKey = ""
    private var lobbyCtrlDotDrawable: GradientDrawable? = null
    private var lastLobbyCtrlKey = ""

    private var currentBleConnected: List<VoiceStickBleManager.ConnectedStickInfo> = emptyList()
    private var currentPhones: List<VoiceStickBleManager.ConnectedStickInfo> = emptyList()
    private var currentDsuDevices: List<VoiceStickBleManager.ConnectedStickInfo> = emptyList()
    private var currentCandidates: List<VoiceStickBleManager.ScannedStick> = emptyList()
    private var lastConnectedRenderKey = ""
    private var lastScannedRenderKey = ""
    private var lastStatusPillKey = ""
    private var statusPillDotDrawable: GradientDrawable? = null
    private var hasLoadedGame = false
    @Volatile
    private var currentGameUrl = ""
    private var pageLoadStartMs = 0L
    private var webViewVersionLabel = "unknown"
    private var webViewScalePct = 100
    private var webViewPaused = false
    private var debugOverlay: DebugIssueReporterOverlayView? = null

    private val pickSystemImageLauncher =
        registerForActivityResult(ActivityResultContracts.GetContent()) { uri ->
            if (uri != null) debugOverlay?.onSystemImagePicked(uri)
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        AdbAutoHeal.healIfPermitted(this, reason = "activity_create")
        if (BuildConfig.DEBUG) {
            DebugTelemetry.enable(
                appId = "playontv",
                collectorOrigin = DebugTelemetry.DEFAULT_COLLECTOR_ORIGIN,
                deviceLabel = "${Build.MANUFACTURER} ${Build.MODEL}".trim()
            )
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        setContentView(R.layout.activity_main)
        enableImmersiveFullscreen()

        homeDashboard = findViewById(R.id.home_dashboard)
        lobbyView = findViewById(R.id.lobby_view)
        controllerView = findViewById(R.id.controller_view)
        lobbyGridContainer = findViewById(R.id.lobby_grid_container)
        btnResumeGame = findViewById(R.id.btn_resume_game)
        btnControllerHub = findViewById(R.id.btn_controller_hub)
        lobbyCtrlDot = findViewById(R.id.lobby_ctrl_dot)
        lobbyCtrlText = findViewById(R.id.lobby_ctrl_text)
        btnBackToLobby = findViewById(R.id.btn_back_to_lobby)

        gameStage = findViewById(R.id.game_stage)
        webView = findViewById(R.id.game_webview)
        gameStatusPill = findViewById(R.id.game_status_pill)
        gameStatusPill.visibility = View.GONE
        gameStatusDot = findViewById(R.id.game_status_dot)
        gameStatusText = findViewById(R.id.game_status_text)

        bleDiagText = findViewById(R.id.ble_diag_text)
        phoneLanText = findViewById(R.id.phone_lan_text)
        connectedList = findViewById(R.id.connected_list)
        availableSection = findViewById(R.id.available_section)
        scannedList = findViewById(R.id.scanned_list)
        btnRescan = findViewById(R.id.btn_rescan)
        btnSysBt = findViewById(R.id.btn_sys_bt)

        webViewVersionLabel = try {
            WebViewCompat.getCurrentWebViewPackage(this)?.versionName ?: "内置"
        } catch (_: Throwable) {
            "内置"
        }

        // Start local offline HTTP server (127.0.0.1:8788), BLE Central, LAN Phone IMU Receiver (47893/47894), and WS Motion Bridge (127.0.0.1:47892)
        val dynamicAppsDir = PlayOnTVAppStore.getDynamicAppsDir(this)
        Log.i(TAG, "PlayOnTV dynamic apps dir: ${dynamicAppsDir.absolutePath}")
        httpServer = LocalGameHttpServer(
            assets = assets,
            port = 8788,
            dynamicAppsDir = dynamicAppsDir,
            appListJsonProvider = {
                PlayOnTVAppStore.toJsonArray(PlayOnTVAppStore.loadAllApps(this, assets, BASE_URL))
            }
        ).also { it.start() }
        bleManager = VoiceStickBleManager(applicationContext).also { it.listener = this }
        phoneReceiver = PhoneImuReceiver().also {
            it.listener = this
            it.start()
        }
        dsuReceiver = DsuMotionReceiver().also {
            it.listener = this
            it.start()
        }
        wsServer = MotionWebSocketServer(bleManager, phoneReceiver, 47892, dsuReceiver).also { it.start() }

        setupWebView()
        pauseWebViewIfNeeded()
        setupControls()
        renderNativeLobbyGrid()
        updateLobbyControllerButton()
        updatePhoneLanSummary()
        renderConnectedList(force = true)
        renderScannedList(force = true)

        if (BuildConfig.DEBUG) {
            val rootContainer = findViewById<FrameLayout>(R.id.root_container)
            val overlay = DebugIssueReporterOverlayView(
                activity = this,
                screenProvider = {
                    when {
                        gameStage.visibility == View.VISIBLE -> "game:$currentGameUrl"
                        controllerView.visibility == View.VISIBLE -> "controller_hub"
                        else -> "native_lobby"
                    }
                },
                extraProvider = {
                    val d = bleManager.getDiagnostics()
                    mapOf(
                        "webview_version" to webViewVersionLabel,
                        "connected_sticks" to allConnectedControllers().joinToString(",") { "${it.name}(${it.hz}Hz)" },
                        "ble_diag" to "bt=${d.btEnabled},loc=${d.locationEnabled},raw=${d.rawScanPackets},bonded=${d.bondedTotalCount}",
                        "phone_lan" to "${phoneReceiver.getLanIpAddress() ?: "none"}:${phoneReceiver.wsPort}/${phoneReceiver.udpPort}"
                    )
                },
                onPickSystemImage = { pickSystemImageLauncher.launch("image/*") }
            )
            rootContainer.addView(overlay)
            debugOverlay = overlay
        }

        val dm = resources.displayMetrics
        val initDiag = bleManager.getDiagnostics()
        DebugTelemetry.record(
            "app.launch",
            mapOf(
                "ok" to true,
                "version" to BuildConfig.VERSION_NAME,
                "android_version" to Build.VERSION.RELEASE,
                "api" to Build.VERSION.SDK_INT,
                "webview_version" to webViewVersionLabel,
                "screen_w" to dm.widthPixels,
                "screen_h" to dm.heightPixels,
                "density" to dm.density,
                "webview_scale_pct" to webViewScalePct,
                "has_ble" to initDiag.hasBleFeature,
                "bt_enabled" to initDiag.btEnabled,
                "location_enabled" to initDiag.locationEnabled,
                "bonded_count" to initDiag.bondedTotalCount
            )
        )

        // Default focus on first game poster card so TV remote D-Pad + OK / controller primary works immediately!
        (lobbyGameCardViews.firstOrNull() ?: btnControllerHub).requestFocus()
        if (initDiag.hasBleFeature && initDiag.btAdapterPresent) {
            ensureBlePermissionsAndStart()
        } else {
            updateDiagnosticsUI(initDiag)
        }

        // Handle playontv:// Deep Link or legacy start_url extra
        handleDeepLinkIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleDeepLinkIntent(intent)
    }

    private fun handleDeepLinkIntent(launchIntent: Intent?) {
        if (launchIntent == null) return
        val data = launchIntent.data
        if (data != null && data.scheme.equals("playontv", ignoreCase = true)) {
            val host = (data.host ?: "").lowercase()
            Log.i(TAG, "PlayOnTV Deep Link: $data")
            DebugTelemetry.record("deeplink.open", mapOf("uri" to data.toString(), "host" to host, "ok" to true))
            when (host) {
                "open" -> {
                    val appId = data.pathSegments.firstOrNull()?.trim().orEmpty()
                    renderNativeLobbyGrid(force = true)
                    val app = PlayOnTVAppStore.resolveAppById(this, assets, BASE_URL, appId)
                    if (app != null) {
                        val sep = if (app.url.contains("?")) "&" else "?"
                        launchGame("${app.url}${sep}_r=${System.currentTimeMillis()}")
                    } else {
                        Log.w(TAG, "PlayOnTV app not found for id='$appId'")
                        showHomeDashboard()
                    }
                    return
                }
                "url" -> {
                    val src = data.getQueryParameter("src")?.trim().orEmpty()
                    if (isAllowedGameUrl(src)) {
                        launchGame(src)
                    } else {
                        Log.w(TAG, "Rejected disallowed deep link url: $src")
                    }
                    return
                }
                "home", "refresh" -> {
                    renderNativeLobbyGrid(force = true)
                    showHomeDashboard()
                    return
                }
                "dsu" -> {
                    val host = data.getQueryParameter("host")?.trim().orEmpty()
                    val port = data.getQueryParameter("port")?.toIntOrNull() ?: DsuMotionReceiver.DEFAULT_PORT
                    if (DeepLinkPolicy.isAllowedDsuHost(host) && port in 1..65535) {
                        dsuReceiver.subscribeServer(host, port)
                    } else {
                        Log.w(TAG, "Rejected disallowed DSU deep link target: host=$host port=$port")
                    }
                    return
                }
            }
        }
        launchIntent.getStringExtra("start_url")?.trim()?.let { url ->
            if (isAllowedGameUrl(url)) {
                launchGame(url)
            } else {
                Log.w(TAG, "Rejected disallowed start_url extra: $url")
            }
        }
    }

    override fun onResume() {
        super.onResume()
        enableImmersiveFullscreen()
        if (gameStage.visibility == View.VISIBLE) {
            resumeWebViewIfNeeded()
        } else {
            pauseWebViewIfNeeded()
        }
        updatePhoneLanSummary()
        // When returning from system Bluetooth / pairing dialog, immediately refresh bonded sticks!
        if (hasBlePermissions()) {
            bleManager.reconnectSavedDevices()
            currentCandidates = bleManager.getVisibleCandidates()
            renderConnectedList()
            renderScannedList()
            updateDiagnosticsUI(bleManager.getDiagnostics())
        }
    }

    override fun onPause() {
        bleManager.stopScanning()
        pauseWebViewIfNeeded()
        super.onPause()
    }

    private fun pauseWebViewIfNeeded() {
        if (!webViewPaused) {
            webViewPaused = true
            try {
                webView.onPause()
                webView.pauseTimers()
            } catch (_: Throwable) {
            }
        }
    }

    private fun resumeWebViewIfNeeded() {
        if (webViewPaused) {
            webViewPaused = false
            try {
                webView.resumeTimers()
                webView.onResume()
            } catch (_: Throwable) {
            }
        }
    }

    override fun onDestroy() {
        coverExecutor.shutdownNow()
        wsServer.stop()
        dsuReceiver.stop()
        phoneReceiver.stop()
        bleManager.stop()
        httpServer.stop()
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.destroy()
        super.onDestroy()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) enableImmersiveFullscreen()
    }

    private fun enableImmersiveFullscreen() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val ctrl = WindowInsetsControllerCompat(window, window.decorView)
        ctrl.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        ctrl.hide(WindowInsetsCompat.Type.systemBars())
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        // Keep DevTools disabled during normal TV play to avoid Chromium 66 inspector overhead
        WebView.setWebContentsDebuggingEnabled(false)
        // Keep LAYER_TYPE_NONE (activity already has android:hardwareAccelerated=true);
        // LAYER_TYPE_HARDWARE forces a redundant 1080p offscreen FBO copy per WebGL frame on Mali-G31!
        webView.setLayerType(View.LAYER_TYPE_NONE, null)
        webView.setBackgroundColor(Color.BLACK)
        webView.overScrollMode = View.OVER_SCROLL_NEVER

        // Compute exact desktop 1280px 16:9 scale so 960x540dp Redmi TVs NEVER trigger cramped mobile layouts!
        val screenWidthPx = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            windowManager.currentWindowMetrics.bounds.width()
        } else {
            val dm = DisplayMetrics()
            @Suppress("DEPRECATION")
            windowManager.defaultDisplay.getRealMetrics(dm)
            dm.widthPixels
        }
        webViewScalePct = ((screenWidthPx / 1280.0) * 100.0).roundToInt().coerceIn(50, 300)
        webView.setInitialScale(webViewScalePct)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(false)
            builtInZoomControls = false
            textZoom = 100
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            allowFileAccess = false
            allowContentAccess = false
            cacheMode = WebSettings.LOAD_DEFAULT
        }
        webView.addJavascriptInterface(TvPerfBridge(), "__vsNative")
        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val target = request?.url?.toString()
                if (isWebLobbyUrl(target)) {
                    runOnUiThread { showHomeDashboard() }
                    return true
                }
                if (!isAllowedGameUrl(target)) {
                    Log.w(TAG, "Blocked WebView navigation to disallowed URL: $target")
                    return true
                }
                return false
            }

            @Deprecated("Deprecated in API 24")
            override fun shouldOverrideUrlLoading(view: WebView?, url: String?): Boolean {
                if (isWebLobbyUrl(url)) {
                    runOnUiThread { showHomeDashboard() }
                    return true
                }
                if (!isAllowedGameUrl(url)) {
                    Log.w(TAG, "Blocked WebView navigation to disallowed URL: $url")
                    return true
                }
                return false
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                if (isWebLobbyUrl(url)) {
                    view?.stopLoading()
                    runOnUiThread { showHomeDashboard() }
                    return
                }
                pageLoadStartMs = System.currentTimeMillis()
                currentGameUrl = url ?: currentGameUrl
                DebugTelemetry.record("web.page_start", mapOf("url" to (url ?: "")))
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                val dur = (System.currentTimeMillis() - pageLoadStartMs).coerceAtLeast(0L)
                DebugTelemetry.record("web.page_finish", mapOf("url" to (url ?: ""), "duration_ms" to dur, "ok" to true))
            }

            override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: WebResourceError?) {
                DebugTelemetry.record(
                    "web.error",
                    mapOf(
                        "ok" to false,
                        "url" to (request?.url?.toString() ?: ""),
                        "is_main_frame" to (request?.isForMainFrame ?: false),
                        "error_code" to (error?.errorCode ?: -1),
                        "description" to (error?.description?.toString() ?: "")
                    )
                )
            }

            override fun onReceivedHttpError(view: WebView?, request: WebResourceRequest?, errorResponse: WebResourceResponse?) {
                DebugTelemetry.record(
                    "web.http_error",
                    mapOf(
                        "ok" to false,
                        "url" to (request?.url?.toString() ?: ""),
                        "status_code" to (errorResponse?.statusCode ?: -1)
                    )
                )
            }

            override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
                val didCrash = detail?.didCrash() ?: false
                val priority = detail?.rendererPriorityAtExit() ?: -1
                Log.e(TAG, "WebView render process gone (didCrash=$didCrash, priority=$priority)")
                DebugTelemetry.record(
                    "web.render_process_gone",
                    mapOf(
                        "ok" to false,
                        "did_crash" to didCrash,
                        "priority" to priority,
                        "url" to currentGameUrl
                    )
                )
                runOnUiThread {
                    if (isDestroyed || isFinishing) return@runOnUiThread
                    val oldView = view ?: webView
                    try {
                        (oldView.parent as? ViewGroup)?.removeView(oldView)
                        oldView.destroy()
                    } catch (_: Throwable) {
                    }
                    val fresh = WebView(this@MainActivity).apply {
                        layoutParams = FrameLayout.LayoutParams(
                            FrameLayout.LayoutParams.MATCH_PARENT,
                            FrameLayout.LayoutParams.MATCH_PARENT
                        )
                    }
                    gameStage.addView(fresh, 0)
                    webView = fresh
                    webViewPaused = false
                    setupWebView()
                    hasLoadedGame = false
                    currentGameUrl = ""
                    showHomeDashboard()
                }
                return true
            }
        }
        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest?) {
                if (request == null) return
                if (isTrustedLocalOrigin(request.origin?.toString())) {
                    val allowed = request.resources.filter {
                        it == PermissionRequest.RESOURCE_AUDIO_CAPTURE ||
                            it == PermissionRequest.RESOURCE_VIDEO_CAPTURE ||
                            it == PermissionRequest.RESOURCE_MIDI_SYSEX
                    }.toTypedArray()
                    if (allowed.isNotEmpty()) {
                        request.grant(allowed)
                    } else {
                        request.deny()
                    }
                } else {
                    Log.w(TAG, "Denied WebView PermissionRequest from untrusted origin: ${request.origin}")
                    request.deny()
                }
            }

            override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean {
                if (consoleMessage != null) {
                    val lvl = consoleMessage.messageLevel()
                    Log.d(TAG, "[Web $lvl] ${consoleMessage.message()}")
                    if (lvl == ConsoleMessage.MessageLevel.ERROR || lvl == ConsoleMessage.MessageLevel.WARNING) {
                        DebugTelemetry.record(
                            "web.console",
                            mapOf(
                                "ok" to (lvl != ConsoleMessage.MessageLevel.ERROR),
                                "level" to lvl.name,
                                "message" to consoleMessage.message().take(320),
                                "source" to (consoleMessage.sourceId() ?: ""),
                                "line" to consoleMessage.lineNumber()
                            )
                        )
                    }
                }
                return true
            }
        }
    }

    private fun isTrustedLocalOrigin(rawUrl: String?): Boolean =
        DeepLinkPolicy.isTrustedLocalOrigin(rawUrl)

    private fun isAllowedGameUrl(rawUrl: String?): Boolean =
        DeepLinkPolicy.isAllowedGameUrl(rawUrl)

    private fun isWebLobbyUrl(rawUrl: String?): Boolean {
        if (!isTrustedLocalOrigin(rawUrl)) return false
        return try {
            val p = Uri.parse(rawUrl).path ?: ""
            p.isEmpty() || p == "/" || p == "/index.html"
        } catch (_: Throwable) {
            false
        }
    }

    private fun setupControls() {
        btnRescan.setOnClickListener {
            if (hasBlePermissions()) {
                bleManager.startScanning()
                currentCandidates = bleManager.getVisibleCandidates()
                renderScannedList()
            } else {
                ensureBlePermissionsAndStart()
            }
        }
        btnSysBt.setOnClickListener {
            try {
                startActivity(Intent(Settings.ACTION_BLUETOOTH_SETTINGS))
            } catch (_: Throwable) {
            }
        }
        btnResumeGame.setOnClickListener {
            if (hasLoadedGame) showGameStage()
        }
        btnControllerHub.setOnClickListener {
            showControllerView()
        }
        btnBackToLobby.setOnClickListener {
            showLobbyView()
        }
        gameStatusPill.setOnClickListener { showHomeDashboard() }
    }

    private fun launchGame(url: String) {
        if (isWebLobbyUrl(url)) {
            showHomeDashboard()
            return
        }
        hasLoadedGame = true
        currentGameUrl = url
        btnResumeGame.visibility = View.VISIBLE
        val all = allConnectedControllers()
        DebugTelemetry.record(
            "ui.launch_game",
            mapOf(
                "url" to url,
                "connected_sticks" to all.size,
                "motion_sticks" to all.count { it.supportsMotionGame },
                "ok" to true
            )
        )
        showGameStage()
        webView.loadUrl(url)
    }

    private fun showGameStage() {
        bleManager.stopScanning()
        homeDashboard.visibility = View.GONE
        gameStage.visibility = View.VISIBLE
        resumeWebViewIfNeeded()
        webView.requestFocus()
    }

    private fun showHomeDashboard() {
        DebugTelemetry.record("ui.show_home", mapOf("from_url" to currentGameUrl))
        pauseWebViewIfNeeded()
        gameStage.visibility = View.GONE
        homeDashboard.visibility = View.VISIBLE
        btnResumeGame.visibility = if (hasLoadedGame) View.VISIBLE else View.GONE
        updateLobbyControllerButton()
        showLobbyView()
    }

    private fun showLobbyView() {
        bleManager.stopScanning()
        controllerView.visibility = View.GONE
        lobbyView.visibility = View.VISIBLE
        renderNativeLobbyGrid(force = false)
        updateLobbyControllerButton()
        (lobbyGameCardViews.firstOrNull() ?: btnControllerHub).requestFocus()
    }

    private fun showControllerView() {
        DebugTelemetry.record("ui.show_controller_hub", mapOf("connected" to allConnectedControllers().size))
        lobbyView.visibility = View.GONE
        controllerView.visibility = View.VISIBLE
        updatePhoneLanSummary()
        if (hasBlePermissions()) {
            currentCandidates = bleManager.getVisibleCandidates()
        }
        renderConnectedList(force = true)
        renderScannedList(force = true)
        updateDiagnosticsUI(bleManager.getDiagnostics())
        btnBackToLobby.requestFocus()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN) {
            if (event.keyCode == KeyEvent.KEYCODE_BACK && debugOverlay?.isEditorOpen() == true) {
                debugOverlay?.closeEditor()
                return true
            }
            when (event.keyCode) {
                KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_SETTINGS, KeyEvent.KEYCODE_INFO -> {
                    DebugTelemetry.record("ui.key_event", mapOf("keycode" to event.keyCode))
                    if (gameStage.visibility == View.VISIBLE) showHomeDashboard() else if (hasLoadedGame) showGameStage()
                    return true
                }
                KeyEvent.KEYCODE_BACK -> {
                    if (gameStage.visibility == View.VISIBLE) {
                        DebugTelemetry.record("ui.key_event", mapOf("keycode" to event.keyCode, "action" to "back_to_home"))
                        showHomeDashboard()
                        return true
                    }
                    if (homeDashboard.visibility == View.VISIBLE && controllerView.visibility == View.VISIBLE) {
                        DebugTelemetry.record("ui.key_event", mapOf("keycode" to event.keyCode, "action" to "back_to_lobby"))
                        showLobbyView()
                        return true
                    }
                }
            }
        }
        return super.dispatchKeyEvent(event)
    }

    // ==================== BLE PERMISSIONS ====================

    private fun requiredBlePermissions(): Array<String> {
        // Android 12+ (API 31+) uses BLUETOOTH_SCAN(neverForLocation) + BLUETOOTH_CONNECT without extra Location nag!
        return if (Build.VERSION.SDK_INT >= 31) {
            arrayOf(
                Manifest.permission.BLUETOOTH_SCAN,
                Manifest.permission.BLUETOOTH_CONNECT
            )
        } else {
            arrayOf(Manifest.permission.ACCESS_FINE_LOCATION)
        }
    }

    private fun hasBlePermissions(): Boolean {
        return requiredBlePermissions().all {
            ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED
        }
    }

    private var permRequestAttempts = 0

    private fun ensureBlePermissionsAndStart() {
        val missing = requiredBlePermissions().filter {
            ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isEmpty()) {
            startBleBridge()
        } else {
            val shouldOpenSettings = permRequestAttempts >= 1 && missing.none {
                ActivityCompat.shouldShowRequestPermissionRationale(this, it)
            }
            if (shouldOpenSettings) {
                DebugTelemetry.record("perm.open_settings", mapOf("missing" to missing.joinToString(","), "ok" to false))
                bleDiagText.text = "权限被系统禁止，正在打开本应用权限设置 → 请开启「附近设备 / 蓝牙」"
                try {
                    startActivity(
                        Intent(
                            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                            Uri.fromParts("package", packageName, null)
                        )
                    )
                } catch (_: Throwable) {
                }
                return
            }
            permRequestAttempts++
            DebugTelemetry.record("perm.request", mapOf("missing" to missing.joinToString(","), "attempt" to permRequestAttempts))
            bleDiagText.text = "请在系统弹窗中点击「允许」授予蓝牙/附近设备权限"
            ActivityCompat.requestPermissions(this, missing.toTypedArray(), REQ_BLE_PERMS)
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_BLE_PERMS) {
            val granted = hasBlePermissions()
            DebugTelemetry.record("perm.result", mapOf("ok" to granted, "permissions" to permissions.joinToString(",")))
            if (granted) {
                startBleBridge()
            } else {
                bleDiagText.text = "未授予蓝牙权限 · 再点一次「扫描手柄」将直接打开应用权限设置页"
            }
        }
    }

    private fun startBleBridge() {
        bleManager.start()
        currentCandidates = bleManager.getVisibleCandidates()
        renderScannedList()
        updateDiagnosticsUI(bleManager.getDiagnostics())
    }

    // ==================== VoiceStickBleManager.Listener ====================

    override fun onScanResultsChanged(results: List<VoiceStickBleManager.ScannedStick>) {
        currentCandidates = results
        renderScannedList()
    }

    override fun onDevicesChanged(devices: List<VoiceStickBleManager.ConnectedStickInfo>) {
        currentBleConnected = devices
        wsServer.onDevicesUpdated()
        updateGameStatusPill()
        updateLobbyControllerButton()
        renderConnectedList()
        renderScannedList()
    }

    override fun onDiagnosticsChanged(diag: VoiceStickBleManager.BleDiagnostics) {
        updateDiagnosticsUI(diag)
    }

    override fun onImuFrame(deviceId: UUID, sample: VoiceStickProtocol.ImuSample, accelLsb: Double, gyroLsb: Double) {
        wsServer.onImuFrame(deviceId, sample, accelLsb, gyroLsb)
    }

    override fun onButtonEvent(deviceId: UUID, button: String, action: String, timestampMs: Long) {
        if (handleHomeDashboardControllerButton(button, action)) return
        wsServer.onButtonEvent(deviceId, button, action, timestampMs)
    }

    override fun onIdentify(deviceId: UUID) {
        wsServer.onIdentify(deviceId)
    }

    // ==================== PhoneImuReceiver.Listener ====================

    override fun onPhoneDevicesChanged(devices: List<VoiceStickBleManager.ConnectedStickInfo>) {
        currentPhones = devices
        wsServer.onDevicesUpdated()
        updateGameStatusPill()
        updateLobbyControllerButton()
        renderConnectedList()
    }

    override fun onPhoneImuFrame(deviceId: UUID, sample: VoiceStickProtocol.ImuSample, accelLsb: Double, gyroLsb: Double) {
        wsServer.onImuFrame(deviceId, sample, accelLsb, gyroLsb)
    }

    override fun onPhoneButtonEvent(deviceId: UUID, button: String, action: String, timestampMs: Long) {
        if (handleHomeDashboardControllerButton(button, action)) return
        wsServer.onButtonEvent(deviceId, button, action, timestampMs)
    }

    private fun handleHomeDashboardControllerButton(button: String, action: String): Boolean {
        if (homeDashboard.visibility != View.VISIBLE) return false
        if (action == "down") {
            runOnUiThread {
                if (homeDashboard.visibility != View.VISIBLE) return@runOnUiThread
                val focused = currentFocus
                if (controllerView.visibility == View.VISIBLE) {
                    when (button) {
                        "primary" -> {
                            val target = if (focused != null && focused.isClickable && focused.visibility == View.VISIBLE) focused else btnBackToLobby
                            target.requestFocus()
                            target.performClick()
                        }
                        "secondary" -> {
                            showLobbyView()
                        }
                    }
                    return@runOnUiThread
                }
                // Native Lobby view: primary launches focused card/button, secondary cycles game cards
                when (button) {
                    "primary" -> {
                        val target = if (focused != null && focused.isClickable && focused.visibility == View.VISIBLE) {
                            focused
                        } else {
                            lobbyGameCardViews.firstOrNull() ?: btnControllerHub
                        }
                        target.requestFocus()
                        target.performClick()
                    }
                    "secondary" -> {
                        if (lobbyGameCardViews.isNotEmpty()) {
                            val idx = lobbyGameCardViews.indexOf(focused)
                            val next = lobbyGameCardViews[(idx + 1) % lobbyGameCardViews.size]
                            next.requestFocus()
                        }
                    }
                }
            }
        }
        return true
    }

    override fun onPhoneIdentify(deviceId: UUID) {
        wsServer.onIdentify(deviceId)
    }

    // ==================== DsuMotionReceiver.Listener ====================

    override fun onDsuDevicesChanged(devices: List<VoiceStickBleManager.ConnectedStickInfo>) {
        currentDsuDevices = devices
        runOnUiThread {
            wsServer.onDevicesUpdated()
            updateGameStatusPill()
            updateLobbyControllerButton()
            renderConnectedList()
        }
    }

    override fun onDsuImuFrame(deviceId: UUID, sample: VoiceStickProtocol.ImuSample, accelLsb: Double, gyroLsb: Double) {
        wsServer.onImuFrame(deviceId, sample, accelLsb, gyroLsb)
    }

    override fun onDsuButtonEvent(deviceId: UUID, button: String, action: String, timestampMs: Long) {
        if (handleHomeDashboardControllerButton(button, action)) return
        wsServer.onButtonEvent(deviceId, button, action, timestampMs)
    }

    private fun allConnectedControllers(): List<VoiceStickBleManager.ConnectedStickInfo> {
        return currentBleConnected + currentPhones + currentDsuDevices
    }

    // ==================== NATIVE GAME & APP LOBBY ====================

    private fun renderNativeLobbyGrid(force: Boolean = true) {
        val games = PlayOnTVAppStore.loadAllApps(this, assets, BASE_URL)
        val key = games.joinToString("|") { "${it.id}:${it.title}:${it.url}:${it.coverFilePath}:${it.type}" }
        if (!force && key == lastLobbyAppsKey && lobbyGameCardViews.isNotEmpty()) return
        lastLobbyAppsKey = key

        lobbyGridContainer.removeAllViews()
        lobbyGameCardViews.clear()
        val cols = 3
        val cardGap = dp(20)
        val radiusPx = dp(16).toFloat()
        val screenH = resources.displayMetrics.heightPixels
        val cardHeightPx = if (games.size <= cols) {
            (screenH * 0.56f).roundToInt().coerceIn(dp(220), dp(320))
        } else {
            (screenH * 0.36f).roundToInt().coerceIn(dp(168), dp(220))
        }

        val fallbackPalettes = listOf(
            intArrayOf(Color.parseColor("#0F2942"), Color.parseColor("#1D4ED8")),
            intArrayOf(Color.parseColor("#1E1B4B"), Color.parseColor("#7C3AED")),
            intArrayOf(Color.parseColor("#064E3B"), Color.parseColor("#0D9488")),
            intArrayOf(Color.parseColor("#451A03"), Color.parseColor("#D97706")),
            intArrayOf(Color.parseColor("#4C0519"), Color.parseColor("#E11D48"))
        )

        val rows = games.chunked(cols)
        rows.forEachIndexed { rowIdx, rowItems ->
            val rowLayout = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                clipChildren = false
                clipToPadding = false
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply {
                    if (rowIdx < rows.lastIndex) bottomMargin = cardGap
                }
            }
            for (c in 0 until cols) {
                val game = rowItems.getOrNull(c)
                if (game == null) {
                    val spacer = View(this).apply {
                        layoutParams = LinearLayout.LayoutParams(0, cardHeightPx, 1f).apply {
                            if (c < cols - 1) marginEnd = cardGap
                        }
                    }
                    rowLayout.addView(spacer)
                    continue
                }

                val card = FrameLayout(this).apply {
                    isFocusable = true
                    isFocusableInTouchMode = false
                    isClickable = true
                    val palette = fallbackPalettes[Math.abs(game.id.hashCode()) % fallbackPalettes.size]
                    background = GradientDrawable(GradientDrawable.Orientation.TL_BR, palette)
                    outlineProvider = object : ViewOutlineProvider() {
                        override fun getOutline(view: View, outline: Outline) {
                            outline.setRoundRect(0, 0, view.width, view.height, radiusPx)
                        }
                    }
                    clipToOutline = true
                    layoutParams = LinearLayout.LayoutParams(0, cardHeightPx, 1f).apply {
                        if (c < cols - 1) marginEnd = cardGap
                    }
                }

                val coverImg = ImageView(this).apply {
                    scaleType = ImageView.ScaleType.CENTER_CROP
                    layoutParams = FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT
                    )
                }
                if (game.coverFilePath != null) {
                    loadFileCoverBitmapAsync(game.coverFilePath, coverImg)
                } else if (game.coverAssetPath != null) {
                    loadCoverBitmapAsync(game.coverAssetPath, coverImg)
                }

                val scrim = View(this).apply {
                    setBackgroundResource(R.drawable.tv_card_scrim)
                    layoutParams = FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        (cardHeightPx * 0.58f).roundToInt(),
                        Gravity.BOTTOM
                    )
                }

                val titleTv = TextView(this).apply {
                    text = game.title
                    setTextColor(Color.WHITE)
                    textSize = 18f
                    paint.isFakeBoldText = true
                    maxLines = 1
                    ellipsize = TextUtils.TruncateAt.END
                    setShadowLayer(8f, 0f, 2f, Color.parseColor("#CC000000"))
                    setPadding(dp(18), dp(12), dp(18), dp(16))
                    layoutParams = FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.WRAP_CONTENT,
                        Gravity.BOTTOM
                    )
                }

                val focusRing = View(this).apply {
                    setBackgroundResource(R.drawable.tv_card_focus_ring)
                    visibility = View.INVISIBLE
                    layoutParams = FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT
                    )
                }

                card.addView(coverImg)
                card.addView(scrim)
                if (game.isDynamic) {
                    val badge = TextView(this).apply {
                        text = if (game.type == "app") "应用" else "自定义"
                        setTextColor(Color.WHITE)
                        textSize = 11f
                        paint.isFakeBoldText = true
                        setPadding(dp(10), dp(4), dp(10), dp(4))
                        background = GradientDrawable().apply {
                            cornerRadius = dp(10).toFloat()
                            setColor(Color.parseColor("#AA0F172A"))
                        }
                        layoutParams = FrameLayout.LayoutParams(
                            FrameLayout.LayoutParams.WRAP_CONTENT,
                            FrameLayout.LayoutParams.WRAP_CONTENT,
                            Gravity.TOP or Gravity.END
                        ).apply {
                            topMargin = dp(12)
                            marginEnd = dp(12)
                        }
                    }
                    card.addView(badge)
                }
                card.addView(titleTv)
                card.addView(focusRing)

                card.setOnFocusChangeListener { v, hasFocus ->
                    focusRing.visibility = if (hasFocus) View.VISIBLE else View.INVISIBLE
                    val targetScale = if (hasFocus) 1.045f else 1.0f
                    v.elevation = if (hasFocus) dp(12).toFloat() else 0f
                    v.animate()
                        .scaleX(targetScale)
                        .scaleY(targetScale)
                        .setDuration(140L)
                        .start()
                }
                card.setOnClickListener {
                    launchGame(game.url)
                }

                lobbyGameCardViews.add(card)
                rowLayout.addView(card)
            }
            lobbyGridContainer.addView(rowLayout)
        }
    }

    private fun loadFileCoverBitmapAsync(filePath: String, target: ImageView) {
        coverExecutor.execute {
            val bmp = try {
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeFile(filePath, bounds)
                var sampleSize = 1
                if (bounds.outWidth > 640 || bounds.outHeight > 400) {
                    val halfW = bounds.outWidth / 2
                    val halfH = bounds.outHeight / 2
                    while ((halfW / sampleSize) >= 640 && (halfH / sampleSize) >= 400) sampleSize *= 2
                }
                val opts = BitmapFactory.Options().apply {
                    inSampleSize = sampleSize
                    inPreferredConfig = Bitmap.Config.RGB_565
                }
                BitmapFactory.decodeFile(filePath, opts)
            } catch (_: Throwable) {
                null
            }
            if (bmp != null) {
                runOnUiThread {
                    if (!isDestroyed && !isFinishing) {
                        target.setImageBitmap(bmp)
                    } else {
                        bmp.recycle()
                    }
                }
            }
        }
    }

    private fun loadCoverBitmapAsync(assetPath: String, target: ImageView) {
        coverExecutor.execute {
            val bmp = decodeAssetBitmap(assetPath, reqWidth = 640, reqHeight = 400)
            if (bmp != null) {
                runOnUiThread {
                    if (!isDestroyed && !isFinishing) {
                        target.setImageBitmap(bmp)
                    } else {
                        bmp.recycle()
                    }
                }
            }
        }
    }

    private fun decodeAssetBitmap(assetPath: String, reqWidth: Int, reqHeight: Int): Bitmap? {
        return try {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            assets.open(assetPath).use { BitmapFactory.decodeStream(it, null, bounds) }
            var sampleSize = 1
            if (bounds.outWidth > reqWidth || bounds.outHeight > reqHeight) {
                val halfW = bounds.outWidth / 2
                val halfH = bounds.outHeight / 2
                while ((halfW / sampleSize) >= reqWidth && (halfH / sampleSize) >= reqHeight) {
                    sampleSize *= 2
                }
            }
            val opts = BitmapFactory.Options().apply {
                inSampleSize = sampleSize
                inPreferredConfig = Bitmap.Config.RGB_565
            }
            assets.open(assetPath).use { BitmapFactory.decodeStream(it, null, opts) }
        } catch (_: Throwable) {
            null
        }
    }

    private fun updateLobbyControllerButton() {
        val all = allConnectedControllers()
        val ready = all.filter { it.supportsMotionGame }
        val (dotColor, label) = when {
            ready.size >= 2 -> Color.parseColor("#34F5A8") to "${ready.size} 台已连接"
            ready.size == 1 -> Color.parseColor("#34F5A8") to "${ready[0].name} · 已连接"
            all.isNotEmpty() -> Color.parseColor("#38E8FF") to "${all[0].name} · 连接中"
            else -> Color.parseColor("#F59E0B") to "连接手柄"
        }
        val key = "$dotColor|$label"
        if (key == lastLobbyCtrlKey) return
        lastLobbyCtrlKey = key
        val dot = lobbyCtrlDotDrawable ?: GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            lobbyCtrlDotDrawable = this
            lobbyCtrlDot.background = this
        }
        dot.setColor(dotColor)
        lobbyCtrlText.text = label
    }

    // ==================== UI RENDERING ====================

    private fun updatePhoneLanSummary() {
        val ip = phoneReceiver.getLanIpAddress() ?: "未连Wi-Fi"
        val text = "DSU udp://$ip:${dsuReceiver.listenPort}  ·  手机 ws://$ip:${phoneReceiver.wsPort}"
        if (phoneLanText.text != text) {
            phoneLanText.text = text
        }
    }

    private fun updateDiagnosticsUI(d: VoiceStickBleManager.BleDiagnostics) {
        if (homeDashboard.visibility != View.VISIBLE || controllerView.visibility != View.VISIBLE) return
        val hasBle = d.hasBleFeature && d.btAdapterPresent
        availableSection.visibility = if (hasBle) View.VISIBLE else View.GONE
        btnRescan.visibility = if (hasBle) View.VISIBLE else View.GONE
        btnSysBt.visibility = if (hasBle && !d.btEnabled) View.VISIBLE else View.GONE
        btnRescan.text = if (d.isScanning) "扫描中…" else "扫描手柄"
        val (msg, colorHex) = when {
            !hasBle -> "使用手机局域网接入体感" to "#94A3B8"
            !d.btEnabled -> "蓝牙未开启" to "#FBBF24"
            Build.VERSION.SDK_INT < 31 && !d.locationEnabled -> "需开启定位以搜索蓝牙" to "#FBBF24"
            d.isScanning -> "正在搜索附近手柄…" to "#38E8FF"
            else -> "蓝牙已就绪" to "#94A3B8"
        }
        if (bleDiagText.text != msg) {
            bleDiagText.text = msg
            bleDiagText.setTextColor(Color.parseColor(colorHex))
        }
    }

    private inner class TvPerfBridge {
        @JavascriptInterface
        fun exit() {
            if (!isAllowedGameUrl(currentGameUrl)) return
            runOnUiThread { showHomeDashboard() }
        }

        @JavascriptInterface
        fun pollW3cInput(): String {
            if (!isAllowedGameUrl(currentGameUrl)) return ""
            return dsuReceiver.buildW3cSnapshotJson()
        }

        @JavascriptInterface
        fun reportPerf(jsonStr: String) {
            if (!isTrustedLocalOrigin(currentGameUrl)) return
            try {
                val obj = JSONObject(jsonStr)
                val fps = obj.optDouble("fps", 0.0)
                val avgMs = obj.optDouble("avg_ms", 0.0)
                val jank = obj.optInt("jank", 0)
                val url = obj.optString("url", currentGameUrl)
                Log.i(TAG, "[Perf] fps=$fps avg_ms=$avgMs jank=$jank canvas=${obj.optInt("canvas_w", 0)}x${obj.optInt("canvas_h", 0)} url=$url")
                DebugTelemetry.record(
                    "web.perf",
                    mapOf(
                        "ok" to (fps >= 20.0),
                        "fps" to fps,
                        "avg_ms" to avgMs,
                        "p95_ms" to obj.optDouble("p95_ms", 0.0),
                        "max_ms" to obj.optDouble("max_ms", 0.0),
                        "jank" to jank,
                        "frames" to obj.optInt("frames", 0),
                        "canvas_w" to obj.optInt("canvas_w", 0),
                        "canvas_h" to obj.optInt("canvas_h", 0),
                        "dpr" to obj.optDouble("dpr", 1.0),
                        "gl_renderer" to obj.optString("gl_renderer", ""),
                        "gl_version" to obj.optString("gl_version", ""),
                        "extra" to obj.optString("extra", ""),
                        "url" to url
                    )
                )
            } catch (_: Throwable) {
            }
        }
    }

    private fun updateGameStatusPill() {
        val ready = allConnectedControllers().filter { it.supportsMotionGame }
        val colorInt = when {
            ready.size >= 2 -> Color.parseColor("#34F5A8")
            ready.size == 1 -> Color.parseColor("#38E8FF")
            else -> Color.parseColor("#F59E0B")
        }
        val label = when {
            ready.size >= 2 -> "双人 ${ready.size} 手柄 · 按返回键切菜单"
            ready.size == 1 -> "${ready[0].name} 已连 · 按返回键切菜单"
            else -> "未连手柄 · 按返回键连接"
        }
        val key = "$colorInt|$label"
        if (key == lastStatusPillKey) return
        lastStatusPillKey = key
        val dot = statusPillDotDrawable ?: GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            statusPillDotDrawable = this
            gameStatusDot.background = this
        }
        dot.setColor(colorInt)
        gameStatusText.text = label
    }

    private fun renderConnectedList(force: Boolean = false) {
        if (!force && (homeDashboard.visibility != View.VISIBLE || controllerView.visibility != View.VISIBLE)) return
        val all = allConnectedControllers()
        val key = if (all.isEmpty()) {
            "EMPTY"
        } else {
            all.joinToString("|") {
                "${it.id}:${it.address}:${it.name}:${it.statusLabel}:${it.supportsMotionGame}:${it.batteryPercent}:${it.streamingImu}:${it.hz}"
            }
        }
        if (!force && key == lastConnectedRenderKey) return
        lastConnectedRenderKey = key

        connectedList.removeAllViews()
        if (all.isEmpty()) {
            connectedList.addView(makeEmptyText("暂未连接"))
            return
        }
        all.forEachIndexed { idx, dev ->
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(4), dp(10), dp(4), dp(10))
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                )
            }
            val dot = View(this).apply {
                background = GradientDrawable().apply {
                    shape = GradientDrawable.OVAL
                    setColor(if (dev.supportsMotionGame) Color.parseColor("#34F5A8") else Color.parseColor("#F59E0B"))
                }
                layoutParams = LinearLayout.LayoutParams(dp(8), dp(8)).apply { marginEnd = dp(10) }
            }
            val metaParts = ArrayList<String>()
            if (!dev.supportsMotionGame) metaParts.add(dev.statusLabel)
            dev.batteryPercent?.let { metaParts.add("$it%") }
            if (dev.streamingImu && dev.hz > 0) metaParts.add("${dev.hz}Hz")
            val label = TextView(this).apply {
                text = if (metaParts.isNotEmpty()) {
                    getString(R.string.controller_item_with_meta, dev.name, metaParts.joinToString(" · "))
                } else {
                    dev.name
                }
                setTextColor(if (dev.supportsMotionGame) Color.parseColor("#F1F5F9") else Color.parseColor("#CBD5E1"))
                textSize = 15f
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            }
            val btnDisc = Button(this).apply {
                text = "断开"
                textSize = 13f
                isAllCaps = false
                minWidth = 0
                minimumWidth = 0
                stateListAnimator = null
                setPadding(dp(14), 0, dp(14), 0)
                setTextColor(Color.parseColor("#FCA5A5"))
                setBackgroundResource(R.drawable.tv_danger_ghost_bg)
                isFocusable = true
                layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(34))
                setOnClickListener {
                    if (dev.hardware == "phone_lan") {
                        phoneReceiver.disconnectDevice(dev.id)
                    } else if (dev.hardware == "dsu_udp") {
                        dsuReceiver.clearSubscription()
                    } else {
                        bleManager.disconnectDevice(dev.address, forget = true)
                    }
                }
            }
            row.addView(dot)
            row.addView(label)
            row.addView(btnDisc)
            connectedList.addView(row)
            if (idx < all.lastIndex) {
                connectedList.addView(makeHairlineDivider())
            }
        }
    }

    private fun renderScannedList(force: Boolean = false) {
        if (!force && (homeDashboard.visibility != View.VISIBLE || controllerView.visibility != View.VISIBLE)) return
        val connectedMacs = currentBleConnected.map { it.address }.toSet()
        val list = currentCandidates.filter { !connectedMacs.contains(it.address) }.take(8)
        val key = if (list.isEmpty()) {
            "EMPTY"
        } else {
            list.joinToString("|") { "${it.address}:${it.name}:${it.isBonded}:${it.isPairingMode}" }
        }
        if (!force && key == lastScannedRenderKey) return
        lastScannedRenderKey = key

        scannedList.removeAllViews()
        if (list.isEmpty()) {
            scannedList.addView(makeEmptyText("未发现附近手柄"))
            return
        }
        list.forEachIndexed { idx, item ->
            val btn = Button(this).apply {
                text = when {
                    item.isBonded -> getString(R.string.controller_scanned_bonded, item.name)
                    item.isPairingMode -> getString(R.string.controller_scanned_pairing, item.name)
                    else -> item.name
                }
                textSize = 15f
                isAllCaps = false
                stateListAnimator = null
                gravity = Gravity.START or Gravity.CENTER_VERTICAL
                setPadding(dp(12), dp(8), dp(12), dp(8))
                setTextColor(Color.parseColor("#E2E8F0"))
                setBackgroundResource(R.drawable.tv_row_flat_bg)
                isFocusable = true
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    dp(44)
                )
                setOnClickListener { bleManager.connectByAddress(item.address) }
            }
            scannedList.addView(btn)
            if (idx < list.lastIndex) {
                scannedList.addView(makeHairlineDivider())
            }
        }
    }

    private fun makeHairlineDivider(): View = View(this).apply {
        setBackgroundColor(Color.parseColor("#112036"))
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(1))
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).roundToInt()

    private fun makeEmptyText(msg: String): TextView = TextView(this).apply {
        text = msg
        setTextColor(Color.parseColor("#64748B"))
        textSize = 13f
        setPadding(dp(4), dp(6), dp(4), dp(6))
    }
}
