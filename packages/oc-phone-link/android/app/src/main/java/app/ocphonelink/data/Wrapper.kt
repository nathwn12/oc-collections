package app.ocphonelink.data

import java.security.MessageDigest

object PairCode {
    private val PATTERN = Regex("^[0-9]{6}$")

    fun isValid(code: String): Boolean = PATTERN.matches(code)
}

object ManualAddress {
    private const val DEFAULT_PORT = 41338

    fun toInfoUrl(input: String): String? {
        val s = input.trim()
        if (s.isEmpty() || s.any { it.isWhitespace() }) return null
        var rest = s
        val schemeEnd = rest.indexOf("://")
        if (schemeEnd >= 0) {
            val scheme = rest.substring(0, schemeEnd).lowercase()
            if (scheme != "http" && scheme != "https") return null
            rest = rest.substring(schemeEnd + 3)
        }
        val slash = rest.indexOf('/')
        val authority = if (slash >= 0) rest.substring(0, slash) else rest
        val path = if (slash >= 0) rest.substring(slash) else ""
        if (authority.isEmpty()) return null
        if (authority.any { it == '@' || it == '?' || it == '#' }) return null
        var host = authority
        var port = DEFAULT_PORT
        val colon = authority.indexOf(':')
        if (colon >= 0) {
            if (authority.indexOf(':', colon + 1) >= 0) return null
            host = authority.substring(0, colon)
            val portStr = authority.substring(colon + 1)
            if (portStr.isEmpty() || !portStr.all { it.isDigit() }) return null
            port = portStr.toIntOrNull() ?: return null
            if (port !in 1..65535) return null
        }
        if (host.isEmpty()) return null
        if (!host.all { it.isLetterOrDigit() || it == '.' || it == '-' }) return null
        if (host.startsWith(".") || host.endsWith(".") || host.startsWith("-") || host.endsWith("-") || host.contains("..")) return null
        val lowerPath = path.lowercase()
        val allowedPath = path.isEmpty() || path == "/" || lowerPath == "/info" ||
            lowerPath == "/info/" || lowerPath == "/info?pair=1" || lowerPath == "/info/?pair=1"
        if (!allowedPath) return null
        return "https://$host:$port/info?pair=1"
    }
}

data class InfoPayload(
    val v: Int = 0,
    val app: String = "",
    val agent: String = "",
    val name: String = "",
    val url: String = "",
    val agentUrl: String = "",
    val port: Int = 0,
    val hosts: List<String> = emptyList(),
    val fingerprint: String = "",
    val ts: Long = 0L,
)

data class PairingInfo(
    val info: InfoPayload,
    val urls: List<String> = emptyList(),
    val agentUrls: List<String> = emptyList(),
    val httpsPort: Int = 0,
    val proxyPort: Int = 0,
    val pairRequired: Boolean = true,
) {
    fun proxyBase(): String =
        urls.firstOrNull { it.isNotEmpty() }
            ?: info.url.takeIf { it.isNotEmpty() }
            ?: "https://127.0.0.1:${if (proxyPort != 0) proxyPort else PortBlock.DEFAULT_PROXY_PORT}"

    fun agentBase(): String =
        agentUrls.firstOrNull { it.isNotEmpty() }
            ?: info.agentUrl.takeIf { it.isNotEmpty() }
            ?: "https://127.0.0.1:${if (httpsPort != 0) httpsPort else PortBlock.DEFAULT_HTTPS_PORT}"
}

data class ErrorEnvelope(
    val error: String = "",
    val retryAfterSeconds: Int? = null,
)

data class PairResult(
    val ok: Boolean,
    val key: String? = null,
    val error: String? = null,
    val retryAfterSeconds: Int? = null,
)

object Json {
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

    fun parsePairingInfo(json: String): PairingInfo = PairingInfo(
        info = parseInfo(json),
        urls = stringArrayField(json, "urls"),
        agentUrls = stringArrayField(json, "agentUrls"),
        httpsPort = intField(json, "httpsPort") ?: 0,
        proxyPort = intField(json, "proxyPort") ?: 0,
        pairRequired = boolField(json, "pairRequired") ?: true,
    )

