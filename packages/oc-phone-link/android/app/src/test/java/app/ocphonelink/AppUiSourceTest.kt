package app.ocphonelink

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppUiSourceTest {
    private val ui: String get() = TestSources.ui()
    private val home: String get() = TestSources.webViewHome()

    @Test fun pairedStageIsFullScreenWebView() {
        assertTrue(home.contains("AndroidView"))
        assertTrue(home.contains("WebView(ctx)"))
        assertTrue(home.contains("windowInsetsPadding(WindowInsets.systemBars)"))
        assertTrue(home.contains("settings.javaScriptEnabled = true"))
        assertTrue(home.contains("settings.domStorageEnabled = true"))
        assertTrue(home.contains("loadUrl(proxyBase + \"/\", headers)"))
    }

    @Test fun setsCookieAndHeaderForProxyGate() {
        assertTrue(home.contains("CookieManager.getInstance()"))
        assertTrue(home.contains("cookies.setAcceptCookie(true)"))
        assertTrue(home.contains("cookies.setCookie(proxyBase, \"ocpl_key=\" + key + \"; Path=/\")"))
        assertTrue(home.contains("mapOf(\"x-ocpl-key\" to key)"))
        val cookieAt = home.indexOf("ocpl_key=")
        val headerAt = home.indexOf("x-ocpl-key")
        val loadAt = home.indexOf("loadUrl(")
        assertTrue("cookie must be set before loadUrl", cookieAt in 0 until loadAt)
        assertTrue("header map must be built before loadUrl", headerAt in 0 until loadAt)
    }

    @Test fun permissionRequestsAreAlwaysDenied() {
        val home = home
        assertTrue(home.contains("override fun onPermissionRequest(request: PermissionRequest)"))
        assertTrue(home.contains("request.deny()"))
        assertFalse("no grant anywhere", ui.contains("request.grant"))
        assertFalse("no grant(", ui.contains(".grant("))
        assertFalse(ui.contains("ActivityResult"))
        assertFalse(ui.contains("RECORD_AUDIO"))
        assertFalse(ui.contains("CAMERA"))
        assertFalse(ui.contains("Manifest.permission"))
        val permAt = home.indexOf("override fun onPermissionRequest")
        val permBody = home.substring(permAt, home.indexOf("webViewClient = object", permAt))
        assertTrue(permBody.contains("request.deny()"))
    }

    @Test fun sslErrorProceedsOnlyOnPinnedMatch() {
        val ssl = TestSources.sslBlock()
        assertTrue("must use shared pin helper", ssl.contains("Fingerprint.matchesPinned(pinned, fp)"))
        assertTrue("must hash presented cert with sha256Hex", ssl.contains("Fingerprint.sha256Hex("))
        assertEquals("proceed must appear exactly once", 1, Regex("handler\\.proceed\\(\\)").findAll(ssl).count())
        assertEquals("cancel must appear exactly once", 1, Regex("handler\\.cancel\\(\\)").findAll(ssl).count())
        val m = Regex("if\\s*\\(\\s*Fingerprint\\.matchesPinned\\(pinned, fp\\)\\s*\\)\\s*\\{\\s*handler\\.proceed\\(\\)\\s*\\}\\s*else\\s*\\{\\s*handler\\.cancel\\(\\)").find(ssl)
        assertTrue("proceed must sit inside the matchesPinned branch; cancel in else", m != null)
        assertTrue(ssl.contains("certChanged = true"))
        assertTrue(ssl.contains("loading = false"))
        assertTrue("no blanket proceed", !ssl.contains("onReceivedSslError") || ssl.substring(ssl.indexOf("{")).contains("matchesPinned"))
        assertFalse("must not verify against error.getUrl or ignore pin", ssl.contains("pinned.isNotEmpty() &&"))
    }

    @Test fun certChangedOverlayOffersRepair() {
        val certAt = home.indexOf("if (certChanged)")
        val failAt = home.indexOf("else if (loadFailed)")
        assertTrue(certAt >= 0 && failAt > certAt)
        val block = home.substring(certAt, failAt)
        assertTrue("message with certificate changed", block.contains("certificate changed"))
        assertTrue("Re-pair button", block.contains("Re-pair with your PC"))
        assertTrue("re-pair calls onPairingGone", block.contains("onPairingGone"))
        assertTrue("Retry action", block.contains("Retry"))
        assertTrue(block.contains("webViewRef?.reload()"))
    }

    @Test fun overlayPriorityCertThenLoadFailedThenGateThenLoading() {
        val certAt = home.indexOf("if (certChanged)")
        val failAt = home.indexOf("else if (loadFailed)")
        val gateAt = home.indexOf("else if (gateRejected)")
        val loadAt = home.indexOf("else if (loading)")
        assertTrue(certAt >= 0 && failAt > certAt && gateAt > failAt && loadAt > gateAt)
    }

    @Test fun loadFailedOverlayHasRetryAndRediscover() {
        val block = home.substring(home.indexOf("else if (loadFailed)"), home.indexOf("else if (gateRejected)"))
        assertTrue(block.contains("didn't load"))
        assertTrue(block.contains("Retry"))
        assertTrue(block.contains("Re-discover / re-pair"))
        assertTrue(block.contains("onPairingGone"))
    }

    @Test fun gateRejectedOn401ShowsRepairOverlay() {
        val block = home.substring(home.indexOf("else if (gateRejected)"), home.indexOf("else if (loading)"))
        assertTrue(block.contains("This phone is no longer paired"))
        assertTrue(block.contains("Re-pair with your PC"))
        assertTrue(block.contains("onPairingGone"))
        val httpAt = home.indexOf("override fun onReceivedHttpError")
        val httpEnd = home.indexOf("loadUrl(", home.indexOf("val headers"))
        val http = home.substring(httpAt, home.indexOf("val headers", httpAt))
        assertTrue(http.contains("request.isForMainFrame"))
        assertTrue(http.contains("statusCode == 401"))
        assertTrue(http.contains("gateRejected = true"))
        assertTrue(http.contains("loading = false"))
        assertFalse("only 401 triggers gate overlay", http.contains("statusCode == 403"))
    }

    @Test fun pageLifecycleCallbacksTrackState() {
        val started = home.substring(home.indexOf("override fun onPageStarted"), home.indexOf("override fun onPageFinished"))
        assertTrue(started.contains("loadFailed = false"))
        assertTrue(started.contains("certChanged = false"))
        assertTrue(started.contains("gateRejected = false"))
        assertTrue(started.contains("loading = true"))
        val finished = home.substring(home.indexOf("override fun onPageFinished"), home.indexOf("override fun onReceivedError"))
        assertTrue(finished.contains("loading = false"))
        val err = home.substring(home.indexOf("override fun onReceivedError"), home.indexOf("override fun onReceivedHttpError"))
        assertTrue(err.contains("request.isForMainFrame"))
        assertTrue(err.contains("loadFailed = true"))
        assertTrue(err.contains("loading = false"))
    }

    @Test fun loadingOverlayUsesEllipsisText() {
        val block = home.substring(home.indexOf("else if (loading)"))
        assertTrue(block.contains("Surface("))
        assertTrue(block.contains("Text(\"Loading\u2026\""))
    }

    @Test fun disposeEffectIsUnitKeyedAndNeverKeyedOnWebViewRef() {
        val home = home
        assertFalse("DisposableEffect(webViewRef) forbidden", home.contains("DisposableEffect(webViewRef)"))
        val effectAt = home.indexOf("DisposableEffect(Unit)")
        val destroyAt = home.indexOf("webViewRef?.destroy()")
        assertTrue("DisposableEffect(Unit) missing", effectAt >= 0)
        assertTrue("destroy must live in the Unit-keyed effect", destroyAt > effectAt)
        assertEquals("destroy exactly once", 1, Regex("webViewRef\\?\\.destroy\\(\\)").findAll(home).count())
        val effectBlock = home.substring(effectAt, home.indexOf("}", home.indexOf("onDispose", effectAt)) + 2)
        assertTrue(effectBlock.contains("onDispose"))
        assertTrue(effectBlock.contains("webViewRef?.destroy()"))
    }

    @Test fun pairPendingClearsAfterClientPairCall() {
        val code = TestSources.codeScreen()
        val pairAt = code.indexOf("client.pair(")
        assertTrue("client.pair( missing", pairAt >= 0)
        val clearSearchFrom = code.indexOf("pending?.let")
        assertTrue(clearSearchFrom >= 0)
        val clearAt = code.indexOf("pending = null", clearSearchFrom)
        assertTrue("pending = null missing", clearAt >= 0)
        assertTrue("pending must clear after client.pair", clearAt > pairAt)
        assertEquals(1, Regex("\\bpending = null\\b").findAll(ui).count())
        assertTrue(code.contains("client.pair(submittedCode, store.deviceId, deviceName, pairing.agentBase())"))
        assertTrue(code.contains("store.savePairing(res.key, pairing.info.fingerprint, pairing)"))
        assertTrue(code.contains("onPaired()"))
    }

    @Test fun manualPendingClearsAfterTryPairingUrl() {
        val discover = TestSources.discoverScreen()
        val callAt = discover.indexOf("tryPairingUrl(url, \"Manual address\")")
        assertTrue("manual tryPairingUrl missing", callAt >= 0)
        val clearAt = discover.indexOf("manualPending = \"\"", callAt)
        assertTrue("manualPending clear missing", clearAt > callAt)
        val between = discover.substring(callAt, clearAt)
        assertTrue(discover.contains("val reached = tryPairingUrl(url, \"Manual address\")"))
        assertFalse("no clearing before the call completes", between.trim().startsWith("manualPending ="))
        assertTrue(discover.contains("ManualAddress.toInfoUrl(manualUrl)"))
        assertTrue(discover.contains("\"host or host:port\""))
    }

    @Test fun sweepUsesCompletionServiceWithPoll() {
        val ui = ui
        assertTrue(ui.contains("ExecutorCompletionService"))
        assertTrue(ui.contains(".poll("))
        assertTrue(ui.contains("pool.shutdownNow()"))
        assertFalse("no upstream health gate", ui.contains("upstreamIsUp"))
    }

    @Test fun codeScreenContract() {
        val code = TestSources.codeScreen()
        assertTrue(code.contains("Enter the 6-digit pair code"))
        assertTrue(code.contains("filter { it.isDigit() }.take(6)"))
        assertTrue(code.contains("KeyboardType.NumberPassword"))
        assertTrue(code.contains("PairCode.isValid(code)"))
        assertTrue(code.contains("BeaconError.fromCode(res.error)"))
        assertTrue(code.contains("BeaconError.BAD_CODE"))
        assertTrue(code.contains("BeaconError.THROTTLED"))
        assertTrue(code.contains("BeaconError.SAVE_FAILED"))
        assertTrue(code.contains("res.retryAfterSeconds ?: 60"))
        assertTrue(code.contains("pinnedFingerprint = pairing.info.fingerprint.takeIf { Fingerprint.isValid(it) }"))
        assertTrue(code.contains("deviceName"))
        assertTrue(code.contains("Wrong 6-digit code"))
    }

    @Test fun discoverScreenContract() {
        val discover = TestSources.discoverScreen()
        assertTrue(discover.contains("Looking for your PC"))
        assertTrue(discover.contains("Retry discovery"))
        assertTrue(discover.contains("tryPairingUrl"))
        assertTrue(discover.contains("store.lastProvenHost"))
        assertTrue(discover.contains("BeaconClient.udpProbe(\"255.255.255.255\", PortBlock.DEFAULT_UDP_PORT)"))
        assertTrue(discover.contains("BeaconClient.udpListen(3500"))
        assertTrue(discover.contains("onFound(pairing"))
        assertTrue(discover.contains("Fingerprint.isValid(bodyFp)"))
        assertTrue(discover.contains("client.capturedFingerprint"))
    }

    @Test fun appRootStartsPairedOnlyWhenStoreSaysSo() {
        assertTrue(ui.contains("fun OcPhoneLinkApp(store: PairingStore)"))
        assertTrue(ui.contains("if (store.isPaired) Stage.Paired else Stage.Discover"))
        assertTrue(ui.contains("store.clearPairing()"))
        assertTrue(ui.contains("stage = Stage.Discover"))
        assertTrue(ui.contains("sealed interface Stage"))
        assertTrue(ui.contains("data object Discover : Stage"))
        assertTrue(ui.contains("data class Code("))
        assertTrue(ui.contains("data object Paired : Stage"))
        assertTrue(ui.contains("OpenCode Link"))
    }

    @Test fun removedNativeSessionsAndPinUiAreGone() {
        for (token in listOf(
            "SessionsHome", "SessionsDrawer", "SessionThread", "PinScreen", "VerifyScreen",
            "Use built-in list", "BoxWithConstraints", "hasPin", "pinRequired", "lockout",
            "BiometricPrompt", "request.grant", "PinPad", "verifyPin",
        )) {
            assertFalse("forbidden token in AppUi.kt: $token", ui.contains(token))
        }
        assertTrue(ui.contains("private fun WebViewHome(store: PairingStore, onPairingGone: () -> Unit)"))
        assertFalse("no upper-case PIN prompt text", Regex("\"PIN\"").containsMatchIn(ui))
    }
}
