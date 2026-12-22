package app.ocphonelink

import app.ocphonelink.data.BeaconError
import app.ocphonelink.data.CookieRotation
import app.ocphonelink.data.Fingerprint
import app.ocphonelink.data.Json
import app.ocphonelink.data.PairRequest
import app.ocphonelink.data.Pin
import app.ocphonelink.data.PortBlock
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PayloadParseTest {
    @Test fun parsesUdpPublicInfo() {
        val json = """{"v":2,"app":"oc-phone-link","agent":"2.6.0","name":"DESKTOP-TEST","url":"https://192.168.1.50:41340","agentUrl":"https://192.168.1.50:41338","port":28894,"hosts":["192.168.1.50"],"fingerprint":"1bab8740dc9c7364ac37016d778f39ad56894d0836a14ccf7b8cf82ffa089af6","ts":1760000000000}"""
        val info = Json.parseInfo(json)
        assertEquals(2, info.v)
        assertEquals("oc-phone-link", info.app)
        assertEquals("2.6.0", info.agent)
        assertEquals("DESKTOP-TEST", info.name)
        assertEquals("https://192.168.1.50:41340", info.url)
        assertEquals("https://192.168.1.50:41338", info.agentUrl)
        assertEquals(28894, info.port) // upstream OpenCode port, not a beacon port
        assertEquals(listOf("192.168.1.50"), info.hosts)
        assertEquals(64, info.fingerprint.length)
        assertEquals(1760000000000L, info.ts)
    }

    @Test fun parsesPairingInfo() {
        val json = """{"v":2,"app":"oc-phone-link","agent":"2.6.0","name":"PC","url":"https://10.0.0.5:41340","agentUrl":"https://10.0.0.5:41338","port":28894,"hosts":["10.0.0.5"],"fingerprint":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","ts":1,"urls":["https://10.0.0.5:41340"],"agentUrls":["https://10.0.0.5:41338"],"httpsPort":41338,"proxyPort":41340,"pinRequired":true}"""
        val pairing = Json.parsePairingInfo(json)
        assertTrue(pairing.pinRequired)
        assertEquals(41338, pairing.httpsPort)
        assertEquals(41340, pairing.proxyPort)
        assertEquals("https://10.0.0.5:41340", pairing.proxyBase())
        assertEquals("https://10.0.0.5:41338", pairing.agentBase())
    }

    @Test fun pinRequiredFalseWhenPinSet() {
        val pairing = Json.parsePairingInfo("""{"pinRequired":false,"httpsPort":41338,"proxyPort":41340}""")
        assertFalse(pairing.pinRequired)
    }

    @Test fun proxyBaseFallsBackToUrlThenLoopback() {
        val noUrls = Json.parsePairingInfo("""{"url":"https://h:41340","proxyPort":41340}""")
        assertEquals("https://h:41340", noUrls.proxyBase())
        val bare = Json.parsePairingInfo("""{"proxyPort":41340}""")
        assertEquals("https://127.0.0.1:41340", bare.proxyBase())
    }
}

class FingerprintTest {
    @Test fun sha256HexKnownVector() {
        // SHA-256("") = e3b0c442...
        assertEquals(
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            Fingerprint.sha256Hex(ByteArray(0))
        )
        assertEquals(64, Fingerprint.sha256Hex(byteArrayOf(1, 2, 3)).length)
    }

    @Test fun shortCodeGroupsByFour() {
        val fp = "1bab8740dc9c7364ac37016d778f39ad56894d0836a14ccf7b8cf82ffa089af6"
        assertEquals("1bab 8740 dc9c 7364", Fingerprint.shortCode(fp))
        assertEquals("1bab 8740 dc9c 7364", Fingerprint.shortCode(fp.uppercase()))
    }

    @Test fun pemStrippingParity() {
        val der = byteArrayOf(0x30, 0x03, 0x02, 0x01, 0x05)
        val b64 = java.util.Base64.getEncoder().encodeToString(der)
        val pem = "-----BEGIN CERTIFICATE-----\n$b64\n-----END CERTIFICATE-----"
        assertTrue(Fingerprint.pemToDer(pem).contentEquals(der))
        val withSpaces = "-----BEGIN CERTIFICATE----- $b64 -----END CERTIFICATE-----"
        assertTrue(Fingerprint.pemToDer(withSpaces).contentEquals(der))
    }

    @Test fun validity() {
        assertTrue(Fingerprint.isValid("a".repeat(64)))
        assertFalse(Fingerprint.isValid("A".repeat(64)))
        assertFalse(Fingerprint.isValid("abc"))
        assertFalse(Fingerprint.isValid(""))
    }
}

class PinTest {
    @Test fun acceptsExactlyFourDigits() {
        assertTrue(Pin.isValid("4821"))
        assertTrue(Pin.isValid("0000"))
    }

