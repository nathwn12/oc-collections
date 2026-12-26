package app.ocphonelink.ui

import android.annotation.SuppressLint
import android.net.http.SslError
import android.net.wifi.WifiManager
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import app.ocphonelink.data.BeaconClient
import app.ocphonelink.data.BeaconError
import app.ocphonelink.data.Fingerprint
import app.ocphonelink.data.Json
import app.ocphonelink.data.ManualAddress
import app.ocphonelink.data.PairCode
import app.ocphonelink.data.PairingInfo
import app.ocphonelink.data.PairingStore
import app.ocphonelink.data.PortBlock
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.util.concurrent.Callable
import java.util.concurrent.ExecutorCompletionService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

private val BrandBackground = Color(0xFF0B0F14)
private val BrandSurface = Color(0xFF141B22)
private val BrandSurfaceVariant = Color(0xFF1C242E)
private val BrandCyan = Color(0xFF4DD4E8)
private val BrandOnDark = Color(0xFFEEF3F6)
private val BrandMuted = Color(0xFF9FB3C8)

private val BrandDarkScheme = darkColorScheme(
    primary = BrandCyan,
    onPrimary = BrandBackground,
    secondary = BrandOnDark,
    onSecondary = BrandBackground,
    tertiary = BrandCyan,
    onTertiary = BrandBackground,
    background = BrandBackground,
    onBackground = BrandOnDark,
    surface = BrandSurface,
    onSurface = BrandOnDark,
    surfaceVariant = BrandSurfaceVariant,
    onSurfaceVariant = BrandMuted,
    outline = BrandMuted,
    error = Color(0xFFFF8A80),
    onError = BrandBackground,
)

@Composable
private fun BrandMark(markSize: Dp = 56.dp) {
    Canvas(Modifier.size(markSize)) {
        val k = size.minDimension / 512f * 0.82f
        val ox = (size.width - 512f * k) / 2f
        val oy = (size.height - 512f * k) / 2f
        fun px(v: Float) = ox + v * k
        fun py(v: Float) = oy + v * k
        drawRoundRect(
            color = BrandSurfaceVariant,
            cornerRadius = CornerRadius(size.minDimension * 0.22f),
        )
        drawRoundRect(
            color = BrandOnDark,
            topLeft = Offset(px(64f), py(128f)),
            size = Size(232f * k, 176f * k),
            cornerRadius = CornerRadius(28f * k),
        )
        drawRoundRect(
            color = BrandOnDark,
            topLeft = Offset(px(88f), py(328f)),
            size = Size(184f * k, 16f * k),
            cornerRadius = CornerRadius(8f * k),
        )
        drawRoundRect(
            color = BrandCyan,
            topLeft = Offset(px(296f), py(160f)),
            size = Size(128f * k, 240f * k),
            cornerRadius = CornerRadius(28f * k),
        )
        drawLine(
            color = BrandBackground,
            start = Offset(px(296f), py(256f)),
            end = Offset(px(350f), py(256f)),
            strokeWidth = 16f * k,
            cap = StrokeCap.Round,
        )
        drawCircle(color = BrandCyan, radius = 28f * k, center = Offset(px(180f), py(216f)))
    }
}

@Composable
private fun BrandHeader(subtitle: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        BrandMark()
        Spacer(Modifier.padding(horizontal = 6.dp))
        Column {
            Text("OpenCode Link", style = MaterialTheme.typography.headlineSmall, color = BrandOnDark)
            Text(subtitle, style = MaterialTheme.typography.bodySmall, color = BrandMuted)
        }
    }
}

sealed interface Stage {
    data object Discover : Stage
    data class Code(val pairing: PairingInfo, val peerHost: String?) : Stage
    data object Paired : Stage
}

@Composable
fun OcPhoneLinkApp(store: PairingStore) {
    var stage by remember { mutableStateOf<Stage>(if (store.isPaired) Stage.Paired else Stage.Discover) }
    MaterialTheme(colorScheme = BrandDarkScheme) {
        Surface(color = BrandBackground, modifier = Modifier.fillMaxSize()) {
            when (val s = stage) {
                Stage.Paired -> WebViewHome(
                    store = store,
                    onPairingGone = {
                        store.clearPairing()
                        stage = Stage.Discover
                    },
                )
                else -> Column(
                    Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp)
                ) {
                    BrandHeader("OpenCode on your PC, from your phone.")
                    Spacer(Modifier.height(16.dp))
                    when (s) {
                        Stage.Discover -> DiscoverScreen(
                            store = store,
                            onFound = { pairing, host -> stage = Stage.Code(pairing, host) },
                        )
                        is Stage.Code -> CodeScreen(
                            store = store,
                            pairing = s.pairing,
                            onPaired = { stage = Stage.Paired },
                            onBack = { stage = Stage.Discover },
                        )
                        Stage.Paired -> Unit
                    }
                }
            }
        }
    }
}

