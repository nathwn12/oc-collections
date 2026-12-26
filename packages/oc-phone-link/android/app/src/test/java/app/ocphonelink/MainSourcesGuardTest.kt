package app.ocphonelink

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MainSourcesGuardTest {
    private fun ktTexts(): Map<String, String> =
        TestSources.mainJavaFiles().associate { it.name to it.readText() }

    @Test fun removedFilesAreDeleted() {
        val names = TestSources.mainJavaFiles().map { it.name }
        assertFalse(names.contains("Models.kt"))
        assertFalse(names.contains("Sessions.kt"))
        assertTrue(names.contains("Wrapper.kt"))
        assertTrue(names.contains("BeaconClient.kt"))
        assertTrue(names.contains("PairingStore.kt"))
        assertTrue(names.contains("AppUi.kt"))
        assertTrue(names.contains("MainActivity.kt"))
    }

    @Test fun mainSourcesHaveNoPinOrLegacyAuthProtocol() {
        val forbidden = listOf(
            "pinRequired", "hasPin", "\"/setup\"", "\"/auth\"", "\"/request\"",
            "pin-locked", "bad-pin", "PinScreen", "VerifyScreen", "SessionsHome",
            "RECORD_AUDIO", "CAMERA", "request.grant",
        )
        for ((name, text) in ktTexts()) {
            for (token in forbidden) {
                assertFalse("forbidden token $token in $name", text.contains(token))
            }
            assertFalse("pin field key in $name", Regex("\"pin\"\\s*:").containsMatchIn(text))
        }
    }

    @Test fun beaconClientHasNoRemovedEndpointsOrPinHelpers() {
        val client = TestSources.mainText("java/app/ocphonelink/data/BeaconClient.kt")
        for (token in listOf("setup", "/setup", "/auth", "/request", "hasPin", "pin(", "Pin(", "proxyCall")) {
            assertFalse("BeaconClient.kt must not contain $token", client.contains(token))
        }
        assertTrue(client.contains("PinnedTrustManager"))
        assertTrue(client.contains("var expectedFingerprint"))
        assertTrue(client.contains("X509TrustManager"))
        assertTrue(client.contains("\"/pair\""))
        assertTrue(client.contains("fun fetchPairingInfo("))
        assertTrue(client.contains("fun pair("))
        assertTrue(client.contains("fun fetchHealth("))
        assertTrue(client.contains("fun upstreamIsUp("))
        assertTrue(client.contains("fun udpProbe("))
        assertTrue(client.contains("fun udpListen("))
        assertTrue(client.contains("fingerprint mismatch"))
        assertTrue(client.contains("\"timeout\""))
        assertTrue(client.contains("OC_PHONE_LINK/1"))
    }

    @Test fun wrapperExposesContractNames() {
        val w = TestSources.mainText("java/app/ocphonelink/data/Wrapper.kt")
        for (token in listOf(
            "object PairCode", "fun isValid(code: String)", "object ManualAddress", "fun toInfoUrl(",
            "data class InfoPayload", "data class PairingInfo", "fun proxyBase()", "fun agentBase()",
            "object Json", "fun parseInfo(", "fun parsePairingInfo(", "fun parsePairResult(",
            "fun parseError(", "fun escape(", "object Fingerprint", "fun sha256Hex(", "fun pemToDer(",
            "fun shortCode(", "fun matchesPinned(", "object Health", "object PortBlock",
            "object PairRequest", "fun body(code: String", "enum class BeaconError", "fun fromCode(",
        )) {
            assertTrue("Wrapper.kt missing $token", w.contains(token))
        }
    }
}
