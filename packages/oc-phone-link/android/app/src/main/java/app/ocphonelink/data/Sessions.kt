package app.ocphonelink.data

import java.net.URLEncoder

/**
 * Pure session/chat logic for calls through the keyed beacon proxy
 * (BeaconClient.proxyCall) to the upstream OpenCode server.
 *
 * Wire shapes (OpenCode v2 server, confirmed live against 2.6.6):
 *  - GET  /api/session                 -> {"data":[Session.Info...],"cursor":{...}}
 *  - GET  /api/session/{id}/message    -> {"data":[Session.Message.Info...],"cursor":{...}}
 *  - POST /api/session/{id}/prompt     -> body {"text":"..."} returns once queued
 *  - GET  /api/info                    -> {"version":"2.6.6",...}
 * A bare JSON array is also accepted for lists (older servers), and the
 * pre-v2 message shape {"info":{"role":...},"parts":[{"type":"text",...}]}
 * is tolerated on read so a mixed-version PC still renders.
 * No Android imports: JVM unit tests cover this file directly.
 */

data class SessionInfo(
    val id: String,
    val title: String = "",
    val created: Long = 0L,
    val updated: Long = 0L,
)

enum class ChatRole { USER, ASSISTANT, SYSTEM, OTHER }

data class ChatMessage(
    val id: String = "",
    val role: ChatRole = ChatRole.OTHER,
    val text: String = "",
    val created: Long = 0L,
)

data class ServerInfo(val version: String = "")

object SessionPaths {
    const val SERVER_INFO = "/api/info"

    fun sessions(limit: Int = 50): String = "/api/session?limit=$limit"

    fun messages(sessionId: String, limit: Int = 100): String =
        "/api/session/${segment(sessionId)}/message?limit=$limit&order=asc"

    fun prompt(sessionId: String): String =
        "/api/session/${segment(sessionId)}/prompt"

    fun segment(id: String): String =
        URLEncoder.encode(id, "UTF-8").replace("+", "%20")
}

object PromptRequest {
    /** POST /api/session/{id}/prompt body: {"text":"..."} (text is required). */
    fun body(text: String): String =
        "{\"text\":\"" + Json.escape(text) + "\"}"

    fun isSendable(text: String): Boolean = text.isNotBlank()
}

/** What the paired home should do next for each failure shape. */
enum class SessionError(val nextAction: String) {
    NOT_PAIRED("This PC no longer accepts this phone. Pair again to continue."),
    UNREACHABLE("Check both devices are on the same Wi-Fi (not guest/AP-isolated), open OpenCode on the PC, then retry. Still unreachable? Re-run discovery or enter the pairing address from the PC panel."),
    UPSTREAM_DOWN("The PC beacon is up but OpenCode is not answering. Open OpenCode on the PC, then retry."),
    INCOMPATIBLE("This PC's OpenCode version doesn't serve the session API this app speaks. Update OpenCode on the PC, then retry."),
    THROTTLED("Too many requests. Wait for the countdown, then retry."),
    SEND_FAILED("The prompt didn't send. Check the connection and retry — your text is still here."),
    UNKNOWN("Something went wrong. Retry; if it keeps happening, unpair and pair again."),
}

object SessionClassify {
    /**
     * Map an HTTP status + body (or a transport failure) to a next action.
     * Beacon proxy errors are the {ok:false,error} envelope (401 pin/setup,
     * 502 upstream); upstream errors use plain HTTP statuses (404 = the
     * /api endpoints aren't there, 401 = upstream auth rejected).
     */
    fun of(status: Int, body: String, transportFailed: Boolean = false): SessionError {
        if (transportFailed) return SessionError.UNREACHABLE
        val envelope = Json.parseError(body).error
        return when {
            status == 401 && (envelope == "pin" || envelope == "setup") -> SessionError.NOT_PAIRED
            status == 502 && envelope == "upstream" -> SessionError.UPSTREAM_DOWN
            status == 429 -> SessionError.THROTTLED
            status == 404 -> SessionError.INCOMPATIBLE
            status == 401 -> SessionError.NOT_PAIRED
            status >= 500 -> SessionError.UPSTREAM_DOWN
            else -> SessionError.UNKNOWN
        }
    }

    fun retryAfterSeconds(body: String): Int? = Json.parseError(body).retryAfterSeconds
}

/**
 * Required-version banner decision. The protocol exposes version fields
 * (beacon /info v + agent, upstream /api/info version), so a banner is
 * shown only when a parsed version is positively incompatible with the
 * v2 session API: beacon v != 2, or upstream major version != 2.
 * Unknown/empty versions never nag — the list call's own error state
 * (404 -> INCOMPATIBLE) covers servers that lack the API entirely.
 */
object CompatGuard {
    const val SUPPORTED_UPSTREAM_MAJOR = 2
    const val SUPPORTED_BEACON_V = 2

    fun banner(beaconV: Int, serverVersion: String?): String? {
        if (beaconV != 0 && beaconV != SUPPORTED_BEACON_V) {
            return "This PC's beacon speaks protocol v$beaconV; this app needs v$SUPPORTED_BEACON_V. " +
                "Update oc-phone-link on the PC, then retry."
        }
        val major = serverVersion?.trim()?.substringBefore('.')?.substringBefore('-')?.toIntOrNull()
        if (major != null && major != SUPPORTED_UPSTREAM_MAJOR) {
            return "PC OpenCode $serverVersion doesn't match this app's session API (needs OpenCode 2.x). " +
                "Update OpenCode on the PC, then retry."
        }
        return null
    }
}

