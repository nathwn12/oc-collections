package app.ocphonelink

import app.ocphonelink.data.Health
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Regression guard for the dead Pair button: the PIN and manual-address
 * effects cleared their pending state as their first statement, removing
 * the LaunchedEffect from composition and cancelling it before the
 * network call could complete. Taps set `busy` and then did nothing:
 * no request reached the beacon, no message, button stuck disabled.
 * Pending state must be cleared only after the call has run.
 */
class PairingSourceTest {

    private fun appUi(): String {
        var dir: File? = File(System.getProperty("user.dir") ?: ".").canonicalFile
        repeat(8) {
            val d = dir ?: return@repeat
            listOf(File(d, "src/main"), File(d, "app/src/main")).forEach { cand ->
                val f = File(cand, "java/app/ocphonelink/ui/AppUi.kt")
                if (f.exists()) return f.readText()
            }
            dir = d.parentFile
        }
        throw AssertionError("AppUi.kt not found upward from user.dir")
    }

    @Test fun pinPendingClearsAfterPairCall() {
        val ui = appUi()
        val pairAt = ui.indexOf("client.pair(")
        val clearAt = ui.indexOf("pending = null")
        assertTrue("client.pair( not found", pairAt >= 0)
        assertTrue("pending = null not found", clearAt >= 0)
        assertTrue(
            "pending must clear after client.pair, was before",
            clearAt > pairAt,
        )
    }

    @Test fun manualPendingClearsAfterConnectAttempt() {
        val ui = appUi()
        val callAt = ui.indexOf("tryPairingUrl(url, \"Manual address\")")
        val clearAt = ui.indexOf("manualPending = \"\"")
        assertTrue("manual tryPairingUrl not found", callAt >= 0)
        assertTrue("manualPending clear not found", clearAt >= 0)
        assertTrue(
            "manualPending must clear after the connect attempt, was before",
            clearAt > callAt,
        )
    }

    @Test fun healthUpstreamParsesBeaconState() {
        assertEquals("up", Health.upstreamState("""{"ok":true,"agent":"2.6.1","upstream":"up","port":28894}"""))
        assertEquals("down", Health.upstreamState("""{"ok":true,"agent":"2.6.1","upstream":"down","port":28894}"""))
        assertEquals("", Health.upstreamState("""{"ok":false}"""))
        assertEquals("", Health.upstreamState("not json"))
    }

    @Test fun sweepReturnsFirstHitByCompletionWithinDeadline() {
        val ui = appUi()
        assertTrue(
            "sweep must take results by completion, not in submit order",
            ui.contains("ExecutorCompletionService") && ui.contains(".poll("),
        )
    }

    @Test fun skeletonUsesDrawerAdaptiveAndPolling() {
        val ui = appUi()
        assertTrue("drawer composable missing", ui.contains("SessionsDrawer("))
        assertTrue("adaptive shell missing", ui.contains("BoxWithConstraints"))
        assertTrue(
            "device breakpoints missing (840 expanded / 720 cap / 320 drawer)",
            ui.contains("840.dp") && ui.contains("720.dp") && ui.contains("320.dp"),
        )
        assertTrue(
            "live polling loops missing (home 5s / thread 2.5s)",
            ui.contains("delay(5000)") && ui.contains("delay(2500)"),
        )
    }

    @Test fun webHomeLoadsOfficialUiThroughBeacon() {
        val ui = appUi()
        assertTrue("paired home must be a WebView on the official UI", ui.contains("WebView"))
        assertTrue("TLS fingerprint gate missing", ui.contains("onReceivedSslError"))
        assertTrue(
            "beacon key cookie missing",
            ui.contains("ocpl_key=") && ui.contains("loadUrl("),
        )
    }

    @Test fun webHomeLoadLifecycleHardening() {
        val ui = appUi()
        assertTrue("load errors must stick until a new load starts", ui.contains("onPageStarted"))
        assertTrue("system-bar insets missing", ui.contains("windowInsetsPadding"))
        assertTrue("mic/cam permission bridge missing", ui.contains("onPermissionRequest"))
        assertTrue("shared fingerprint helper missing", ui.contains("Fingerprint.sha256Hex"))
        assertTrue("WebView destroy on dispose missing", ui.contains("DisposableEffect"))
    }

    @Test fun detectionGatesOnUpstreamOpenBeforeFound() {
        val ui = appUi()
        val fnAt = ui.indexOf("suspend fun tryPairingUrl")
        val gateAt = ui.indexOf("upstreamIsUp(")
        val foundAt = ui.indexOf("onFound(pairing, null)")
        assertTrue("tryPairingUrl not found", fnAt >= 0)
        assertTrue("upstream gate not found", gateAt >= 0)
        assertTrue("onFound handoff not found", foundAt >= 0)
        assertTrue(
            "PC must count as detected only after upstreamIsUp, before onFound",
            gateAt > fnAt && gateAt < foundAt,
        )
    }
}
