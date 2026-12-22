package app.ocphonelink.data

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.SocketTimeoutException
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSession
import javax.net.ssl.X509TrustManager

/**
 * Trust manager that accepts only a cert whose SHA-256(DER) fingerprint
 * equals [expectedFingerprint] (null = trust-on-first-use capture mode,
 * used only for the pre-pairing /info?pair=1 fetch; the captured
 * short code must then be compared by the user before PIN entry).
 */
class PinnedTrustManager(
    @Volatile var expectedFingerprint: String?,
    @Volatile var capturedFingerprint: String? = null,
) : X509TrustManager {
    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) = Unit

    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        val cert = chain?.firstOrNull() ?: throw CertificateException("no certificate presented")
        val fp = Fingerprint.sha256Hex(cert.encoded)
        capturedFingerprint = fp
        val expected = expectedFingerprint
        if (expected != null && !expected.equals(fp, ignoreCase = true)) {
            throw CertificateException("certificate fingerprint mismatch")
        }
    }

    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
}

class BeaconClient(
    pinnedFingerprint: String?,
    deviceKeyProvider: () -> String?,
    onKeyRotated: (String) -> Unit,
) {
    private val trustManager = PinnedTrustManager(pinnedFingerprint)
    private val sslContext: SSLContext = SSLContext.getInstance("TLS").apply {
        init(null, arrayOf(trustManager), java.security.SecureRandom())
    }
    private val hostnameVerifier = HostnameVerifier { _, session ->
        // The pinned cert is self-signed for this PC; hostname safety comes
        // from the fingerprint pin (checked in the trust manager), not SANs.
        // Still require a TLS session with a peer cert so we never accept
        // a connection where the pin check did not run.
        runCatching { session.peerCertificates.isNotEmpty() }.getOrDefault(false)
    }
    private val http = OkHttpClient.Builder()
        .sslSocketFactory(sslContext.socketFactory, trustManager)
        .hostnameVerifier(hostnameVerifier)
        .connectTimeout(4, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(10, TimeUnit.SECONDS)
        .retryOnConnectionFailure(false)
        .build()

    private val keyProvider: () -> String? = deviceKeyProvider
    private val keyRotated: (String) -> Unit = onKeyRotated

    var capturedFingerprint: String?
        get() = trustManager.capturedFingerprint
        set(v) { trustManager.capturedFingerprint = v }

    var expectedFingerprint: String?
        get() = trustManager.expectedFingerprint
        set(v) { trustManager.expectedFingerprint = v }

    class HttpResult(val status: Int, val body: String, val setCookie: String?)

    private fun execute(request: Request): HttpResult {
        http.newCall(request).execute().use { resp ->
            val body = resp.body?.string() ?: ""
            val setCookie = resp.headers("Set-Cookie").joinToString(",").ifEmpty { null }
            return HttpResult(resp.code, body, setCookie)
        }
    }

    /** GET /info?pair=1 — unauthenticated pairing info (TOFU capture allowed). */
    fun fetchPairingInfo(pairInfoUrl: String): PairingInfo {
        val req = Request.Builder().url(pairInfoUrl).get().build()
        val res = execute(req)
        if (res.status != 200) throw IOException("HTTP ${res.status} from $pairInfoUrl")
        val pairing = Json.parsePairingInfo(res.body)
        val captured = trustManager.capturedFingerprint
        // Prefer the wire fingerprint; the trust manager captured the same
        // value from the cert when no pin was set yet.
        if (pairing.info.fingerprint.isEmpty() && captured != null) {
            return pairing.copy(info = pairing.info.copy(fingerprint = captured))
        }
        return pairing
    }

    fun pair(pin: String, device: String, name: String, agentBase: String, setup: Boolean): PairResult {
        val url = agentBase.trimEnd('/') + if (setup) "/setup" else "/auth"
        val body = PairRequest.body(pin, device, name)
            .toRequestBody("application/json".toMediaType())
        val req = Request.Builder().url(url).post(body)
            .header("Content-Type", "application/json").build()
        val res = runCatching { execute(req) }.getOrElse { e ->
            throw IOException(if (e is SocketTimeoutException) "timeout" else (e.message ?: "network error"), e)
        }
        val parsed = Json.parsePairResult(res.body)
        return if (res.status in 200..299) parsed.copy(ok = parsed.ok || res.status == 200)
        else parsed.copy(ok = false, error = parsed.error ?: Json.parseError(res.body).error)
    }

    /** GET /auth pre-check: {ok:true, hasPin:boolean}. */
    fun hasPin(agentBase: String): Boolean? {
        val req = Request.Builder().url(agentBase.trimEnd('/') + "/auth").get().build()
        val res = runCatching { execute(req) }.getOrNull() ?: return null
        if (res.status !in 200..299) return null
        return Json.parsePairResult(res.body).hasPin
    }

    /**
     * True only when the beacon reports the OpenCode server itself up
     * (GET /health upstream field). A beacon answering discovery while
     * OpenCode is closed on the PC does not count as detected.
     */
    fun upstreamIsUp(agentBase: String): Boolean =
        runCatching { Health.upstreamState(fetchHealth(agentBase)) }.getOrDefault("") == "up"

    /** GET /health — unauthenticated beacon health. */
    fun fetchHealth(agentBase: String): String {
        val req = Request.Builder().url(agentBase.trimEnd('/') + "/health").get().build()
        val res = execute(req)
        return if (res.status in 200..299) res.body else throw IOException("HTTP ${res.status}")
    }

    /**
     * Authenticated proxy call: key rides the x-ocpl-key header (never the
     * query string — that is WebSocket bootstrap only). Set-Cookie key
     * rotation is captured on every response.
     */
    fun proxyCall(proxyBase: String, path: String, method: String = "GET", jsonBody: String? = null): HttpResult {
        val url = proxyBase.trimEnd('/') + path
        val builder = Request.Builder().url(url)
        val key = keyProvider()
        if (!key.isNullOrEmpty()) builder.header("x-ocpl-key", key)
        when (method.uppercase()) {
            "GET" -> builder.get()
            "POST" -> builder.post((jsonBody ?: "{}").toRequestBody("application/json".toMediaType()))
            "PUT" -> builder.put((jsonBody ?: "{}").toRequestBody("application/json".toMediaType()))
            "DELETE" -> builder.delete()
            else -> builder.method(method.uppercase(), jsonBody?.toRequestBody("application/json".toMediaType()))
        }
        val res = execute(builder.build())
        val current = keyProvider()
        if (!current.isNullOrEmpty()) {
            val rotated = CookieRotation.rotatedKey(current, res.setCookie)
            if (rotated != current) keyRotated(rotated)
        }
        return res
    }

    companion object {
        const val PROBE = "OC_PHONE_LINK/1"

        /**
         * Active UDP probe: send PROBE to [host]:[udpPort] and unicast-reply
         * wait. Returns the beacon publicInfo JSON, or null on timeout.
         */
        fun udpProbe(host: String, udpPort: Int, timeoutMs: Int = 2500): String? {
            val socket = DatagramSocket()
            return try {
                socket.soTimeout = timeoutMs
                val payload = PROBE.toByteArray(Charsets.UTF_8)
                val send = DatagramPacket(payload, payload.size, InetAddress.getByName(host), udpPort)
                socket.send(send)
                val buf = ByteArray(8192)
                val packet = DatagramPacket(buf, buf.size)
                socket.receive(packet)
                String(packet.data, 0, packet.length, Charsets.UTF_8)
            } catch (e: Exception) {
                null
            } finally {
                socket.close()
            }
        }

        /** Passive listen for the beacon's periodic broadcast payload. */
        fun udpListen(timeoutMs: Int = 3500, udpPort: Int = PortBlock.DEFAULT_UDP_PORT): String? {
            val socket = DatagramSocket()
            return try {
                socket.broadcast = true
                socket.soTimeout = timeoutMs
                socket.bind(java.net.InetSocketAddress(udpPort))
                val buf = ByteArray(8192)
                val packet = DatagramPacket(buf, buf.size)
                socket.receive(packet)
                String(packet.data, 0, packet.length, Charsets.UTF_8)
            } catch (e: Exception) {
                null
            } finally {
                socket.close()
            }
        }
    }
}