object SessionsJson {
    /**
     * Split a JSON array text into its top-level object substrings,
     * respecting strings/escapes and nesting. Returns empty on garbage.
     */
    internal fun objectsInArray(arrayText: String): List<String> {
        val out = mutableListOf<String>()
        var depth = 0
        var inString = false
        var escaped = false
        var start = -1
        for (i in arrayText.indices) {
            val c = arrayText[i]
            if (inString) {
                if (escaped) escaped = false
                else if (c == '\\') escaped = true
                else if (c == '"') inString = false
                continue
            }
            when (c) {
                '"' -> inString = true
                '{' -> {
                    if (depth == 0) start = i
                    depth++
                }
                '}' -> {
                    depth--
                    if (depth == 0 && start >= 0) {
                        out += arrayText.substring(start, i + 1)
                        start = -1
                    }
                }
            }
        }
        return out
    }

    /** The array payload: data[...] of an envelope, or the body itself if a bare array. */
    internal fun arrayText(json: String): String {
        val trimmed = json.trim()
        if (trimmed.startsWith("[")) return trimmed
        val key = Regex("\"data\"\\s*:\\s*\\[").find(trimmed) ?: return ""
        val open = key.range.last
        var depth = 0
        var inString = false
        var escaped = false
        for (i in open until trimmed.length) {
            val c = trimmed[i]
            if (inString) {
                if (escaped) escaped = false
                else if (c == '\\') escaped = true
                else if (c == '"') inString = false
                continue
            }
            when (c) {
                '[' -> depth++
                ']' -> {
                    depth--
                    if (depth == 0) return trimmed.substring(open, i + 1)
                }
                '"' -> inString = true
            }
        }
        return ""
    }

    fun parseSessions(json: String): List<SessionInfo> =
        objectsInArray(arrayText(json)).mapNotNull { obj ->
            val id = Json.stringField(obj, "id") ?: return@mapNotNull null
            if (id.isEmpty()) return@mapNotNull null
            val timeBlock = Regex("\"time\"\\s*:\\s*\\{([^}]*)\\}").find(obj)?.groupValues?.get(1) ?: ""
            SessionInfo(
                id = id,
                title = Json.stringField(obj, "title") ?: "",
                created = Json.longField(timeBlock, "created") ?: 0L,
                updated = Json.longField(timeBlock, "updated") ?: 0L,
            )
        }

    fun parseMessages(json: String): List<ChatMessage> =
        objectsInArray(arrayText(json)).map { obj -> messageOf(obj) }

    /** Array text starting at the first '[' at/after [from], brace-scanned to its close. */
    internal fun arrayFrom(json: String, from: Int): String {
        val open = json.indexOf('[', from)
        if (open < 0) return ""
        var depth = 0
        var inString = false
        var escaped = false
        for (i in open until json.length) {
            val c = json[i]
            if (inString) {
                if (escaped) escaped = false
                else if (c == '\\') escaped = true
                else if (c == '"') inString = false
                continue
            }
            when (c) {
                '[' -> depth++
                ']' -> {
                    depth--
                    if (depth == 0) return json.substring(open, i + 1)
                }
                '"' -> inString = true
            }
        }
        return ""
    }

    private fun messageOf(obj: String): ChatMessage {
        // Pre-v2 shape: {"info":{"role":"user"},"parts":[...]}
        val partsText = Regex("\"parts\"\\s*:\\s*\\[").find(obj)
        if (partsText != null) {
            val role = Json.stringField(obj, "role") ?: ""
            return ChatMessage(
                id = Json.stringField(obj, "id") ?: "",
                role = roleOf(role),
                text = textParts(arrayFrom(obj, partsText.range.first)),
                created = 0L,
            )
        }
        val type = Json.stringField(obj, "type") ?: ""
        // Assistant messages carry text only inside content[] (reasoning/tool
        // parts also have a "text" key and must not win); user/system carry
        // a direct top-level text. Prefer content when present.
        val contentText = Regex("\"content\"\\s*:\\s*\\[").find(obj)?.let { m ->
            textParts(arrayFrom(obj, m.range.first))
        } ?: ""
        val direct = if (contentText.isEmpty()) Json.stringField(obj, "text") ?: "" else ""
        val timeBlock = Regex("\"time\"\\s*:\\s*\\{([^}]*)\\}").find(obj)?.groupValues?.get(1) ?: ""
        return ChatMessage(
            id = Json.stringField(obj, "id") ?: "",
            role = roleOf(type),
            text = direct.ifEmpty { contentText },
            created = Json.longField(timeBlock, "created") ?: 0L,
        )
    }

    /** Concatenate text of parts whose own "type" is "text", in order. */
    private fun textParts(arrayJson: String): String =
        objectsInArray(arrayJson)
            .filter { (Json.stringField(it, "type") ?: "") == "text" }
            .mapNotNull { Json.stringField(it, "text") }
            .joinToString("")

    private fun roleOf(raw: String): ChatRole = when (raw) {
        "user" -> ChatRole.USER
        "assistant" -> ChatRole.ASSISTANT
        "system", "synthetic" -> ChatRole.SYSTEM
        else -> ChatRole.OTHER
    }

    fun parseServerInfo(json: String): ServerInfo =
        ServerInfo(version = Json.stringField(json, "version") ?: "")
}
