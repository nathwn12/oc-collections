package app.ocphonelink.data

import java.security.MessageDigest

/**
 * Pure protocol logic for the oc-phone-link beacon (beacon.mjs).
 * No Android imports here so JVM unit tests cover this file directly.
 * JSON handling is deliberately minimal: beacon payloads are flat
 * (strings/ints/bools/arrays of strings) and this avoids a JSON
 * dependency on the unit-test classpath.
 */

data class InfoPayload(
    val v: Int = 0,
    val app: String = "",
    val agent: String = "",
    val name: String = "",
    val url: String = "",
    val agentUrl: String = "",
    /** Upstream OpenCode server port (NOT a beacon port). */
    val port: Int = 0,
    val hosts: List<String> = emptyList(),
    val fingerprint: String = "",
    val ts: Long = 0L,
) {
    /** Proxy base URL: urls[0] when present (pairing payload), else url. */
    fun proxyBase(pairing: PairingInfo? = null): String {
        val fromPairing = pairing?.urls?.firstOrNull()
        return if (!fromPairing.isNullOrEmpty()) fromPairing else url
    }
}

data class PairingInfo(
    val info: InfoPayload,
    val urls: List<String> = emptyList(),
    val agentUrls: List<String> = emptyList(),
    val httpsPort: Int = 0,
    val proxyPort: Int = 0,
    val pinRequired: Boolean = true,
) {
    fun proxyBase(): String =
        urls.firstOrNull()?.takeIf { it.isNotEmpty() }
            ?: info.url.takeIf { it.isNotEmpty() }
            ?: "https://127.0.0.1:${if (proxyPort != 0) proxyPort else PortBlock.DEFAULT_PROXY_PORT}"

    fun agentBase(): String =
        agentUrls.firstOrNull()?.takeIf { it.isNotEmpty() }
            ?: info.agentUrl.takeIf { it.isNotEmpty() }
            ?: "https://127.0.0.1:${if (httpsPort != 0) httpsPort else PortBlock.DEFAULT_HTTPS_PORT}"
}

object Json {
    // internal (not private) so Sessions.kt parsers reuse the same extractors.
    internal fun stringField(json: String, key: String): String? {
        val m = Regex("\"" + Regex.escape(key) + "\"\\s*:\\s*\"((?:\\\\.|[^\"\\\\])*)\"").find(json)
            ?: return null
        return unescape(m.groupValues[1])
    }

    internal fun intField(json: String, key: String): Int? =
        Regex("\"" + Regex.escape(key) + "\"\\s*:\\s*(-?\\d+)").find(json)?.groupValues?.get(1)?.toIntOrNull()

    internal fun longField(json: String, key: String): Long? =
        Regex("\"" + Regex.escape(key) + "\"\\s*:\\s*(-?\\d+)").find(json)?.groupValues?.get(1)?.toLongOrNull()

    internal fun boolField(json: String, key: String): Boolean? =
        Regex("\"" + Regex.escape(key) + "\"\\s*:\\s*(true|false)").find(json)?.groupValues?.get(1)?.toBoolean()

    private fun stringArrayField(json: String, key: String): List<String> {
        val m = Regex("\"" + Regex.escape(key) + "\"\\s*:\\s*\\[([^\\]]*)\\]").find(json) ?: return emptyList()
        val inner = m.groupValues[1].trim()
        if (inner.isEmpty()) return emptyList()
        return Regex("\"((?:\\\\.|[^\"\\\\])*)\"").findAll(inner).map { unescape(it.groupValues[1]) }.toList()
    }

    private fun unescape(s: String): String {
        val sb = StringBuilder(s.length)
        var i = 0
        while (i < s.length) {
            val c = s[i]
            if (c == '\\' && i + 1 < s.length) {
                when (s[i + 1]) {
                    'n' -> sb.append('\n')
                    'r' -> sb.append('\r')
                    't' -> sb.append('\t')
                    'u' -> {
                        if (i + 5 < s.length) {
                            sb.append(s.substring(i + 2, i + 6).toIntOrNull(16)?.toChar() ?: '?')
                            i += 4
                        } else sb.append('?')
                    }
                    else -> sb.append(s[i + 1])
                }
                i += 2
            } else {
                sb.append(c)
                i++
            }
        }
        return sb.toString()
    }