    fun parseError(json: String): ErrorEnvelope = ErrorEnvelope(
        error = stringField(json, "error") ?: "",
        retryAfterSeconds = intField(json, "retryAfterSeconds") ?: intField(json, "retryAfter"),
    )

    fun parsePairResult(json: String): PairResult = PairResult(
        ok = boolField(json, "ok") ?: false,
        key = stringField(json, "key"),
        error = stringField(json, "error"),
        retryAfterSeconds = intField(json, "retryAfterSeconds") ?: intField(json, "retryAfter"),
    )
}

object PortBlock {
    const val DEFAULT_UDP_PORT = 41337
    const val DEFAULT_HTTPS_PORT = 41338
    const val DEFAULT_LOOPBACK_PORT = 41339
    const val DEFAULT_PROXY_PORT = 41340
    const val DEFAULT_TUNNEL_PORT = 41341

    fun udpPort(base: Int = 0): Int = shifted(DEFAULT_UDP_PORT, base)
    fun httpsPort(base: Int = 0): Int = shifted(DEFAULT_HTTPS_PORT, base)
    fun proxyPort(base: Int = 0): Int = shifted(DEFAULT_PROXY_PORT, base)
    fun shifted(n: Int, base: Int): Int = if (base != 0) base + (n - DEFAULT_UDP_PORT) else n

    fun baseFromHttpsPort(httpsPort: Int): Int =
        if (httpsPort == 0 || httpsPort == DEFAULT_HTTPS_PORT) 0 else httpsPort - (DEFAULT_HTTPS_PORT - DEFAULT_UDP_PORT)
}

object Fingerprint {
    fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it) }

    fun pemToDer(pem: String): ByteArray {
        val b64 = pem.replace(Regex("-----BEGIN [^-]+-----"), "")
            .replace(Regex("-----END [^-]+-----"), "")
            .replace(Regex("\\s+"), "")
        return java.util.Base64.getMimeDecoder().decode(b64)
    }

    fun shortCode(fp: String): String =
        fp.lowercase().take(16).chunked(4).joinToString(" ")

    fun isValid(fp: String): Boolean =
        fp.length == 64 && fp.all { it in '0'..'9' || it in 'a'..'f' }

    fun matchesPinned(pinned: String?, presented: String?): Boolean {
        if (pinned.isNullOrEmpty() || presented.isNullOrEmpty()) return false
        if (!isValid(presented)) return false
        return presented.equals(pinned, ignoreCase = true)
    }
}

object Health {
    private val UPSTREAM = Regex("\"upstream\"\\s*:\\s*\"([^\"]*)\"")

    fun upstreamState(body: String): String = UPSTREAM.find(body)?.groupValues?.get(1) ?: ""
}

object PairRequest {
    fun body(code: String, device: String, name: String): String {
        val d = device.take(128)
        val n = name.take(128)
        return buildString {
            append("{\"code\":\"").append(Json.escape(code)).append('"')
            if (d.isNotBlank()) append(",\"device\":\"").append(Json.escape(d)).append('"')
            if (n.isNotBlank()) append(",\"name\":\"").append(Json.escape(n)).append('"')
            append('}')
        }
    }
}

enum class BeaconError(val code: String, val nextAction: String) {
    BAD_CODE("bad-code", "Wrong 6-digit code. Check the 6-digit code shown in the Windows tray or PC panel, then try again."),
    THROTTLED("throttled", "Too many tries. Wait for the countdown to finish, then try again."),
    SAVE_FAILED("save-failed", "The PC could not save pairing. Retry, and check the PC panel for errors."),
    PAIR_REQUIRED("pair", "This phone is no longer paired with your PC. Re-pair with the 6-digit code shown in the Windows tray."),
    UNKNOWN("", "Something went wrong. Retry; if it keeps happening, re-pair from the PC panel.");

    companion object {
        fun fromCode(code: String?): BeaconError =
            entries.firstOrNull { it.code == code && code.isNotEmpty() } ?: UNKNOWN
    }
}
