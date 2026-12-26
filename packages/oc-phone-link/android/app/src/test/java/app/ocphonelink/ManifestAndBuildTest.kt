package app.ocphonelink

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ManifestAndBuildTest {
    private val manifest: String get() = TestSources.manifest()
    private val gradle: String get() = TestSources.buildGradle()

    @Test fun manifestKeepsOnlyNetworkPermissions() {
        val perms = Regex("android\\.permission\\.([A-Z_]+)").findAll(manifest).map { it.groupValues[1] }.toList()
        assertEquals(listOf("INTERNET", "ACCESS_NETWORK_STATE", "ACCESS_WIFI_STATE"), perms)
        assertFalse(manifest.contains("RECORD_AUDIO"))
        assertFalse(manifest.contains("CAMERA"))
        assertFalse(manifest.contains("uses-feature"))
        assertFalse(manifest.contains("FOREGROUND_SERVICE"))
        assertFalse(manifest.lowercase().contains("pin"))
    }

    @Test fun manifestKeepsHardenedAppAttributes() {
        assertTrue(manifest.contains("android:allowBackup=\"false\""))
        assertTrue(manifest.contains("android:icon=\"@mipmap/ic_launcher\""))
        assertTrue(manifest.contains("android:roundIcon=\"@mipmap/ic_launcher_round\""))
        assertTrue(manifest.contains("android:label=\"@string/app_name\""))
        assertTrue(manifest.contains("android:theme=\"@style/Theme.OcPhoneLink\""))
        assertTrue(manifest.contains("android:usesCleartextTraffic=\"false\""))
    }

    @Test fun manifestHasSingleLauncherMainActivity() {
        assertEquals(1, Regex("<activity\\b").findAll(manifest).count())
        assertEquals(1, Regex("<action android:name=\"android\\.intent\\.action\\.MAIN\" />").findAll(manifest).count())
        assertEquals(1, Regex("android\\.intent\\.category\\.LAUNCHER").findAll(manifest).count())
        assertTrue(manifest.contains("android:name=\".MainActivity\""))
        assertTrue(manifest.contains("android:exported=\"true\""))
        assertEquals(0, Regex("<service\\b|<receiver\\b|<provider\\b").findAll(manifest).count())
    }

    @Test fun gradlePinsReleaseVersionAndAppId() {
        assertTrue(gradle.contains("versionCode = 2100000000"))
        assertTrue(gradle.contains("versionName = \"2.7.0\""))
        assertTrue(gradle.contains("applicationId = \"app.ocphonelink\""))
        assertTrue(gradle.contains("namespace = \"app.ocphonelink\""))
        assertTrue(gradle.contains("compileSdk = 36"))
        assertTrue(gradle.contains("minSdk = 29"))
        assertTrue(gradle.contains("targetSdk = 36"))
        assertFalse(gradle.contains("versionCode = 1\n"))
        assertFalse("versionCode must not be computed", Regex("versionCode\\s*=\\s*[^0-9\\s]").containsMatchIn(gradle.replace("versionCode = 2100000000", "")))
    }

    @Test fun gradleKeepsDependencies() {
        assertTrue(gradle.contains("compose = true"))
        assertTrue(gradle.contains("okhttp:5.1.0"))
        assertTrue(gradle.contains("junit:junit:4.13.2"))
        assertTrue(gradle.contains("com.android.application"))
        assertTrue(gradle.contains("org.jetbrains.kotlin.plugin.compose"))
    }

    @Test fun gradleKeepsReleaseSigningGate() {
        assertTrue(gradle.contains("assembleRelease"))
        assertTrue(gradle.contains("bundleRelease"))
        assertTrue(gradle.contains("ocplSigningReady"))
        assertTrue(gradle.contains("GradleException"))
        assertTrue(gradle.contains("Refusing to produce an unsigned/debug-signed release build."))
        assertTrue(gradle.contains("signingConfig = signingConfigs.getByName(\"release\")"))
        assertTrue("keystore password must not be hardcoded", !gradle.contains("storePassword = \""))
    }
}
