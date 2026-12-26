package app.ocphonelink

import app.ocphonelink.data.Json
import app.ocphonelink.data.PairingInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class JsonTest {
    private val fp = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    private val key = "0123456789abcdef0123456789abcdef0123456789abcdef"

    private val infoBody = """{
        "v":2,
        "app":"oc-phone-link",
        "agent":"2.6.1",
        "name":"DESKTOP-1",
        "url":"https://192.168.1.10:41340",
        "agentUrl":"https://192.168.1.10:41338",
        "port":28894,
        "hosts":["192.168.1.10","10.0.0.5"],
        "fingerprint":"$fp",
        "ts":1766700000000,
        "urls":["https://192.168.1.10:41340","https://10.0.0.5:41340"],
        "agentUrls":["https://192.168.1.10:41338"],
        "httpsPort":41338,
        "proxyPort":41340,
        "pairRequired":true,
        "unknownField":{"nested":[1,2,3]},
        "extra":"ignored"
    }"""

    @Test fun parsesInfoPayloadFields() {
        val info = Json.parseInfo(infoBody)
        assertEquals(2, info.v)
        assertEquals("oc-phone-link", info.app)
        assertEquals("2.6.1", info.agent)
        assertEquals("DESKTOP-1", info.name)
        assertEquals("https://192.168.1.10:41340", info.url)
        assertEquals("https://192.168.1.10:41338", info.agentUrl)
        assertEquals(28894, info.port)
        assertEquals(listOf("192.168.1.10", "10.0.0.5"), info.hosts)
        assertEquals(fp, info.fingerprint)
        assertEquals(1766700000000L, info.ts)
    }

    @Test fun parsesPairingInfoWithPairRequiredTrueAndAllFields() {
        val p = Json.parsePairingInfo(infoBody)
        assertEquals(2, p.info.v)
        assertEquals("DESKTOP-1", p.info.name)
        assertEquals(fp, p.info.fingerprint)
        assertEquals(listOf("https://192.168.1.10:41340", "https://10.0.0.5:41340"), p.urls)
        assertEquals(listOf("https://192.168.1.10:41338"), p.agentUrls)
        assertEquals(41338, p.httpsPort)
        assertEquals(41340, p.proxyPort)
        assertTrue(p.pairRequired)
    }

    @Test fun pairRequiredDefaultsTrueWhenMissing() {
        val p = Json.parsePairingInfo("""{"v":2,"name":"PC","fingerprint":"$fp"}""")
        assertTrue(p.pairRequired)
        assertEquals("PC", p.info.name)
    }

    @Test fun pairRequiredFalseIsParsed() {
        val p = Json.parsePairingInfo("""{"v":2,"pairRequired":false}""")
        assertFalse(p.pairRequired)
    }

    @Test fun pairingInfoToleratesEmptyUnknownAndMissingFields() {
        val p = Json.parsePairingInfo("""{"app":"oc-phone-link","urls":[],"agentUrls":[],"hosts":[],"future":true}""")
        assertEquals("oc-phone-link", p.info.app)
        assertEquals("", p.info.name)
        assertEquals("", p.info.fingerprint)
        assertEquals(0, p.info.port)
        assertEquals(emptyList<String>(), p.urls)
        assertEquals(emptyList<String>(), p.agentUrls)
        assertEquals(emptyList<String>(), p.info.hosts)
        assertEquals(0, p.httpsPort)
        assertEquals(0, p.proxyPort)
        assertTrue(p.pairRequired)
        val empty = Json.parsePairingInfo("{}")
        assertEquals("", empty.info.app)
        assertTrue(empty.pairRequired)
    }

    @Test fun payloadHasNoCodeOrPinField() {
        Json.parsePairingInfo(infoBody)
        assertFalse(infoBody.contains("\"code\""))
        assertFalse(infoBody.contains("\"pin\""))
        assertFalse(infoBody.contains("\"pinRequired\""))
    }

    @Test fun proxyAndAgentBasePreferFirstNonEmptyUrl() {
        val full = Json.parsePairingInfo(infoBody)
        assertEquals("https://192.168.1.10:41340", full.proxyBase())
        assertEquals("https://192.168.1.10:41338", full.agentBase())

        val fallbackInfo = Json.parsePairingInfo("""{"url":"https://pc:5000","agentUrl":"https://pc:5001","urls":["",""],"agentUrls":[""]}""")
        assertEquals("https://pc:5000", fallbackInfo.proxyBase())
        assertEquals("https://pc:5001", fallbackInfo.agentBase())

        val loopback = PairingInfo(info = Json.parseInfo("{}"), proxyPort = 45000, httpsPort = 45001)
        assertEquals("https://127.0.0.1:45000", loopback.proxyBase())
        assertEquals("https://127.0.0.1:45001", loopback.agentBase())

        val defaults = PairingInfo(info = Json.parseInfo("{}"))
        assertEquals("https://127.0.0.1:41340", defaults.proxyBase())
        assertEquals("https://127.0.0.1:41338", defaults.agentBase())
    }

    @Test fun parsesPairResultOkWithKey() {
        val r = Json.parsePairResult("""{"ok":true,"key":"$key"}""")
        assertTrue(r.ok)
        assertEquals(key, r.key)
        assertNull(r.error)
        assertNull(r.retryAfterSeconds)
    }

    @Test fun parsesPairResultErrors() {
        val bad = Json.parsePairResult("""{"ok":false,"error":"bad-code"}""")
        assertFalse(bad.ok)
        assertNull(bad.key)
        assertEquals("bad-code", bad.error)

        val throttled = Json.parsePairResult("""{"ok":false,"error":"throttled","retryAfterSeconds":45}""")
        assertFalse(throttled.ok)
        assertEquals("throttled", throttled.error)
        assertEquals(45, throttled.retryAfterSeconds)

        val saveFailed = Json.parsePairResult("""{"ok":false,"error":"save-failed"}""")
        assertFalse(saveFailed.ok)
        assertEquals("save-failed", saveFailed.error)

        val missingOk = Json.parsePairResult("""{"error":"bad-code"}""")
        assertFalse(missingOk.ok)
        assertEquals("bad-code", missingOk.error)
    }

    @Test fun parsesRetryAfterAlias() {
        val r = Json.parsePairResult("""{"ok":false,"error":"throttled","retryAfter":12}""")
        assertEquals(12, r.retryAfterSeconds)
        val e = Json.parseError("""{"ok":false,"error":"throttled","retryAfter":12}""")
        assertEquals(12, e.retryAfterSeconds)
    }

    @Test fun parsesErrorEnvelope() {
        val e = Json.parseError("""{"ok":false,"error":"throttled","retryAfterSeconds":60}""")
        assertEquals("throttled", e.error)
        assertEquals(60, e.retryAfterSeconds)
        val bad = Json.parseError("""{"ok":false,"error":"bad-code"}""")
        assertEquals("bad-code", bad.error)
        assertNull(bad.retryAfterSeconds)
        val junk = Json.parseError("not json")
        assertEquals("", junk.error)
        assertNull(junk.retryAfterSeconds)
        val missing = Json.parseError("{}")
        assertEquals("", missing.error)
    }

    @Test fun keyAndErrorTolerateSurroundingUnknownFields() {
        val r = Json.parsePairResult("""{"v":2,"ok":true,"key":"abc","issued":"2026-12-26T00:00:00Z"}""")
        assertTrue(r.ok)
        assertEquals("abc", r.key)
        assertEquals("pair", Json.parseError("""{"ok":false,"error":"pair","retryAfterSeconds":null}""").error)
    }
}
