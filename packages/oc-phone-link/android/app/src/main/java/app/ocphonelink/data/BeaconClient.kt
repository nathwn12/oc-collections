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
import javax.net.ssl.X509TrustManager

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
    @Suppress("unused") deviceKeyProvider: () -> String? = { null },
    @Suppress("unused") onKeyRotated: (String) -> Unit = {},
) {
    private val trustManager = PinnedTrustManager(pinnedFingerprint)
    private val sslContext: SSLContext = SSLContext.getInstance("TLS").apply {
        init(null, arrayOf(trustManager), java.security.SecureRandom())
    }
    private val hostnameVerifier = HostnameVerifier { _, session ->
        // from the fingerprint pin (checked in the trust manager), not SANs.
        // Still require a TLS session with a peer cert so we never accept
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

    var capturedFingerprint: String?
        get() = trustManager.capturedFingerprint
        set(v) { trustManager.capturedFingerprint = v }

    var expectedFingerprint: String?
        get() = trustManager.expectedFingerprint
        set(v) { trustManager.expectedFingerprint = v }

    class HttpResult(val status: Int, val body: String)

    private fun execute(request: Request): HttpResult {
        http.newCall(request).execute().use { resp ->
            val body = resp.body?.string() ?: ""
            return HttpResult(resp.code, body)
        }
    }

    fun fetchPairingInfo(pairInfoUrl: String): PairingInfo {
        val req = Request.Builder().url(pairInfoUrl).get().build()
        val res = execute(req)
        if (res.status != 200) throw IOException("HTTP ${res.status} from $pairInfoUrl")
        var pairing = Json.parsePairingInfo(res.body)
        val captured = trustManager.capturedFingerprint
        if (pairing.info.fingerprint.isEmpty() && captured != null) {
            pairing = pairing.copy(info = pairing.info.copy(fingerprint = captured))
        }
        val bodyFp = pairing.info.fingerprint
        if (Fingerprint.isValid(bodyFp) && captured != null && !bodyFp.equals(captured, ignoreCase = true)) {
            throw IOException("fingerprint mismatch")
        }
        return pairing
    }

    fun pair(code: String, device: String, name: String, agentBase: String): PairResult {
        val url = agentBase.trimEnd('/') + "/pair"
        val body = PairRequest.body(code, device, name)
            .toRequestBody("application/json".toMediaType())
        val req = Request.Builder().url(url).post(body)
            .header("Content-Type", "application/json").build()
        val res = runCatching { execute(req) }.getOrElse { e ->
            throw IOException(if (e is SocketTimeoutException || e.cause is SocketTimeoutException) "timeout" else (e.message ?: "network error"), e)
        }
        val parsed = Json.parsePairResult(res.body)
        return if (res.status in 200..299) parsed.copy(ok = parsed.ok || res.status == 200)
        else parsed.copy(ok = false, error = parsed.error ?: Json.parseError(res.body).error)
    }

    fun upstreamIsUp(agentBase: String): Boolean =
        runCatching { Health.upstreamState(fetchHealth(agentBase)) }.getOrDefault("") == "up"

    fun fetchHealth(agentBase: String): String {
        val req = Request.Builder().url(agentBase.trimEnd('/') + "/health").get().build()
        val res = execute(req)
        return if (res.status in 200..299) res.body else throw IOException("HTTP ${res.status}")
    }

    companion object {
        const val PROBE = "OC_PHONE_LINK/1"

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