    fun escape(s: String): String {
        val sb = StringBuilder(s.length)
        for (c in s) {
            when (c) {
                '"' -> sb.append("\\\"")
                '\\' -> sb.append("\\\\")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                else -> if (c.code < 0x20) sb.append(String.format("\\u%04x", c.code)) else sb.append(c)
            }
        }
        return sb.toString()
    }

    fun parseInfo(json: String): InfoPayload = InfoPayload(
        v = intField(json, "v") ?: 0,
        app = stringField(json, "app") ?: "",
        agent = stringField(json, "agent") ?: "",
        name = stringField(json, "name") ?: "",
        url = stringField(json, "url") ?: "",
        agentUrl = stringField(json, "agentUrl") ?: "",
        port = intField(json, "port") ?: 0,
        hosts = stringArrayField(json, "hosts"),
        fingerprint = stringField(json, "fingerprint") ?: "",
        ts = longField(json, "ts") ?: 0L,
    )

    fun parsePairingInfo(json: String): PairingInfo {
        val urls = stringArrayField(json, "urls")
        val agentUrls = stringArrayField(json, "agentUrls")
        val httpsPort = intField(json, "httpsPort") ?: 0
        val proxyPort = intField(json, "proxyPort") ?: 0
        return PairingInfo(
            info = parseInfo(json),
            urls = urls,
            agentUrls = agentUrls,
            httpsPort = httpsPort,
            proxyPort = proxyPort,
            pinRequired = boolField(json, "pinRequired") ?: true,
        )
    }

    /** Error envelope: {ok:false,error:"<code>",retryAfter?:<sec>} */
    fun parseError(json: String): ErrorEnvelope = ErrorEnvelope(
        error = stringField(json, "error") ?: "",
        retryAfterSeconds = intField(json, "retryAfter"),
        hasPin = boolField(json, "hasPin"),
    )

    fun parsePairResult(json: String): PairResult = PairResult(
        ok = boolField(json, "ok") ?: false,
        key = stringField(json, "key"),
        error = stringField(json, "error"),
        retryAfterSeconds = intField(json, "retryAfter"),
        hasPin = boolField(json, "hasPin"),
    )
}

data class ErrorEnvelope(
    val error: String = "",
    val retryAfterSeconds: Int? = null,
    val hasPin: Boolean? = null,
)

data class PairResult(
    val ok: Boolean,
    val key: String? = null,
    val error: String? = null,
    val retryAfterSeconds: Int? = null,
    val hasPin: Boolean? = null,
)

/** Beacon port block: p_(n) = base + (n - 41337) when OC_PHONE_LINK_PORT_BASE is set. */
object PortBlock {
    const val DEFAULT_UDP_PORT = 41337
    const val DEFAULT_HTTPS_PORT = 41338
    const val DEFAULT_LOOPBACK_PORT = 41339
    const val DEFAULT_PROXY_PORT = 41340
    const val DEFAULT_TUNNEL_PORT = 41341

    /** UDP probe destination from a shifted base (0 = default block). */
    fun udpPort(base: Int = 0): Int = shifted(DEFAULT_UDP_PORT, base)
    fun httpsPort(base: Int = 0): Int = shifted(DEFAULT_HTTPS_PORT, base)
    fun proxyPort(base: Int = 0): Int = shifted(DEFAULT_PROXY_PORT, base)
    fun shifted(n: Int, base: Int): Int = if (base != 0) base + (n - DEFAULT_UDP_PORT) else n

    /** Derive the block base from a known /info httpsPort value. */
    fun baseFromHttpsPort(httpsPort: Int): Int =
        if (httpsPort == 0 || httpsPort == DEFAULT_HTTPS_PORT) 0 else httpsPort - (DEFAULT_HTTPS_PORT - DEFAULT_UDP_PORT)
}

