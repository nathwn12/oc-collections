package app.ocphonelink

import app.ocphonelink.data.Json
import app.ocphonelink.data.PairRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PairRequestTest {
    @Test fun emitsCodeDeviceName() {
        assertEquals(
            "{\"code\":\"123456\",\"device\":\"Pixel 9\",\"name\":\"pixel\"}",
            PairRequest.body("123456", "Pixel 9", "pixel"),
        )
    }

    @Test fun usesCodeKeyAndNeverPin() {
        val body = PairRequest.body("654321", "Pixel 9", "pixel")
        assertTrue(body.contains("\"code\":\"654321\""))
        assertFalse(body.contains("\"pin\""))
        assertFalse(body.lowercase().contains("pin"))
        assertTrue(body.startsWith("{\"code\""))
    }

    @Test fun omitsBlankDeviceAndName() {
        assertEquals("{\"code\":\"123456\"}", PairRequest.body("123456", "", ""))
        assertEquals("{\"code\":\"123456\"}", PairRequest.body("123456", "   ", "\t"))
        assertEquals(
            "{\"code\":\"123456\",\"device\":\"Pixel\"}",
            PairRequest.body("123456", "Pixel", ""),
        )
        assertEquals(
            "{\"code\":\"123456\",\"name\":\"pixel\"}",
            PairRequest.body("123456", "", "pixel"),
        )
    }

    @Test fun escapesQuotesBackslashesAndControls() {
        val body = PairRequest.body("123456", "Pi\"xel\\9", "my\nphone\t\u0001")
        assertEquals(
            "{\"code\":\"123456\",\"device\":\"Pi\\\"xel\\\\9\",\"name\":\"my\\nphone\\t\\u0001\"}",
            body,
        )
    }

    @Test fun truncatesDeviceAndNameTo128Chars() {
        val longDevice = "d".repeat(200)
        val longName = "n".repeat(300)
        val body = PairRequest.body("123456", longDevice, longName)
        assertTrue(body.contains("\"device\":\"" + "d".repeat(128) + "\""))
        assertTrue(body.contains("\"name\":\"" + "n".repeat(128) + "\""))
        assertFalse(body.contains("d".repeat(129)))
        assertFalse(body.contains("n".repeat(129)))
        assertEquals(128, Regex("\"device\":\"([^\"]*)\"").find(body)!!.groupValues[1].length)
        assertEquals(128, Regex("\"name\":\"([^\"]*)\"").find(body)!!.groupValues[1].length)
    }

    @Test fun truncationCountsRawCharsBeforeEscaping() {
        val device = "\"".repeat(130)
        val body = PairRequest.body("123456", device, "")
        val parsed = Regex("\"device\":\"((?:\\\\.|[^\"\\\\])*)\"").find(body)
        assertTrue(parsed != null)
        assertEquals("\"".repeat(128), parsed!!.groupValues[1].replace("\\\"", "\""))
    }

    @Test fun escapeRoundTripsThroughParser() {
        val original = "a\"b\\c\nd\te\u0002"
        val escaped = Json.escape(original)
        assertFalse(escaped.contains("\n"))
        assertFalse(escaped.contains("\t"))
        assertTrue(escaped.contains("\\u0002"))
        val json = "{\"ok\":false,\"error\":\"$escaped\"}"
        assertEquals(original, Json.parseError(json).error)
    }
}
