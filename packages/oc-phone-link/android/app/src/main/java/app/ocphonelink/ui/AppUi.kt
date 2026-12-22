package app.ocphonelink.ui

import android.Manifest
import android.annotation.SuppressLint
import android.content.pm.PackageManager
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
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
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
import androidx.compose.material3.VerticalDivider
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
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import app.ocphonelink.data.BeaconClient
import app.ocphonelink.data.BeaconError
import app.ocphonelink.data.Fingerprint
import app.ocphonelink.data.Json
import app.ocphonelink.data.PairingInfo
import app.ocphonelink.data.PairingStore
import app.ocphonelink.data.ChatRole
import app.ocphonelink.data.CompatGuard
import app.ocphonelink.data.Pin
import app.ocphonelink.data.PortBlock
import app.ocphonelink.data.PromptRequest
import app.ocphonelink.data.SessionClassify
import app.ocphonelink.data.SessionError
import app.ocphonelink.data.SessionInfo
import app.ocphonelink.data.SessionPaths
import app.ocphonelink.data.SessionsJson
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.net.InetAddress
import java.net.URI
import java.util.concurrent.Callable
import java.util.concurrent.ExecutorCompletionService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

// Brand palette from assets/icon.svg. Contrast on the dark ground:
// #EEF3F6 17.2:1, #4DD4E8 10.9:1, #9FB3C8 8.9:1 (all AA on #0B0F14).
// Never put #4DD4E8 text on a light surface: it is 1.6:1 there.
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
    Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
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
    data class Verify(val pairing: PairingInfo, val peerHost: String?) : Stage
    data class PinEntry(val pairing: PairingInfo, val peerHost: String?) : Stage
    data object Paired : Stage
}