    @Test fun rejectsMalformed() {
        for (bad in listOf("", "123", "12345", "12345678", "12a4", " 4821", "4821 ", "４８２１")) {
            assertFalse("should reject '$bad'", Pin.isValid(bad))
        }
    }
}

class PairRequestTest {
    @Test fun shapesBody() {
        val body = PairRequest.body("4821", "phone-a", "Pixel 9")
        assertTrue(body.contains("\"pin\":\"4821\""))
        assertTrue(body.contains("\"device\":\"phone-a\""))
        assertTrue(body.contains("\"name\":\"Pixel 9\""))
    }

    @Test fun truncatesDeviceAndNameAt128() {
        val body = PairRequest.body("4821", "d".repeat(200), "n".repeat(200))
        val result = Json.parsePairResult("""{"ok":true,"key":"abc"}""")
        assertTrue(result.ok)
        // Extracted device value length check via regex-free parse of our own body:
        assertTrue(body.length < 400)
        assertFalse(body.contains("\"device\":\"" + "d".repeat(129)))
    }

    @Test fun escapesQuotes() {
        val body = PairRequest.body("4821", "a\"b", "c\\d")
        assertTrue(body.contains("a\\\"b"))
        assertTrue(body.contains("c\\\\d"))
    }
}

class PortBlockTest {
    @Test fun defaults() {
        assertEquals(41337, PortBlock.udpPort())
        assertEquals(41338, PortBlock.httpsPort())
        assertEquals(41340, PortBlock.proxyPort())
    }

    @Test fun shiftedBase() {
        assertEquals(42000, PortBlock.udpPort(42000))
        assertEquals(42001, PortBlock.httpsPort(42000))
        assertEquals(42003, PortBlock.proxyPort(42000))
        assertEquals(42000, PortBlock.baseFromHttpsPort(42001))
        assertEquals(0, PortBlock.baseFromHttpsPort(41338))
    }
}

class CookieRotationTest {
    @Test fun extractsKey() {
        val header = "ocpl_key=abcdef0123456789; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=15552000"
        assertEquals("abcdef0123456789", CookieRotation.ocplKeyFromSetCookie(header))
    }

    @Test fun nullWhenAbsent() {
        assertNull(CookieRotation.ocplKeyFromSetCookie(null))
        assertNull(CookieRotation.ocplKeyFromSetCookie(""))
        assertNull(CookieRotation.ocplKeyFromSetCookie("other=1; Path=/"))
    }

    @Test fun replacesOnlyWhenDifferent() {
        val same = "ocpl_key=currentkey; Path=/"
        assertEquals("currentkey", CookieRotation.rotatedKey("currentkey", same))
        val diff = "ocpl_key=newkey; Path=/"
        assertEquals("newkey", CookieRotation.rotatedKey("currentkey", diff))
        assertEquals("currentkey", CookieRotation.rotatedKey("currentkey", null))
    }
}

class ErrorEnvelopeTest {
    @Test fun parsesThrottled() {
        val env = Json.parseError("""{"ok":false,"error":"throttled","retryAfter":900}""")
        assertEquals("throttled", env.error)
        assertEquals(900, env.retryAfterSeconds)
        assertEquals(BeaconError.THROTTLED, BeaconError.fromCode(env.error))
    }

    @Test fun parsesHasPin() {
        val res = Json.parsePairResult("""{"ok":true,"hasPin":true}""")
        assertEquals(true, res.hasPin)
        val res2 = Json.parsePairResult("""{"ok":true,"hasPin":false}""")
        assertEquals(false, res2.hasPin)
    }

    @Test fun mapsCodes() {
        assertEquals(BeaconError.BAD_PIN, BeaconError.fromCode("bad-pin"))
        assertEquals(BeaconError.PIN_INVALID, BeaconError.fromCode("pin-invalid"))
        assertEquals(BeaconError.LOCAL_ONLY, BeaconError.fromCode("local-only"))
        assertEquals(BeaconError.PIN_EXISTS, BeaconError.fromCode("pin-exists"))
        assertEquals(BeaconError.NO_PIN, BeaconError.fromCode("no-pin"))
        assertEquals(BeaconError.UPSTREAM, BeaconError.fromCode("upstream"))
        assertEquals(BeaconError.SETUP, BeaconError.fromCode("setup"))
        assertEquals(BeaconError.PIN_REQUIRED, BeaconError.fromCode("pin"))
        assertEquals(BeaconError.UNKNOWN, BeaconError.fromCode("whatever"))
        assertEquals(BeaconError.UNKNOWN, BeaconError.fromCode(null))
        assertEquals(BeaconError.UNKNOWN, BeaconError.fromCode(""))
    }

    @Test fun everyErrorNamesNextAction() {
        for (e in BeaconError.entries) {
            if (e == BeaconError.UNKNOWN) continue
            assertTrue("${e.code} missing guidance", e.nextAction.length > 10)
        }
    }
}