@Composable
private fun DiscoverScreen(store: PairingStore, onFound: (PairingInfo, String?) -> Unit) {
    val context = LocalContext.current
    var status by remember { mutableStateOf("") }
    var stepLines by remember { mutableStateOf(listOf<String>()) }
    var manualUrl by remember { mutableStateOf("") }
    var manualPending by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }

    fun addStep(line: String) { stepLines = stepLines + line }

    suspend fun tryPairingUrl(url: String, label: String): PairingInfo? {
        // Trust-on-first-use fetch: capture the cert fingerprint, then require
        // the body fingerprint to be valid and match what the cert presented.
        val client = BeaconClient(
            pinnedFingerprint = null,
            deviceKeyProvider = { null },
            onKeyRotated = {},
        )
        val pairing = withContext(Dispatchers.IO) { runCatching { client.fetchPairingInfo(url) }.getOrNull() }
            ?: return null
        val bodyFp = pairing.info.fingerprint
        val captured = client.capturedFingerprint
        if (!Fingerprint.isValid(bodyFp) || (captured != null && !bodyFp.equals(captured, ignoreCase = true))) {
            addStep("✗ " + label + " — certificate could not be verified; skipped.")
            return null
        }
        addStep("✓ " + label + " — " + pairing.info.name + " (" + pairing.info.agent + ")")
        onFound(pairing, null)
        return pairing
    }

    suspend fun runDiscovery() {
        busy = true
        try {
            stepLines = emptyList()
            status = "Looking for your PC…"

            val lastHost = store.lastProvenHost
            if (!lastHost.isNullOrEmpty()) {
                addStep("Trying the PC we paired with before…")
                val httpsPort = store.httpsPort.takeIf { it != 0 } ?: PortBlock.DEFAULT_HTTPS_PORT
                val hostOnly = lastHost.substringAfter("://").substringBefore('/').substringBefore(':')
                if (hostOnly.isNotEmpty()) {
                    tryPairingUrl("https://" + hostOnly + ":" + httpsPort + "/info?pair=1", "Last PC")?.let { return }
                }
            }

            addStep("Sending a discovery ping on your Wi-Fi…")
            val probeJson = withContext(Dispatchers.IO) {
                BeaconClient.udpProbe("255.255.255.255", PortBlock.DEFAULT_UDP_PORT)
            }
            if (probeJson != null) {
                val info = Json.parseInfo(probeJson)
                addStep("PC beacon answered the ping: " + info.name)
                val httpsPort = if (info.agentUrl.isNotEmpty()) {
                    runCatching { java.net.URL(info.agentUrl).port }.getOrDefault(PortBlock.DEFAULT_HTTPS_PORT)
                        .takeIf { it > 0 } ?: PortBlock.DEFAULT_HTTPS_PORT
                } else PortBlock.DEFAULT_HTTPS_PORT
                val host = info.hosts.firstOrNull() ?: "127.0.0.1"
                tryPairingUrl("https://" + host + ":" + httpsPort + "/info?pair=1", "Discovered PC")?.let { return }
            } else {
                addStep("No answer to the ping — listening a few seconds for the PC to announce itself…")
                val listened = withContext(Dispatchers.IO) {
                    BeaconClient.udpListen(3500, PortBlock.DEFAULT_UDP_PORT)
                }
                if (listened != null) {
                    val info = Json.parseInfo(listened)
                    addStep("PC beacon announced itself: " + info.name)
                    val host = info.hosts.firstOrNull() ?: "127.0.0.1"
                    tryPairingUrl("https://" + host + ":" + PortBlock.DEFAULT_HTTPS_PORT + "/info?pair=1", "Announced PC")?.let { return }
                }
            }

            addStep("Scanning your Wi-Fi network directly…")
            val prefix = localSubnetPrefix(context)
            if (prefix == null) {
                addStep("Couldn't read the Wi-Fi address. Enter the PC address below.")
            } else {
                val found = withContext(Dispatchers.IO) { sweepSubnet(prefix, PortBlock.DEFAULT_HTTPS_PORT) }
                if (found != null) {
                    tryPairingUrl(found, "Scanned PC")?.let { return }
                } else {
                    addStep("Scan finished — no PC beacon found on this network.")
                }
            }

            status = "No beacon answered. Check both devices are on the same Wi-Fi (not guest/AP-isolated), " +
                "accept the Windows firewall prompt for OpenCode, then Retry — or enter the PC address below."
        } finally {
            busy = false
        }
    }

    LaunchedEffect(Unit) { if (!busy) runDiscovery() }

    Text("Looking for your PC…", style = MaterialTheme.typography.titleMedium, color = BrandOnDark)
    if (stepLines.isNotEmpty()) {
        Spacer(Modifier.height(8.dp))
        Card(
            colors = CardDefaults.cardColors(containerColor = BrandSurface),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(12.dp)) {
                stepLines.forEach { Text(it, Modifier.padding(top = 4.dp), color = BrandOnDark) }
            }
        }
    }
    if (status.isNotEmpty()) {
        Spacer(Modifier.height(12.dp))
        Text(status)
    }
    Spacer(Modifier.height(16.dp))
    if (!busy) {
        Button(onClick = { status = "retry" }) { Text("Retry discovery") }
    }
    LaunchedEffect(status) {
        if (status == "retry") { status = ""; runDiscovery() }
    }
    Spacer(Modifier.height(20.dp))
    Text("Or enter your PC's address:", style = MaterialTheme.typography.titleSmall)
    val manualTarget = ManualAddress.toInfoUrl(manualUrl)
    OutlinedTextField(
        value = manualUrl,
        onValueChange = { manualUrl = it },
        label = { Text("host or host:port") },
        singleLine = true,
        modifier = Modifier.fillMaxWidth(),
    )
    Spacer(Modifier.height(8.dp))
    OutlinedButton(
        onClick = {
            val url = manualTarget
            if (url != null) {
                status = "Connecting…"
                manualPending = url
            } else {
                status = "Enter a PC address like 192.168.1.50 or 192.168.1.50:41338"
            }
        },
        enabled = manualTarget != null,
    ) { Text("Connect") }
    if (manualPending.isNotEmpty()) {
        val url = manualPending
        LaunchedEffect(url) {
            val reached = tryPairingUrl(url, "Manual address")
            manualPending = ""
            if (reached == null) {
                status = "Couldn't reach that address. Check the PC is on and the address matches the PC panel, then retry."
            }
        }
    }
}