@Composable
fun OcPhoneLinkApp(store: PairingStore) {
    var stage by remember { mutableStateOf<Stage>(if (store.isPaired) Stage.Paired else Stage.Discover) }
    MaterialTheme(colorScheme = BrandDarkScheme) {
        Surface(color = BrandBackground, modifier = Modifier.fillMaxSize()) {
        if (stage == Stage.Paired) {
            // Paired home is OpenCode's own web UI loaded through the beacon
            // proxy in a WebView (the pre-rebuild app's native look); the
            // built-in sessions list remains as an in-app fallback.
            WebViewHome(
                store = store,
                onPairingGone = {
                    store.clearPairing()
                    stage = Stage.Discover
                },
            )
        } else {
            Column(
                Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp)
            ) {
                BrandHeader("Pair this phone with the OpenCode beacon on your PC.")
                Spacer(Modifier.height(16.dp))
                when (val s = stage) {
                    Stage.Discover -> DiscoverScreen(
                        store = store,
                        onFound = { pairing, host -> stage = Stage.Verify(pairing, host) },
                    )
                    is Stage.Verify -> VerifyScreen(
                        pairing = s.pairing,
                        onContinue = { stage = Stage.PinEntry(s.pairing, s.peerHost) },
                        onBack = { stage = Stage.Discover },
                    )
                    is Stage.PinEntry -> PinScreen(
                        store = store,
                        pairing = s.pairing,
                        peerHost = s.peerHost,
                        onPaired = { stage = Stage.Paired },
                        onBack = { stage = Stage.Verify(s.pairing, s.peerHost) },
                    )
                    Stage.Paired -> Unit // handled above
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
    var sawClosedBeacon by remember { mutableStateOf(false) }

    fun addStep(line: String) { stepLines = stepLines + line }

    suspend fun tryPairingUrl(url: String, label: String): PairingInfo? {
        // Trust-on-first-use fetch: capture cert fingerprint, then require
        // the body fingerprint to match before handing off to Verify.
        val client = BeaconClient(
            pinnedFingerprint = null,
            deviceKeyProvider = { null },
            onKeyRotated = {},
        )
        val pairing = withContext(Dispatchers.IO) { runCatching { client.fetchPairingInfo(url) }.getOrNull() }
            ?: return null
        val bodyFp = pairing.info.fingerprint
        val captured = client.capturedFingerprint
        if (Fingerprint.isValid(bodyFp) && captured != null && !bodyFp.equals(captured, ignoreCase = true)) {
            addStep("✗ $label — certificate changed; refused (fingerprint mismatch).")
            return null
        }
        // Detected means OpenCode itself is open on that PC, not merely
        // that a beacon answered. /health probes the upstream server-side.
        val upstreamUp = withContext(Dispatchers.IO) {
            runCatching { client.upstreamIsUp(pairing.agentBase()) }.getOrDefault(false)
        }
        if (!upstreamUp) {
            sawClosedBeacon = true
            addStep("✗ $label — beacon answered, but OpenCode is not open on that PC yet. Skipped.")
            return null
        }
        addStep("✓ $label — ${pairing.info.name} (${pairing.info.agent})")
        onFound(pairing, null)
        return pairing
    }

    suspend fun runDiscovery() {
        busy = true
        try {
            stepLines = emptyList()
            sawClosedBeacon = false
            status = "Looking for your PC…"

            // (a) Last proven address replay
            val lastHost = store.lastProvenHost
            if (!lastHost.isNullOrEmpty()) {
                addStep("Trying the PC we paired with before…")
                val httpsPort = store.httpsPort.takeIf { it != 0 } ?: PortBlock.DEFAULT_HTTPS_PORT
                val hostOnly = lastHost.substringAfter("://").substringBefore('/').substringBefore(':')
                if (hostOnly.isNotEmpty()) {
                    tryPairingUrl("https://$hostOnly:$httpsPort/info?pair=1", "Last PC")?.let { return }
                }
            }

            // (b) Active UDP probe to broadcast
            addStep("Sending a discovery ping on your Wi-Fi…")
            val probeJson = withContext(Dispatchers.IO) {
                BeaconClient.udpProbe("255.255.255.255", PortBlock.DEFAULT_UDP_PORT)
            }
            if (probeJson != null) {
                val info = Json.parseInfo(probeJson)
                addStep("PC beacon answered the ping: ${info.name}")
                val httpsPort = if (info.agentUrl.isNotEmpty()) {
                    runCatching { java.net.URL(info.agentUrl).port }.getOrDefault(PortBlock.DEFAULT_HTTPS_PORT)
                } else PortBlock.DEFAULT_HTTPS_PORT
                val host = info.hosts.firstOrNull() ?: "127.0.0.1"
                tryPairingUrl("https://$host:$httpsPort/info?pair=1", "Discovered PC")?.let { return }
            } else {
                addStep("No answer to the ping — listening a few seconds for the PC to announce itself…")
                val listened = withContext(Dispatchers.IO) {
                    BeaconClient.udpListen(3500, PortBlock.DEFAULT_UDP_PORT)
                }
                if (listened != null) {
                    val info = Json.parseInfo(listened)
                    addStep("PC beacon announced itself: ${info.name}")
                    val host = info.hosts.firstOrNull() ?: "127.0.0.1"
                    tryPairingUrl("https://$host:${PortBlock.DEFAULT_HTTPS_PORT}/info?pair=1", "Announced PC")?.let { return }
                }
            }

            // (c) HTTPS /24 sweep on the agent port
            addStep("Scanning your Wi-Fi network directly…")
            val prefix = localSubnetPrefix(context) // e.g. "192.168.1" or null
            if (prefix == null) {
                addStep("Couldn't read the Wi-Fi address. Enter the pairing address from the PC panel below.")
            } else {
                val found = withContext(Dispatchers.IO) { sweepSubnet(prefix, PortBlock.DEFAULT_HTTPS_PORT) }
                if (found != null) {
                    tryPairingUrl(found, "Scanned PC")?.let { return }
                } else {
                    addStep("Scan finished — no PC beacon found on this network.")
                }
            }

            status = if (sawClosedBeacon) {
                "Found your PC beacon on the network, but OpenCode is not open on that PC yet. " +
                    "Open OpenCode on the PC, then tap Retry discovery."
            } else {
                "No beacon answered. Check both devices are on the same Wi-Fi (not guest/AP-isolated), " +
                    "accept the Windows firewall prompt for OpenCode, then Retry — or enter the pairing address from the PC panel."
            }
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
    Text("Or enter the pairing address from the PC panel:", style = MaterialTheme.typography.titleSmall)
    OutlinedTextField(
        value = manualUrl,
        onValueChange = { manualUrl = it },
        label = { Text("https://192.168.1.50:41338/info?pair=1") },
        singleLine = true,
        modifier = Modifier.fillMaxWidth(),
    )
    Spacer(Modifier.height(8.dp))
    OutlinedButton(
        onClick = {
            val url = manualUrl.trim()
            if (url.startsWith("https://")) {
                status = "Connecting…"
                // Fire discovery-to-manual via same helper in next composition pass
                manualPending = url
            } else {
                status = "Enter the full pairing address starting with https://"
            }
        },
        enabled = manualUrl.isNotBlank(),
    ) { Text("Connect to this address") }
    if (manualPending.isNotEmpty()) {
        val url = manualPending
        LaunchedEffect(url) {
            // Cleared after the attempt for the same reason as the PIN
            // pending state: clearing first cancels this very effect.
            val reached = tryPairingUrl(url, "Manual address")
            manualPending = ""
            if (reached == null) {
                status = if (sawClosedBeacon) {
                    "That PC answered, but OpenCode is not open on it yet. Open OpenCode there, then try again."
                } else {
                    "Couldn't reach that address. Check the PC is on and the address matches the PC panel, then retry."
                }
            }
        }
    }
}

private fun localSubnetPrefix(context: android.content.Context): String? {
    val wm = context.applicationContext.getSystemService(android.content.Context.WIFI_SERVICE) as? WifiManager
    val ip = wm?.connectionInfo?.ipAddress ?: 0
    if (ip == 0) return null
    fun octet(n: Int) = (ip shr (8 * n)) and 0xFF
    return "${octet(0)}.${octet(1)}.${octet(2)}"
}

private fun sweepSubnet(prefix: String, httpsPort: Int): String? {
    val pool = Executors.newFixedThreadPool(32)
    try {
        // Take results by completion, not submit order: the PC can be any
        // host number, and waiting in order on dead hosts ahead of it made
        // discovery sit silent for up to a minute. Hard 10s ceiling total.
        val completion = ExecutorCompletionService<String>(pool)
        val futures = (1..254).map { i ->
            completion.submit(Callable {
                val host = "$prefix.$i"
                val client = BeaconClient(null, { null }, {})
                client.fetchPairingInfo("https://$host:$httpsPort/info?pair=1")
                "https://$host:$httpsPort/info?pair=1"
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
private fun VerifyScreen(pairing: PairingInfo, onContinue: () -> Unit, onBack: () -> Unit) {
    val info = pairing.info
    Card(colors = CardDefaults.cardColors(containerColor = BrandSurface), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp)) {
    Text("Confirm this is your PC", style = MaterialTheme.typography.titleMedium, color = BrandOnDark)
    Spacer(Modifier.height(8.dp))
    Text("PC name: ${info.name}")
    Text("Beacon version: ${info.agent}")
    Spacer(Modifier.height(12.dp))
    Text("Short code on this phone:")
    Text(Fingerprint.shortCode(info.fingerprint), style = MaterialTheme.typography.titleLarge, color = BrandCyan)
    Spacer(Modifier.height(8.dp))
    Text(
        "Compare it with the short code in the PC panel's Pairing section. " +
            "Tap Continue only if they match exactly."
    )
    Spacer(Modifier.height(16.dp))
    Button(onClick = onContinue, modifier = Modifier.fillMaxWidth()) { Text("Codes match — continue") }
    Spacer(Modifier.height(8.dp))
    OutlinedButton(onClick = onBack, modifier = Modifier.fillMaxWidth()) { Text("Not my PC — search again") }
    Spacer(Modifier.height(12.dp))
    Text("Full fingerprint: ${info.fingerprint}", style = MaterialTheme.typography.bodySmall, color = BrandMuted)
        }
    }
}

@Composable
private fun PinScreen(
    store: PairingStore,
    pairing: PairingInfo,
    peerHost: String?,
    onPaired: () -> Unit,
    onBack: () -> Unit,
) {
    var pin by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("") }
    var countdown by remember { mutableStateOf(0) }
    var wrongAttempts by remember { mutableStateOf(0) }
    var busy by remember { mutableStateOf(false) }
    var pending by remember { mutableStateOf<Pair<String, Boolean>?>(null) }
    var setupMode by remember { mutableStateOf(pairing.pinRequired) }
    val deviceName = remember { "${android.os.Build.MODEL ?: "Android phone"}" }

    LaunchedEffect(countdown) {
        if (countdown > 0) {
            delay(1000)
            countdown--
        }
    }

    Card(colors = CardDefaults.cardColors(containerColor = BrandSurface), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp)) {
    Text("Enter the 4-digit code", style = MaterialTheme.typography.titleMedium, color = BrandOnDark)
    Spacer(Modifier.height(4.dp))
    Text(
        "Needs app 2.5.0+ with a 4-digit PIN. Apps 2.2.0 and older expect 8 digits and cannot pair with this beacon.",
        style = MaterialTheme.typography.bodySmall,
    )
    Spacer(Modifier.height(12.dp))
    OutlinedTextField(
        value = pin,
        onValueChange = { v ->
            pin = v.filter { it.isDigit() }.take(8)
            if (v.length != 4 && v.isNotEmpty()) {
                message = if (v.length > 4) "PIN must be exactly 4 digits. Apps 2.2.0 and older used 8 digits — this beacon needs 4." else ""
            } else message = ""
        },
        label = { Text("4-digit code from the PC panel") },
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
        singleLine = true,
        enabled = countdown <= 0 && !busy,
        modifier = Modifier.fillMaxWidth(),
    )
    if (countdown > 0) {
        Spacer(Modifier.height(8.dp))
        Text("Too many tries — try again in ${countdown}s")
    }
    if (message.isNotEmpty()) {
        Spacer(Modifier.height(8.dp))
        Text(message)
    }
    Spacer(Modifier.height(16.dp))
    Button(
        onClick = {
            if (!Pin.isValid(pin)) {
                message = "PIN must be exactly 4 digits."
                return@Button
            }
            busy = true
            message = ""
            pending = pin to setupMode
        },
        enabled = countdown <= 0 && !busy && Pin.isValid(pin),
        modifier = Modifier.fillMaxWidth(),
    ) { Text(if (busy) "Pairing…" else if (setupMode) "Set this PIN and pair" else "Pair with this code") }
    Spacer(Modifier.height(8.dp))
    OutlinedButton(onClick = onBack, modifier = Modifier.fillMaxWidth()) { Text("Back") }
        }
    }

    pending?.let { (submittedPin, submittedSetup) ->
        LaunchedEffect(submittedPin, submittedSetup) {
            val client = BeaconClient(
                pinnedFingerprint = pairing.info.fingerprint.takeIf { Fingerprint.isValid(it) },
                deviceKeyProvider = { store.deviceKey },
                onKeyRotated = { store.deviceKey = it },
            )
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    client.pair(submittedPin, store.deviceId, deviceName, pairing.agentBase(), submittedSetup)
                }
            }
            // Cleared only after the call returns: clearing it at effect
            // start removed this LaunchedEffect from composition and
            // cancelled the pair request before it could complete.
            pending = null
            busy = false
            result.onSuccess { res ->
                if (res.ok && !res.key.isNullOrEmpty()) {
                    store.savePairing(res.key, pairing.info.fingerprint, pairing)
                    onPaired()
                    return@LaunchedEffect
                }
                val err = BeaconError.fromCode(res.error)
                when (err) {
                    BeaconError.BAD_PIN -> {
                        wrongAttempts++
                        message = "Wrong code (attempt $wrongAttempts). " +
                            "Only wrong codes count; a correct one clears the count. ${err.nextAction}"
                    }
                    BeaconError.THROTTLED -> {
                        countdown = (res.retryAfterSeconds ?: 60).coerceAtLeast(1)
                        message = err.nextAction
                    }
                    BeaconError.PIN_EXISTS -> {
                        setupMode = false
                        message = "${err.nextAction} Enter the existing PIN to pair."
                    }
                    BeaconError.NO_PIN -> {
                        setupMode = true
                        message = "${err.nextAction} Set a 4-digit PIN to pair."
                    }
                    BeaconError.LOCAL_ONLY -> message = err.nextAction
                    else -> message = err.nextAction
                }
            }.onFailure { e ->
                message = if (e.message?.contains("timeout") == true)
                    "The PC didn't answer in time. Check both devices are on the same Wi-Fi, then retry."
                else "Couldn't reach the PC (${e.message ?: "network error"}). Check Wi-Fi, then retry."
            }
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun WebViewHome(store: PairingStore, onPairingGone: () -> Unit) {
    var showNativeList by remember { mutableStateOf(false) }
    if (showNativeList) {
        SessionsHome(store = store, onPairingGone = onPairingGone)
        return
    }
    val proxyBase = remember { store.proxyBaseUrl.orEmpty() }
    val pinned = remember { store.pinnedFingerprint.orEmpty() }
    var loadFailed by remember { mutableStateOf(false) }
    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var pendingMicRequest by remember { mutableStateOf<PermissionRequest?>(null) }
    val micLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { grants ->
        val req = pendingMicRequest
        pendingMicRequest = null
        if (req != null) {
            if (grants.values.isNotEmpty() && grants.values.all { it }) req.grant(req.resources) else req.deny()
        }
    }
    DisposableEffect(webViewRef) {
        onDispose { webViewRef?.destroy() }
    }
    if (proxyBase.isEmpty()) {
        Column(Modifier.fillMaxSize().padding(20.dp)) {
            BrandHeader("OpenCode on your PC, from your phone.")
            Spacer(Modifier.height(12.dp))
            Text("No paired PC address is saved on this phone. Pair again to continue.", color = BrandOnDark)
            Spacer(Modifier.height(12.dp))
            Button(onClick = onPairingGone) { Text("Re-discover / re-pair") }
        }
        return
    }
    Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.systemBars)) {
        AndroidView(
            factory = { ctx ->
                val cookies = CookieManager.getInstance()
                cookies.setAcceptCookie(true)
                val key = store.deviceKey.orEmpty()
                if (key.isNotEmpty()) cookies.setCookie(proxyBase, "ocpl_key=$key; Path=/")
                WebView(ctx).apply {
                    settings.javaScriptEnabled = true
                    settings.domStorageEnabled = true
                    webViewRef = this
                    webChromeClient = object : WebChromeClient() {
                        override fun onPermissionRequest(request: PermissionRequest) {
                            val proxyHost = runCatching { URI(proxyBase).host }.getOrNull()
                            if (proxyHost.isNullOrEmpty() || request.origin?.host != proxyHost) {
                                request.deny()
                                return
                            }
                            val wanted = mutableListOf<String>()
                            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE in request.resources) {
                                wanted += Manifest.permission.RECORD_AUDIO
                            }
                            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE in request.resources) {
                                wanted += Manifest.permission.CAMERA
                            }
                            val missing = wanted.filter {
                                ContextCompat.checkSelfPermission(ctx, it) != PackageManager.PERMISSION_GRANTED
                            }
                            if (missing.isEmpty()) {
                                request.grant(request.resources)
                            } else {
                                pendingMicRequest = request
                                micLauncher.launch(missing.toTypedArray())
                            }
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
                            if (pinned.isNotEmpty() && fp.equals(pinned, ignoreCase = true)) {
                                handler.proceed()
                            } else {
                                handler.cancel()
                                loadFailed = true
                            }
                        }

                        override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                            loadFailed = false
                        }

                        override fun onReceivedError(
                            view: WebView,
                            request: WebResourceRequest,
                            error: WebResourceError,
                        ) {
                            if (request.isForMainFrame) loadFailed = true
                        }
                    }
                    val headers = if (key.isNotEmpty()) mapOf("x-ocpl-key" to key) else emptyMap()
                    loadUrl("$proxyBase/", headers)
                }
            },
            modifier = Modifier.fillMaxSize(),
        )
        if (loadFailed) {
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
                    webViewRef?.reload()
                }) { Text("Retry") }
                Spacer(Modifier.height(8.dp))
                OutlinedButton(onClick = { showNativeList = true }) { Text("Use built-in list instead") }
                Spacer(Modifier.height(8.dp))
                OutlinedButton(onClick = onPairingGone) { Text("Re-discover / re-pair") }
            }
        }
    }
}