object Fingerprint {
    /** SHA-256 of DER bytes, lowercase hex (mirrors beacon fingerprintOf). */
    fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it) }

    /** Strip PEM headers + all whitespace, base64-decode (mirrors beacon fingerprintOf :592-595). */
    fun pemToDer(pem: String): ByteArray {
        val b64 = pem.replace(Regex("-----BEGIN [^-]+-----"), "")
            .replace(Regex("-----END [^-]+-----"), "")
            .replace(Regex("\\s+"), "")
        return java.util.Base64.getMimeDecoder().decode(b64)
    }

    /** Short code shown on the PC panel: first 16 hex chars grouped by 4. */
    fun shortCode(fingerprint: String): String =
        fingerprint.lowercase().take(16).chunked(4).joinToString(" ")

    fun isValid(fingerprint: String): Boolean =
        fingerprint.length == 64 && fingerprint.all { it in '0'..'9' || it in 'a'..'f' }
}

object Pin {
    /** beacon pinPattern = /^\d{4}$/ — always ASCII digits, exactly 4. */
    private val PATTERN = Regex("^[0-9]{4}$")

    fun isValid(pin: String): Boolean = PATTERN.matches(pin)
}

object Health {
    /** Beacon GET /health: {"ok":true,"agent":"...","upstream":"up"|"down","port":N}. */
    private val UPSTREAM = Regex("\"upstream\"\\s*:\\s*\"([^\"]*)\"")

    fun upstreamState(body: String): String = UPSTREAM.find(body)?.groupValues?.get(1) ?: ""
}

object PairRequest {
    /** POST body for /setup and /auth: {pin, device?, name?}; device/name capped at 128 chars. */
    fun body(pin: String, device: String, name: String): String {
        val d = device.take(128)
        val n = name.take(128)
        return buildString {
            append("{\"pin\":\"").append(Json.escape(pin)).append('"')
            if (d.isNotEmpty()) append(",\"device\":\"").append(Json.escape(d)).append('"')
            if (n.isNotEmpty()) append(",\"name\":\"").append(Json.escape(n)).append('"')
            append('}')
        }
    }
}

object CookieRotation {
    /** Extract ocpl_key value from a Set-Cookie header value, or null. */
    fun ocplKeyFromSetCookie(header: String?): String? {
        if (header.isNullOrEmpty()) return null
        for (part in header.split(',')) {
            val trimmed = part.trim()
            if (trimmed.startsWith("ocpl_key=")) {
                val value = trimmed.removePrefix("ocpl_key=").substringBefore(';').trim()
                val decoded = runCatching { java.net.URLDecoder.decode(value, "UTF-8") }.getOrDefault(value)
                return decoded.takeIf { it.isNotEmpty() }
            }
        }
        return null
    }

    fun rotatedKey(current: String, setCookieHeader: String?): String =
        ocplKeyFromSetCookie(setCookieHeader)?.takeIf { it != current } ?: current
}

enum class BeaconError(val code: String, val nextAction: String) {
    BAD_PIN("bad-pin", "Wrong code. Check the 4-digit code shown on the PC panel, then try again."),
    THROTTLED("throttled", "Too many tries. Wait for the countdown to finish, then try again."),
    PIN_INVALID("pin-invalid", "PIN must be exactly 4 digits."),
    LOCAL_ONLY("local-only", "This network looks public. Set the first PIN from the PC panel, then pair with the PIN instead."),
    PIN_EXISTS("pin-exists", "A PIN is already set on this PC. Pair with that PIN instead."),
    NO_PIN("no-pin", "No PIN is set yet. Set one from the PC panel first, then pair."),
    UPSTREAM("upstream", "The PC beacon is up but OpenCode is not answering. Open OpenCode on the PC, then retry."),
    SETUP("setup", "The PC has no PIN yet. Set a 4-digit PIN on the PC panel first."),
    PIN_REQUIRED("pin", "Pairing is needed. Enter the 4-digit code from the PC panel."),
    SAVE_FAILED("save-failed", "The PC could not save pairing. Retry, and check the PC panel for errors."),
    UNKNOWN("", "Something went wrong. Retry; if it keeps happening, re-open the pairing address from the PC panel.");

    companion object {
        fun fromCode(code: String?): BeaconError =
            entries.firstOrNull { it.code == code && code.isNotEmpty() } ?: UNKNOWN
    }
}
