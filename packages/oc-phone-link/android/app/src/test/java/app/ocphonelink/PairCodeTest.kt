package app.ocphonelink

import app.ocphonelink.data.PairCode
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PairCodeTest {
    @Test fun acceptsExactlySixDigits() {
        assertTrue(PairCode.isValid("000000"))
        assertTrue(PairCode.isValid("123456"))
        assertTrue(PairCode.isValid("999999"))
    }

    @Test fun rejectsWrongLength() {
        assertFalse(PairCode.isValid(""))
        assertFalse(PairCode.isValid("1"))
        assertFalse(PairCode.isValid("12345"))
        assertFalse(PairCode.isValid("1234567"))
        assertFalse(PairCode.isValid("1234567890"))
    }

    @Test fun rejectsNonDigits() {
        assertFalse(PairCode.isValid("12345a"))
        assertFalse(PairCode.isValid(" 123456"))
        assertFalse(PairCode.isValid("123456 "))
        assertFalse(PairCode.isValid("12-456"))
        assertFalse(PairCode.isValid("123 456"))
        assertFalse(PairCode.isValid("12345٦"))
        assertFalse(PairCode.isValid("12345\n"))
        assertFalse(PairCode.isValid("abcdef"))
    }
}