@Composable
private fun SessionsHome(store: PairingStore, onPairingGone: () -> Unit) {
    val client = remember {
        BeaconClient(store.pinnedFingerprint, { store.deviceKey }, { store.deviceKey = it })
    }
    val proxyBase = remember { store.proxyBaseUrl ?: "" }
    var banner by remember { mutableStateOf<String?>(null) }
    var sessions by remember { mutableStateOf<List<SessionInfo>?>(null) }
    var listError by remember { mutableStateOf<SessionError?>(null) }
    var loading by remember { mutableStateOf(true) }
    var listTick by remember { mutableStateOf(0) }
    var countdown by remember { mutableStateOf(0) }
    var openSession by remember { mutableStateOf<SessionInfo?>(null) }

    LaunchedEffect(countdown) {
        if (countdown > 0) {
            delay(1000)
            countdown--
        }
    }

    // Version banner: only when /api/info positively reports an
    // incompatible upstream major (or the stored beacon v is not 2).
    LaunchedEffect(Unit) {
        if (proxyBase.isNotEmpty()) {
            val version = withContext(Dispatchers.IO) {
                runCatching { client.proxyCall(proxyBase, SessionPaths.SERVER_INFO) }
                    .getOrNull()
                    ?.takeIf { it.status in 200..299 }
                    ?.let { SessionsJson.parseServerInfo(it.body).version }
            }
            banner = CompatGuard.banner(store.beaconV, version)
        }
    }

    LaunchedEffect(listTick) {
        if (proxyBase.isEmpty()) {
            loading = false
            listError = SessionError.NOT_PAIRED
            return@LaunchedEffect
        }
        loading = true
        val result = withContext(Dispatchers.IO) {
            runCatching { client.proxyCall(proxyBase, SessionPaths.sessions()) }
        }
        loading = false
        result.onSuccess { res ->
            if (res.status in 200..299) {
                sessions = SessionsJson.parseSessions(res.body)
                listError = null
            } else {
                val err = SessionClassify.of(res.status, res.body)
                if (err == SessionError.NOT_PAIRED) onPairingGone()
                if (err == SessionError.THROTTLED) {
                    countdown = SessionClassify.retryAfterSeconds(res.body)?.coerceAtLeast(1) ?: 60
                }
                listError = err
            }
        }.onFailure {
            listError = SessionError.UNREACHABLE
        }
    }

    // Live drawer: re-fetch while home is visible (stops when a thread opens).
    LaunchedEffect(openSession) {
        while (openSession == null) {
            delay(5000)
            if (!loading && countdown <= 0) listTick++
        }
    }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val expanded = maxWidth >= 840.dp
        val medium = maxWidth >= 600.dp && !expanded
        val open = openSession
        if (expanded) {
            Row(Modifier.fillMaxSize()) {
                Column(Modifier.width(320.dp).fillMaxHeight().padding(20.dp)) {
                    SessionsDrawer(
                        pcName = store.pcName,
                        banner = banner,
                        loading = loading,
                        countdown = countdown,
                        sessions = sessions,
                        listError = listError,
                        selectedId = open?.id,
                        onRefresh = { listTick++ },
                        onUnpair = onPairingGone,
                        onSelect = { openSession = it },
                    )
                }
                VerticalDivider()
                Column(Modifier.weight(1f).fillMaxHeight().padding(20.dp)) {
                    if (open != null) {
                        SessionThread(
                            client = client,
                            proxyBase = proxyBase,
                            session = open,
                            countdown = countdown,
                            onCountdown = { countdown = it },
                            onPairingGone = onPairingGone,
                            onBack = { openSession = null },
                        )
                    } else {
                        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                BrandMark()
                                Spacer(Modifier.height(12.dp))
                                Text("Select a session", color = BrandMuted)
                            }
                        }
                    }
                }
            }
        } else {
            Column(
                (if (medium) Modifier.align(Alignment.Center).widthIn(max = 720.dp).fillMaxHeight()
                else Modifier.fillMaxSize()).padding(20.dp)
            ) {
                if (open != null) {
                    SessionThread(
                        client = client,
                        proxyBase = proxyBase,
                        session = open,
                        countdown = countdown,
                        onCountdown = { countdown = it },
                        onPairingGone = onPairingGone,
                        onBack = { openSession = null },
                    )
                } else {
                    SessionsDrawer(
                        pcName = store.pcName,
                        banner = banner,
                        loading = loading,
                        countdown = countdown,
                        sessions = sessions,
                        listError = listError,
                        selectedId = null,
                        onRefresh = { listTick++ },
                        onUnpair = onPairingGone,
                        onSelect = { openSession = it },
                    )
                }
            }
        }
    }
}

