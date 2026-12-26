package app.ocphonelink

import app.ocphonelink.data.BeaconError
import app.ocphonelink.data.PortBlock
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BeaconErrorTest {
    @Test fun mapsKnownCodes() {
        assertEquals(BeaconError.BAD_CODE, BeaconError.fromCode("bad-code"))
        assertEquals(BeaconError.THROTTLED, BeaconError.fromCode("throttled"))
        assertEquals(BeaconError.SAVE_FAILED, BeaconError.fromCode("save-failed"))
        assertEquals(BeaconError.PAIR_REQUIRED, BeaconError.fromCode("pair"))
    }

    @Test fun emptyNullAndUnknownMapToUnknown() {
        assertEquals(BeaconError.UNKNOWN, BeaconError.fromCode(null))
        assertEquals(BeaconError.UNKNOWN, BeaconError.fromCode(""))
        assertEquals(BeaconError.UNKNOWN, BeaconError.fromCode("something-new"))
        assertEquals(BeaconError.UNKNOWN, BeaconError.fromCode("BAD-CODE"))
        assertEquals(BeaconError.UNKNOWN, BeaconError.fromCode(" pair"))
    }

    @Test fun legacyPinCodesAreNotRecognised() {
        for (code in listOf("bad-pin", "pin-required", "pin-locked", "pin", "locked", "bad-pair-code")) {
            assertEquals("legacy code $code must map to UNKNOWN", BeaconError.UNKNOWN, BeaconError.fromCode(code))
        }
        for (e in BeaconError.entries) {
            assertFalse(e.code.contains("pin"))
            assertFalse(e.name.lowercase().contains("pin"))
        }
    }

    @Test fun codesAndNextActionsAreWellFormed() {
        assertEquals("bad-code", BeaconError.BAD_CODE.code)
        assertEquals("throttled", BeaconError.THROTTLED.code)
        assertEquals("save-failed", BeaconError.SAVE_FAILED.code)
        assertEquals("pair", BeaconError.PAIR_REQUIRED.code)
        assertEquals("", BeaconError.UNKNOWN.code)
        assertEquals(5, BeaconError.entries.size)
        for (e in BeaconError.entries) {
            assertNotNull(e.nextAction)
            assertTrue("nextAction for " + e.name + " must be non-blank", e.nextAction.isNotBlank())
        }
        assertTrue(BeaconError.BAD_CODE.nextAction.contains("6-digit"))
        assertTrue(BeaconError.PAIR_REQUIRED.nextAction.contains("re-pair", ignoreCase = true))
        assertFalse(BeaconError.PAIR_REQUIRED.nextAction.lowercase().contains("pin"))
    }
}

class PortBlockTest {
    @Test fun defaultPortsAreUnchanged() {
        assertEquals(41337, PortBlock.DEFAULT_UDP_PORT)
        assertEquals(41338, PortBlock.DEFAULT_HTTPS_PORT)
        assertEquals(41339, PortBlock.DEFAULT_LOOPBACK_PORT)
        assertEquals(41340, PortBlock.DEFAULT_PROXY_PORT)
        assertEquals(41341, PortBlock.DEFAULT_TUNNEL_PORT)
        assertEquals(41337, PortBlock.udpPort(0))
        assertEquals(41338, PortBlock.httpsPort(0))
        assertEquals(41340, PortBlock.proxyPort(0))
    }

    @Test fun defaultBaseArgIsZero() {
        assertEquals(41337, PortBlock.udpPort())
        assertEquals(41338, PortBlock.httpsPort())
        assertEquals(41340, PortBlock.proxyPort())
    }

    @Test fun baseShiftsPortsByUdpOffset() {
        assertEquals(1000, PortBlock.udpPort(1000))
        assertEquals(1001, PortBlock.httpsPort(1000))
        assertEquals(1003, PortBlock.proxyPort(1000))
        assertEquals(1002, PortBlock.shifted(41339, 1000))
        assertEquals(41337, PortBlock.shifted(PortBlock.DEFAULT_UDP_PORT, 0))
        assertEquals(41340, PortBlock.shifted(PortBlock.DEFAULT_PROXY_PORT, 0))
    }

    @Test fun baseFromHttpsPortInverts() {
        assertEquals(0, PortBlock.baseFromHttpsPort(0))
        assertEquals(0, PortBlock.baseFromHttpsPort(41338))
        assertEquals(1000, PortBlock.baseFromHttpsPort(PortBlock.httpsPort(1000)))
        assertEquals(777, PortBlock.baseFromHttpsPort(PortBlock.httpsPort(777)))
    }
}
