package app.ocphonelink

import app.ocphonelink.data.ManualAddress
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ManualAddressTest {
    @Test fun bareHostGetsDefaultHttpsPort() {
        assertEquals("https://192.168.1.50:41338/info?pair=1", ManualAddress.toInfoUrl("192.168.1.50"))
        assertEquals("https://my-pc:41338/info?pair=1", ManualAddress.toInfoUrl("my-pc"))
        assertEquals("https://my-pc.local:41338/info?pair=1", ManualAddress.toInfoUrl("my-pc.local"))
    }

    @Test fun hostWithPortKeepsPort() {
        assertEquals("https://192.168.1.50:41400/info?pair=1", ManualAddress.toInfoUrl("192.168.1.50:41400"))
        assertEquals("https://192.168.1.50:1/info?pair=1", ManualAddress.toInfoUrl("192.168.1.50:1"))
        assertEquals("https://192.168.1.50:65535/info?pair=1", ManualAddress.toInfoUrl("192.168.1.50:65535"))
    }

    @Test fun fullInfoUrlsAreNormalized() {
        assertEquals("https://192.168.1.50:41338/info?pair=1", ManualAddress.toInfoUrl("https://192.168.1.50:41338/info?pair=1"))
        assertEquals("https://192.168.1.50:41338/info?pair=1", ManualAddress.toInfoUrl("https://192.168.1.50"))
        assertEquals("https://192.168.1.50:41338/info?pair=1", ManualAddress.toInfoUrl("192.168.1.50/info?pair=1"))
        assertEquals("https://192.168.1.50:41400/info?pair=1", ManualAddress.toInfoUrl("https://192.168.1.50:41400/info?pair=1"))
        assertEquals("https://192.168.1.50:41338/info?pair=1", ManualAddress.toInfoUrl("https://192.168.1.50/"))
        assertEquals("https://192.168.1.50:41338/info?pair=1", ManualAddress.toInfoUrl("HTTPS://192.168.1.50"))
    }

    @Test fun httpIsUpgradedToHttps() {
        assertEquals("https://192.168.1.50:41338/info?pair=1", ManualAddress.toInfoUrl("http://192.168.1.50"))
        assertEquals("https://192.168.1.50:41338/info?pair=1", ManualAddress.toInfoUrl("HTTP://192.168.1.50:41338/info?pair=1"))
    }

    @Test fun trimsSurroundingWhitespace() {
        assertEquals("https://192.168.1.50:41338/info?pair=1", ManualAddress.toInfoUrl("  192.168.1.50  "))
        assertEquals("https://192.168.1.50:41400/info?pair=1", ManualAddress.toInfoUrl("\t192.168.1.50:41400\n"))
    }

    @Test fun rejectsBlankAndInnerWhitespace() {
        assertNull(ManualAddress.toInfoUrl(""))
        assertNull(ManualAddress.toInfoUrl("   "))
        assertNull(ManualAddress.toInfoUrl("192.168.1 50"))
        assertNull(ManualAddress.toInfoUrl("my pc"))
        assertNull(ManualAddress.toInfoUrl("host :41338"))
        assertNull(ManualAddress.toInfoUrl("host: 41338"))
    }

    @Test fun rejectsMissingHostOrBadPort() {
        assertNull(ManualAddress.toInfoUrl(":41338"))
        assertNull(ManualAddress.toInfoUrl("host:"))
        assertNull(ManualAddress.toInfoUrl("host:abc"))
        assertNull(ManualAddress.toInfoUrl("host:0"))
        assertNull(ManualAddress.toInfoUrl("host:65536"))
        assertNull(ManualAddress.toInfoUrl("host:99999"))
        assertNull(ManualAddress.toInfoUrl("host:-1"))
        assertNull(ManualAddress.toInfoUrl("host:41338:1"))
        assertNull(ManualAddress.toInfoUrl("host:41338?x=1"))
    }

    @Test fun rejectsOtherSchemesAndJunk() {
        assertNull(ManualAddress.toInfoUrl("https://"))
        assertNull(ManualAddress.toInfoUrl("https://:41338"))
        assertNull(ManualAddress.toInfoUrl("ftp://192.168.1.50"))
        assertNull(ManualAddress.toInfoUrl("ws://192.168.1.50"))
        assertNull(ManualAddress.toInfoUrl("javascript:alert(1)"))
        assertNull(ManualAddress.toInfoUrl("user@192.168.1.50"))
        assertNull(ManualAddress.toInfoUrl("192.168.1.50/other"))
        assertNull(ManualAddress.toInfoUrl("https://192.168.1.50/other"))
        assertNull(ManualAddress.toInfoUrl("192.168.1.50?x=1"))
        assertNull(ManualAddress.toInfoUrl("192.168.1.50#frag"))
        assertNull(ManualAddress.toInfoUrl(".host"))
        assertNull(ManualAddress.toInfoUrl("host."))
        assertNull(ManualAddress.toInfoUrl("-host"))
        assertNull(ManualAddress.toInfoUrl("host-"))
        assertNull(ManualAddress.toInfoUrl("host..local"))
    }

    @Test fun neverReturnsUrlWithoutInfoPairQuery() {
        val inputs = listOf(
            "192.168.1.50", "192.168.1.50:41400", "https://192.168.1.50", "http://192.168.1.50",
            "192.168.1.50/info?pair=1", "host", "host:1234", "https://host/", "host/info"
        )
        for (i in inputs) {
            val url = ManualAddress.toInfoUrl(i)
            assertTrue("expected accepted: $i", url != null)
            assertTrue("must end with /info?pair=1: $url", url!!.endsWith("/info?pair=1"))
            assertTrue("must be https: $url", url.startsWith("https://"))
        }
    }
}