@Composable
private fun ColumnScope.SessionsDrawer(
    pcName: String?,
    banner: String?,
    loading: Boolean,
    countdown: Int,
    sessions: List<SessionInfo>?,
    listError: SessionError?,
    selectedId: String?,
    onRefresh: () -> Unit,
    onUnpair: () -> Unit,
    onSelect: (SessionInfo) -> Unit,
) {
    BrandHeader("OpenCode on your PC, from your phone.")
    Spacer(Modifier.height(4.dp))
    Text(
        "PC: ${pcName ?: "unknown"}",
        style = MaterialTheme.typography.bodySmall,
        color = BrandMuted,
    )
    Spacer(Modifier.height(8.dp))
    banner?.let {
        Text(it, color = MaterialTheme.colorScheme.error)
        Spacer(Modifier.height(8.dp))
    }
    Row {
        Button(
            onClick = onRefresh,
            enabled = !loading && countdown <= 0,
        ) { Text(if (loading) "Loading…" else "Refresh") }
        Spacer(Modifier.padding(horizontal = 4.dp))
        OutlinedButton(onClick = onUnpair) { Text("Unpair") }
    }
    if (countdown > 0) {
        Spacer(Modifier.height(8.dp))
        Text("Too many requests — try again in ${countdown}s")
    }
    listError?.let { err ->
        Spacer(Modifier.height(12.dp))
        Text(err.nextAction)
        if (err == SessionError.UNREACHABLE || err == SessionError.UPSTREAM_DOWN) {
            Spacer(Modifier.height(8.dp))
            OutlinedButton(onClick = onUnpair) {
                Text("Re-run discovery / enter pairing address")
            }
        }
    }
    Spacer(Modifier.height(12.dp))
    val list = sessions
    when {
        loading && list == null -> Text("Loading sessions from your PC…")
        list != null && list.isEmpty() && listError == null -> Text(
            "No sessions on this PC yet. Sessions are created in OpenCode on the PC — " +
                "open OpenCode there, start a session, then refresh here."
        )
        list != null -> LazyColumn(Modifier.weight(1f)) {
            items(list, key = { it.id }) { s ->
                Card(
                    onClick = { onSelect(s) },
                    colors = CardDefaults.cardColors(
                        containerColor = if (s.id == selectedId) BrandSurfaceVariant else BrandSurface
                    ),
                    modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
                ) {
                    Row(
                        Modifier.padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(
                                s.title.ifBlank { "(untitled session)" },
                                style = MaterialTheme.typography.titleSmall,
                                color = BrandOnDark,
                            )
                            val whenText = formatWhen(s.updated)
                            if (whenText.isNotEmpty()) {
                                Spacer(Modifier.height(2.dp))
                                Text(whenText, style = MaterialTheme.typography.bodySmall, color = BrandMuted)
                            }
                        }
                        Text("›", style = MaterialTheme.typography.titleMedium, color = BrandMuted)
                    }
                }
            }
        }
    }
}

