package app.ocphonelink.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Persists pairing state (48-hex device key, pinned TLS fingerprint, proxy
 * URL, device id, last-proven host) with values encrypted by an
 * Android-Keystore AES-GCM key. The plaintext key never touches disk.
 * allowBackup=false in the manifest keeps this off cloud backups.
 */
class PairingStore(context: Context) {
    private val prefs = context.applicationContext
        .getSharedPreferences("ocpl-pairing", Context.MODE_PRIVATE)

    @Volatile private var cachedKey: SecretKey? = null

    private fun keystoreKey(): SecretKey {
        cachedKey?.let { return it }
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let {
            cachedKey = it.secretKey
            return it.secretKey
        }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return gen.generateKey().also { cachedKey = it }
    }

    private fun encrypt(plain: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, keystoreKey())
        val iv = cipher.iv
        val ct = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(iv + ct, Base64.NO_WRAP)
    }

    private fun decrypt(encoded: String): String? = runCatching {
        val raw = Base64.decode(encoded, Base64.NO_WRAP)
        if (raw.size <= 12) return null
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, keystoreKey(), GCMParameterSpec(128, raw.copyOfRange(0, 12)))
        String(cipher.doFinal(raw.copyOfRange(12, raw.size)), Charsets.UTF_8)
    }.getOrNull()

    private fun putEncrypted(name: String, value: String?) {
        if (value == null) prefs.edit().remove(name).apply()
        else prefs.edit().putString(name, encrypt(value)).apply()
    }

    private fun getEncrypted(name: String): String? =
        prefs.getString(name, null)?.let { decrypt(it) }

    var deviceKey: String?
        get() = getEncrypted("device_key")
        set(v) = putEncrypted("device_key", v)

    var pinnedFingerprint: String?
        get() = getEncrypted("pinned_fingerprint")
        set(v) = putEncrypted("pinned_fingerprint", v)

    var proxyBaseUrl: String?
        get() = getEncrypted("proxy_base_url")
        set(v) = putEncrypted("proxy_base_url", v)

    var agentBaseUrl: String?
        get() = getEncrypted("agent_base_url")
        set(v) = putEncrypted("agent_base_url", v)

    var pcName: String?
        get() = getEncrypted("pc_name")
        set(v) = putEncrypted("pc_name", v)

    var lastProvenHost: String?
        get() = prefs.getString("last_proven_host", null)
        set(v) {
            if (v == null) prefs.edit().remove("last_proven_host").apply()
            else prefs.edit().putString("last_proven_host", v).apply()
        }

    var httpsPort: Int
        get() = prefs.getInt("https_port", 0)
        set(v) = prefs.edit().putInt("https_port", v).apply()

    var proxyPort: Int
        get() = prefs.getInt("proxy_port", 0)
        set(v) = prefs.edit().putInt("proxy_port", v).apply()

    /** Beacon protocol v from /info (0 = unknown/not stored by older builds). */
    var beaconV: Int
        get() = prefs.getInt("beacon_v", 0)
        set(v) = prefs.edit().putInt("beacon_v", v).apply()

    val deviceId: String
        get() = prefs.getString("device_id", null) ?: UUID.randomUUID().toString().take(36)
            .also { prefs.edit().putString("device_id", it).apply() }

    val isPaired: Boolean get() = !deviceKey.isNullOrEmpty() && !proxyBaseUrl.isNullOrEmpty()

    fun savePairing(key: String, fingerprint: String, pairing: PairingInfo) {
        deviceKey = key
        pinnedFingerprint = fingerprint.lowercase()
        proxyBaseUrl = pairing.proxyBase()
        agentBaseUrl = pairing.agentBase()
        pcName = pairing.info.name
        httpsPort = pairing.httpsPort
        proxyPort = pairing.proxyPort
        beaconV = pairing.info.v
        val host = pairing.info.hosts.firstOrNull() ?: pairing.urls.firstOrNull()
        if (!host.isNullOrEmpty()) lastProvenHost = host
    }

    fun clearPairing() {
        deviceKey = null
        proxyBaseUrl = null
        agentBaseUrl = null
    }

    companion object {
        private const val KEY_ALIAS = "app.ocphonelink.device-key"
    }
}
