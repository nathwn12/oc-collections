import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Release signing materials live OUTSIDE the repo (see README in this dir).
// Resolution order: env vars, then gradle properties, then the defaults
// under %USERPROFILE%\.android\oc-phone-link\. Passwords are never stored
// in this file. The password file format is key=value lines:
//   storePassword=...
//   keyPassword=...
// (two bare non-empty lines are also accepted: store password, then key password).
val ocplSignDir = file(
    System.getenv("OCPL_KEYSTORE_DIR")
        ?: (project.findProperty("ocpl.keystoreDir") as String?)
        ?: File(System.getProperty("user.home"), ".android/oc-phone-link").absolutePath
)
val ocplKeystoreFile = file(
    System.getenv("OCPL_KEYSTORE_PATH")
        ?: (project.findProperty("ocpl.keystorePath") as String?)
        ?: File(ocplSignDir, "release.keystore").absolutePath
)
val ocplPasswordsFile = file(
    System.getenv("OCPL_KEYSTORE_PASSWORDS_FILE")
        ?: (project.findProperty("ocpl.keystorePasswordsFile") as String?)
        ?: File(ocplSignDir, "keystore-passwords.txt").absolutePath
)
val ocplPasswordProps = Properties()
if (ocplPasswordsFile.exists()) {
    ocplPasswordsFile.inputStream().use { ocplPasswordProps.load(it) }
}
val ocplStorePassword: String? = System.getenv("OCPL_KEYSTORE_PASSWORD")
    ?: (project.findProperty("ocpl.storePassword") as String?)
    ?: ocplPasswordProps.getProperty("storePassword")
    ?: ocplPasswordProps.getProperty("keystore.password")
val ocplKeyPassword: String? = System.getenv("OCPL_KEY_PASSWORD")
    ?: (project.findProperty("ocpl.keyPassword") as String?)
    ?: ocplPasswordProps.getProperty("keyPassword")
    ?: ocplPasswordProps.getProperty("key.password")
    ?: ocplStorePassword
val ocplSigningReady = ocplKeystoreFile.exists() && !ocplStorePassword.isNullOrEmpty()

android {
    namespace = "app.ocphonelink"
    compileSdk = 36

    defaultConfig {
        applicationId = "app.ocphonelink"
        minSdk = 29
        targetSdk = 36
        versionCode = 2100000000
        versionName = "2.7.0"
    }

    signingConfigs {
        create("release") {
            if (ocplSigningReady) {
                storeFile = ocplKeystoreFile
                storePassword = ocplStorePassword
                keyAlias = "oc-phone-link"
                keyPassword = ocplKeyPassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            isShrinkResources = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            if (ocplSigningReady) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
    }
}

// A release APK must never silently fall back to debug/unsigned signing.
// Unit-test tasks do not sign, so they stay usable without the keystore;
// assemble/bundle release tasks fail loudly instead.
tasks.matching { it.name == "assembleRelease" || it.name == "bundleRelease" || it.name == "packageRelease" }.configureEach {
    doFirst {
        if (!ocplSigningReady) {
            throw GradleException(
                "Release signing materials missing: expected keystore at " +
                    "${ocplKeystoreFile.absolutePath} and passwords via " +
                    "OCPL_KEYSTORE_PASSWORD env or ${ocplPasswordsFile.absolutePath}. " +
                    "Refusing to produce an unsigned/debug-signed release build."
            )
        }
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2025.09.01")
    implementation(composeBom)
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.11.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.9.4")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("com.squareup.okhttp3:okhttp:5.1.0")
    testImplementation("junit:junit:4.13.2")
    debugImplementation("androidx.compose.ui:ui-tooling")
}