private fun formatWhen(epochMs: Long): String =
    if (epochMs <= 0) "" else java.text.SimpleDateFormat("MMM d, yyyy HH:mm", java.util.Locale.getDefault())
        .format(java.util.Date(epochMs))

@Composable
private fun ColumnScope.SessionThread(
    client: BeaconClient,
    proxyBase: String,
    session: SessionInfo,
    countdown: Int,
    onCountdown: (Int) -> Unit,
    onPairingGone: () -> Unit,
    onBack: () -> Unit,
) {
    var messages by remember(session.id) { mutableStateOf<List<app.ocphonelink.data.ChatMessage>?>(null) }
    var error by remember(session.id) { mutableStateOf<String?>(null) }
    var loading by remember(session.id) { mutableStateOf(true) }
    var tick by remember(session.id) { mutableStateOf(0) }
    var draft by remember(session.id) { mutableStateOf("") }
    var sending by remember(session.id) { mutableStateOf(false) }
    var queuedNote by remember(session.id) { mutableStateOf(false) }

    LaunchedEffect(tick) {
        loading = true
        val result = withContext(Dispatchers.IO) {
            runCatching { client.proxyCall(proxyBase, SessionPaths.messages(session.id)) }
        }
        loading = false
        result.onSuccess { res ->
            if (res.status in 200..299) {
                messages = SessionsJson.parseMessages(res.body)
                error = null
            } else {
                val err = SessionClassify.of(res.status, res.body)
                if (err == SessionError.NOT_PAIRED) onPairingGone()
                if (err == SessionError.THROTTLED) {
                    onCountdown(SessionClassify.retryAfterSeconds(res.body)?.coerceAtLeast(1) ?: 60)
                }
                error = if (res.status == 404) "This session is gone on the PC. Go back and pick another session."
                else err.nextAction
            }
        }.onFailure {
            error = SessionError.UNREACHABLE.nextAction
        }
    }

    // Live transcript: re-fetch while this thread is visible and idle.
    LaunchedEffect(session.id) {
        while (true) {
            delay(2500)
            if (!loading && !sending) tick++
        }
    }

    Column(Modifier.weight(1f)) {
        OutlinedButton(onClick = onBack) { Text("← Sessions") }
        Spacer(Modifier.height(8.dp))
        Text(
            session.title.ifBlank { "(untitled session)" },
            style = MaterialTheme.typography.titleMedium,
        )
        Spacer(Modifier.height(8.dp))
        Row {
            Button(onClick = { tick++ }, enabled = !loading && countdown <= 0) {
                Text(if (loading) "Loading…" else "Refresh")
            }
        }
        if (countdown > 0) {
            Spacer(Modifier.height(8.dp))
            Text("Too many requests — try again in ${countdown}s")
        }
        error?.let {
            Spacer(Modifier.height(8.dp))
            Text(it)
        }
        if (queuedNote) {
            Spacer(Modifier.height(8.dp))
            Text("Sent. The reply appears here as the PC works.")
        }
        Spacer(Modifier.height(8.dp))
        Box(Modifier.weight(1f)) {
            when {
                loading && messages == null -> Text("Loading this session…")
                messages != null && messages!!.isEmpty() && error == null ->
                    Text("No messages in this session yet. Say hello below.")
                messages != null -> LazyColumn(Modifier.fillMaxSize()) {
                    items(messages!!, key = { it.id.ifEmpty { it.hashCode().toString() } }) { m ->
                        if (m.role != ChatRole.OTHER || m.text.isNotBlank()) {
                            Card(
                                colors = CardDefaults.cardColors(containerColor = BrandSurface),
                                modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
                            ) {
                                Column(Modifier.padding(12.dp)) {
                                    Text(
                                        when (m.role) {
                                            ChatRole.USER -> "You"
                                            ChatRole.ASSISTANT -> "OpenCode"
                                            ChatRole.SYSTEM -> "System"
                                            ChatRole.OTHER -> "Message"
                                        },
                                        style = MaterialTheme.typography.labelMedium,
                                        color = if (m.role == ChatRole.USER) BrandCyan else BrandMuted,
                                    )
                                    if (m.text.isNotBlank()) {
                                        Spacer(Modifier.height(4.dp))
                                        Text(m.text, color = BrandOnDark)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        Spacer(Modifier.height(8.dp))
        Surface(color = BrandSurfaceVariant) {
            Row(Modifier.fillMaxWidth().padding(12.dp)) {
                OutlinedTextField(
                    value = draft,
                    onValueChange = { draft = it },
                    label = { Text("Message OpenCode…") },
                    modifier = Modifier.weight(1f),
                    singleLine = false,
                )
                Spacer(Modifier.padding(horizontal = 4.dp))
                Button(
                    onClick = { sending = true },
                    enabled = PromptRequest.isSendable(draft) && !sending && countdown <= 0,
                ) { Text(if (sending) "Sending…" else "Send") }
            }
        }
    }

    if (sending) {
        val text = draft
        LaunchedEffect(text) {
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    client.proxyCall(proxyBase, SessionPaths.prompt(session.id), "POST", PromptRequest.body(text))
                }
            }
            sending = false
            result.onSuccess { res ->
                if (res.status in 200..299) {
                    draft = ""
                    queuedNote = true
                    error = null
                    tick++
                } else {
                    val err = SessionClassify.of(res.status, res.body)
                    if (err == SessionError.NOT_PAIRED) onPairingGone()
                    if (err == SessionError.THROTTLED) {
                        onCountdown(SessionClassify.retryAfterSeconds(res.body)?.coerceAtLeast(1) ?: 60)
                    }
                    error = if (res.status == 404) "This session is gone on the PC. Go back and pick another session."
                    else SessionError.SEND_FAILED.nextAction + " " + err.nextAction
                }
            }.onFailure {
                error = SessionError.SEND_FAILED.nextAction + " " + SessionError.UNREACHABLE.nextAction
            }
        }
    }
    // Keep InetAddress import referenced for sweep helpers on some lint configs.
    remember { InetAddress.getByName("127.0.0.1") }
}