private fun localSubnetPrefix(context: android.content.Context): String? {
    val wm = context.applicationContext.getSystemService(android.content.Context.WIFI_SERVICE) as? WifiManager
    val ip = wm?.connectionInfo?.ipAddress ?: 0
    if (ip == 0) return null
    fun octet(n: Int) = (ip shr (8 * n)) and 0xFF
    return octet(0).toString() + "." + octet(1) + "." + octet(2)
}

private fun sweepSubnet(prefix: String, httpsPort: Int): String? {
    val pool = Executors.newFixedThreadPool(32)
    try {
        val completion = ExecutorCompletionService<String>(pool)
        val futures = (1..254).map { i ->
            completion.submit(Callable {
                val host = prefix + "." + i
                val client = BeaconClient(null, { null }, {})
                client.fetchPairingInfo("https://" + host + ":" + httpsPort + "/info?pair=1")
                "https://" + host + ":" + httpsPort + "/info?pair=1"
            })
        }
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
        var remaining = futures.size
        while (remaining > 0) {
            val left = deadline - System.nanoTime()
            if (left <= 0) break
            val done = completion.poll(left, TimeUnit.NANOSECONDS) ?: break
            remaining--
            val url = runCatching { done.get() }.getOrNull()
            if (url != null) {
                futures.forEach { it.cancel(true) }
                return url
            }
        }
        return null
    } finally {
        pool.shutdownNow()
    }
}

