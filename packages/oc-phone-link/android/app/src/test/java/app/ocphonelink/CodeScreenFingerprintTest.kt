package app.ocphonelink

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CodeScreenFingerprintTest {
    private val code: String get() = TestSources.codeScreen()

    @Test fun codeScreenShowsShortFingerprintOfPairingInfo() {
        val src = code
        assertTrue(
            "CodeScreen must render the phone's short fingerprint from the pairing info",
            src.contains("Fingerprint.shortCode(info.fingerprint)"),
        )
        assertEquals("short code rendered exactly once", 1, Regex("Fingerprint\\.shortCode\\(").findAll(src).count())
        val callAt = src.indexOf("Fingerprint.shortCode(info.fingerprint)")
        val labelAt = src.lastIndexOf("Short fingerprint", callAt)
        assertTrue("short code needs a label", labelAt >= 0)
        assertTrue("label must sit next to the code", callAt - labelAt < 120)
    }

    @Test fun codeScreenTellsUserToCompareWithPcPanelOrTray() {
        val src = code
        val compareAt = src.indexOf("Compare")
        assertTrue("comparison wording missing", compareAt >= 0)
        val sentence = src.substring(compareAt).substringBefore("\n")
        assertTrue("must name the PC panel", sentence.contains("PC panel"))
        assertTrue("must name the tray", sentence.contains("tray"))
        assertTrue("must name where the short code lives", sentence.contains("Pairing section"))
    }

    @Test fun shortFingerprintHidesWhenFingerprintIsInvalid() {
        val src = code
        val guardAt = src.indexOf("if (Fingerprint.isValid(info.fingerprint))")
        assertTrue("guard on the short fingerprint render missing", guardAt >= 0)
        val callAt = src.indexOf("Fingerprint.shortCode(info.fingerprint)")
        assertTrue("render must sit inside the guard", callAt > guardAt)
        val between = src.substring(guardAt, callAt)
        assertEquals("render must be inside the guard block", 1, Regex("\\{").findAll(between).count())
        assertTrue("no unguarded empty code pass-through", !src.contains("Fingerprint.shortCode(\"\")"))
    }
}
