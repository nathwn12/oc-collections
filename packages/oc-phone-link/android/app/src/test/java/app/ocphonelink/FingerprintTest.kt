package app.ocphonelink

import app.ocphonelink.data.Fingerprint
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FingerprintTest {
    private val abcFp = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    private val emptyFp = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

    @Test fun sha256HexMatchesKnownVectors() {
        assertEquals(abcFp, Fingerprint.sha256Hex("abc".toByteArray()))
        assertEquals(emptyFp, Fingerprint.sha256Hex(ByteArray(0)))
    }

    @Test fun sha256HexIsLowercase64Hex() {
        val fp = Fingerprint.sha256Hex(ByteArray(1024) { (it % 251).toByte() })
        assertEquals(64, fp.length)
        assertTrue(fp.all { it in '0'..'9' || it in 'a'..'f' })
        assertTrue(Fingerprint.isValid(fp))
    }

    @Test fun pemToDerStripsArmorAndWhitespace() {
        val der = "hello-cert-der-bytes".toByteArray()
        val b64 = java.util.Base64.getEncoder().encodeToString(der)
        val pem = "-----BEGIN CERTIFICATE-----\n" + b64.chunked(8).joinToString("\n") + "\n-----END CERTIFICATE-----\n"
        assertArrayEquals(der, Fingerprint.pemToDer(pem))
    }

    @Test fun isValidRequires64LowercaseHex() {
        assertTrue(Fingerprint.isValid(abcFp))
        assertTrue(Fingerprint.isValid("0".repeat(64)))
        assertFalse(Fingerprint.isValid(abcFp.uppercase()))
        assertFalse(Fingerprint.isValid(abcFp.dropLast(1)))
        assertFalse(Fingerprint.isValid(abcFp + "0"))
        assertFalse(Fingerprint.isValid("g" + abcFp.drop(1)))
        assertFalse(Fingerprint.isValid(""))
        assertFalse(Fingerprint.isValid(" " + abcFp.drop(1)))
    }

    @Test fun shortCodeGroupsFirst16Chars() {
        assertEquals("ba78 16bf 8f01 cfea", Fingerprint.shortCode(abcFp))
        assertEquals("ba78 16bf 8f01 cfea", Fingerprint.shortCode(abcFp.uppercase()))
        assertEquals("dead beef", Fingerprint.shortCode("deadbeef"))
        assertEquals("", Fingerprint.shortCode(""))
    }

    @Test fun matchesPinnedTrueOnlyForValidMatchingPin() {
        assertTrue(Fingerprint.matchesPinned(abcFp, abcFp))
        assertTrue(Fingerprint.matchesPinned(abcFp.uppercase(), abcFp))
        assertTrue(Fingerprint.matchesPinned(abcFp, "BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD".lowercase()))
    }

    @Test fun matchesPinnedRejectsMismatch() {
        val other = "0".repeat(64)
        assertFalse(Fingerprint.matchesPinned(abcFp, other))
        assertFalse(Fingerprint.matchesPinned(other, abcFp))
        assertFalse(Fingerprint.matchesPinned(abcFp, abcFp.dropLast(1) + "e"))
    }

    @Test fun matchesPinnedRejectsNullOrEmpty() {
        assertFalse(Fingerprint.matchesPinned(null, abcFp))
        assertFalse(Fingerprint.matchesPinned(abcFp, null))
        assertFalse(Fingerprint.matchesPinned(null, null))
        assertFalse(Fingerprint.matchesPinned("", abcFp))
        assertFalse(Fingerprint.matchesPinned(abcFp, ""))
        assertFalse(Fingerprint.matchesPinned("", ""))
    }

    @Test fun matchesPinnedRejectsInvalidPresented() {
        assertFalse(Fingerprint.matchesPinned(abcFp, abcFp.uppercase()))
        assertFalse(Fingerprint.matchesPinned(abcFp, "abc"))
        assertFalse(Fingerprint.matchesPinned("abc", "abc"))
        assertFalse(Fingerprint.matchesPinned("not-a-fingerprint", "not-a-fingerprint"))
        assertFalse(Fingerprint.matchesPinned(abcFp, " " + abcFp.drop(1)))
        assertFalse(Fingerprint.matchesPinned(abcFp, abcFp + "0"))
    }
}