@Composable
private fun CodeScreen(
    store: PairingStore,
    pairing: PairingInfo,
    onPaired: () -> Unit,
    onBack: () -> Unit,
) {
    val info = pairing.info
    var code by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("") }
    var countdown by remember { mutableStateOf(0) }
    var busy by remember { mutableStateOf(false) }
    var pending by remember { mutableStateOf<String?>(null) }
    val deviceName = remember { android.os.Build.MODEL ?: "Android phone" }

    LaunchedEffect(countdown) {
        if (countdown > 0) {
            delay(1000)
            countdown--
        }
    }

    Card(colors = CardDefaults.cardColors(containerColor = BrandSurface), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp)) {
            Text("Enter the 6-digit pair code", style = MaterialTheme.typography.titleMedium, color = BrandOnDark)
            Spacer(Modifier.height(4.dp))
            Text("PC: " + info.name + " (" + info.agent + ")", style = MaterialTheme.typography.bodySmall, color = BrandMuted)
            if (Fingerprint.isValid(info.fingerprint)) {
                Spacer(Modifier.height(4.dp))
                Text(
                    "Short fingerprint: " + Fingerprint.shortCode(info.fingerprint),
                    style = MaterialTheme.typography.bodySmall,
                    color = BrandOnDark,
                )
                Text(
                    "Compare it with the short code in the Pairing section of the PC panel (or the Windows tray) before you enter the code.",
                    style = MaterialTheme.typography.bodySmall,
                    color = BrandMuted,
                )
            }
            Spacer(Modifier.height(4.dp))
            Text(
                "Type the 6-digit code shown in the Windows tray on your PC.",
                style = MaterialTheme.typography.bodySmall,
            )
            Spacer(Modifier.height(12.dp))
            OutlinedTextField(
                value = code,
                onValueChange = { v ->
                    code = v.filter { it.isDigit() }.take(6)
                    if (message.isNotEmpty()) message = ""
                },
                label = { Text("6-digit pair code") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                singleLine = true,
                enabled = countdown <= 0 && !busy,
                modifier = Modifier.fillMaxWidth(),
            )
            if (countdown > 0) {
                Spacer(Modifier.height(8.dp))
                Text("Too many tries — try again in " + countdown + "s")
            }
            if (message.isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                Text(message)
            }
            Spacer(Modifier.height(16.dp))
            Button(
                onClick = {
                    if (!PairCode.isValid(code)) return@Button
                    busy = true
                    message = ""
                    pending = code
                },
                enabled = PairCode.isValid(code) && !busy && countdown <= 0,
                modifier = Modifier.fillMaxWidth(),
            ) { Text(if (busy) "Pairing…" else "Pair with this code") }
            Spacer(Modifier.height(8.dp))
            OutlinedButton(onClick = onBack, modifier = Modifier.fillMaxWidth()) { Text("Back") }
        }
    }

    pending?.let { submittedCode ->
        LaunchedEffect(submittedCode) {
            val client = BeaconClient(
                pinnedFingerprint = pairing.info.fingerprint.takeIf { Fingerprint.isValid(it) },
                deviceKeyProvider = { store.deviceKey },
                onKeyRotated = { store.deviceKey = it },
            )
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    client.pair(submittedCode, store.deviceId, deviceName, pairing.agentBase())
                }
            }
            pending = null
            busy = false
            result.onSuccess { res ->
                if (res.ok && !res.key.isNullOrEmpty()) {
                    store.savePairing(res.key, pairing.info.fingerprint, pairing)
                    onPaired()
                    return@LaunchedEffect
                }
                when (BeaconError.fromCode(res.error)) {
                    BeaconError.BAD_CODE -> message =
                        "Wrong 6-digit code. Check the 6-digit code shown in the Windows tray or PC panel, then try again."
                    BeaconError.THROTTLED -> {
                        countdown = (res.retryAfterSeconds ?: 60).coerceAtLeast(1)
                        message = BeaconError.THROTTLED.nextAction
                    }
                    BeaconError.SAVE_FAILED -> message = BeaconError.SAVE_FAILED.nextAction
                    else -> message = BeaconError.fromCode(res.error).nextAction
                }
            }.onFailure { e ->
                message = if (e.message?.contains("timeout") == true)
                    "The PC didn't answer in time. Check both devices are on the same Wi-Fi, then retry."
                else "Couldn't reach the PC (" + (e.message ?: "network error") + "). Check Wi-Fi, then retry."
            }
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun WebViewHome(store: PairingStore, onPairingGone: () -> Unit) {
    val proxyBase = remember { store.proxyBaseUrl.orEmpty() }
    val pinned = remember { store.pinnedFingerprint.orEmpty() }
    var loadFailed by remember { mutableStateOf(false) }
    var certChanged by remember { mutableStateOf(false) }
    var gateRejected by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(true) }
    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    DisposableEffect(Unit) {
        onDispose { webViewRef?.destroy() }
    }
    if (proxyBase.isEmpty()) {
        Column(Modifier.fillMaxSize().padding(20.dp)) {
            BrandHeader("OpenCode on your PC, from your phone.")
            Spacer(Modifier.height(12.dp))
            Text("No paired PC address is saved on this phone. Pair again to continue.", color = BrandOnDark)
            Spacer(Modifier.height(12.dp))
            Button(onClick = onPairingGone) { Text("Re-pair with your PC") }
        }
        return
    }
    Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.systemBars)) {
        AndroidView(
            factory = { ctx ->
                val cookies = CookieManager.getInstance()
                cookies.setAcceptCookie(true)
                val key = store.deviceKey.orEmpty()
                if (key.isNotEmpty()) cookies.setCookie(proxyBase, "ocpl_key=" + key + "; Path=/")
                WebView(ctx).apply {
                    settings.javaScriptEnabled = true
                    settings.domStorageEnabled = true
                    webViewRef = this
                    webChromeClient = object : WebChromeClient() {
                        override fun onPermissionRequest(request: PermissionRequest) {
                            request.deny()
                        }
                    }
                    webViewClient = object : WebViewClient() {
                        override fun onReceivedSslError(
                            view: WebView,
                            handler: android.webkit.SslErrorHandler,
                            error: SslError,
                        ) {
                            val fp = error.certificate?.x509Certificate?.encoded?.let { der ->
                                Fingerprint.sha256Hex(der)
                            }.orEmpty()
                            if (Fingerprint.matchesPinned(pinned, fp)) {
                                handler.proceed()
                            } else {
                                handler.cancel()
                                certChanged = true
                                loading = false
                            }
                        }

                        override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                            loadFailed = false
                            certChanged = false
                            gateRejected = false
                            loading = true
                        }

                        override fun onPageFinished(view: WebView, url: String?) {
                            loading = false
                        }

                        override fun onReceivedError(
                            view: WebView,
                            request: WebResourceRequest,
                            error: WebResourceError,
                        ) {
                            if (request.isForMainFrame) {
                                loadFailed = true
                                loading = false
                            }
                        }

                        override fun onReceivedHttpError(
                            view: WebView,
                            request: WebResourceRequest,
                            errorResponse: android.webkit.WebResourceResponse,
                        ) {
                            if (request.isForMainFrame && errorResponse.statusCode == 401) {
                                gateRejected = true
                                loading = false
                            }
                        }
                    }
                    val headers = if (key.isNotEmpty()) mapOf("x-ocpl-key" to key) else emptyMap()
                    loadUrl(proxyBase + "/", headers)
                }
            },
            modifier = Modifier.fillMaxSize(),
        )
        if (certChanged) {
            Surface(color = BrandBackground, modifier = Modifier.fillMaxSize()) {
                Column(Modifier.fillMaxSize().padding(20.dp)) {
                    BrandHeader("OpenCode on your PC, from your phone.")
                    Spacer(Modifier.height(12.dp))
                    Text(
                        "Your PC's certificate changed, so this phone stopped loading the page to protect your pairing. " +
                            "This happens when the PC's network address changes or the beacon is set up again. " +
                            "Re-pair this phone with the 6-digit code shown in the Windows tray.",
                        color = BrandOnDark,
                    )
                    Spacer(Modifier.height(12.dp))
                    Button(onClick = onPairingGone) { Text("Re-pair with your PC") }
                    Spacer(Modifier.height(8.dp))
                    OutlinedButton(onClick = {
                        certChanged = false
                        loading = true
                        webViewRef?.reload()
                    }) { Text("Retry") }
                }
            }
        } else if (loadFailed) {
            Surface(color = BrandBackground, modifier = Modifier.fillMaxSize()) {
                Column(Modifier.fillMaxSize().padding(20.dp)) {
                    BrandHeader("OpenCode on your PC, from your phone.")
                    Spacer(Modifier.height(12.dp))
                    Text(
                        "OpenCode on your PC didn't load. Check the PC is on with OpenCode open, on the same Wi-Fi, then retry.",
                        color = BrandOnDark,
                    )
                    Spacer(Modifier.height(12.dp))
                    Button(onClick = {
                        loadFailed = false
                        certChanged = false
                        loading = true
                        webViewRef?.reload()
                    }) { Text("Retry") }
                    Spacer(Modifier.height(8.dp))
                    OutlinedButton(onClick = onPairingGone) { Text("Re-discover / re-pair") }
                }
            }
        } else if (gateRejected) {
            Surface(color = BrandBackground, modifier = Modifier.fillMaxSize()) {
                Column(Modifier.fillMaxSize().padding(20.dp)) {
                    BrandHeader("OpenCode on your PC, from your phone.")
                    Spacer(Modifier.height(12.dp))
                    Text(
                        "This phone is no longer paired with your PC. Pair again with the 6-digit code shown in the Windows tray.",
                        color = BrandOnDark,
                    )
                    Spacer(Modifier.height(12.dp))
                    Button(onClick = onPairingGone) { Text("Re-pair with your PC") }
                }
            }
        } else if (loading) {
            Surface(color = BrandBackground, modifier = Modifier.fillMaxSize()) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text("Loading…", color = BrandOnDark, style = MaterialTheme.typography.titleMedium)
                }
            }
        }
    }
}
