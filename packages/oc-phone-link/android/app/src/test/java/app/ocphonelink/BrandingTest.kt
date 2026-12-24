package app.ocphonelink

import java.io.File
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BrandingTest {

    private fun mainDir(): File {
        var dir: File? = File(System.getProperty("user.dir") ?: ".").canonicalFile
        repeat(8) {
            val d = dir ?: return@repeat
            listOf(File(d, "src/main"), File(d, "app/src/main")).forEach { cand ->
                if (File(cand, "AndroidManifest.xml").exists()) return cand
            }
            dir = d.parentFile
        }
        throw AssertionError("AndroidManifest.xml not found upward from user.dir")
    }

    private fun text(rel: String): String = File(mainDir(), rel).readText()

    @Test fun manifestSetsLauncherIconAndLabel() {
        val manifest = text("AndroidManifest.xml")
        assertTrue(manifest.contains("android:icon=\"@mipmap/ic_launcher\""))
        assertTrue(manifest.contains("android:roundIcon=\"@mipmap/ic_launcher_round\""))
        val strings = text("res/values/strings.xml")
        assertTrue(strings.contains(">OpenCode Link<"))
    }

    @Test fun adaptiveIconUsesBrandPalette() {
        val fg = text("res/drawable/ic_launcher_foreground.xml").uppercase()
        assertTrue(fg.contains("0B0F14"))
        assertTrue(fg.contains("EEF3F6"))
        assertTrue(fg.contains("4DD4E8"))
        val bg = text("res/drawable/ic_launcher_background.xml").uppercase()
        assertTrue(bg.contains("0B0F14"))
        assertTrue(File(mainDir(), "res/mipmap-anydpi-v26/ic_launcher.xml").exists())
        assertTrue(File(mainDir(), "res/mipmap-anydpi-v26/ic_launcher_round.xml").exists())
    }

    @Test fun windowThemeIsBrandedDark() {
        val themes = text("res/values/themes.xml")
        assertFalse(themes.contains("Theme.Material.Light"))
        assertTrue(themes.uppercase().contains("0B0F14"))
    }

    @Test fun composeUsesBrandedDarkScheme() {
        val ui = File(mainDir(), "java/app/ocphonelink/ui/AppUi.kt").readText()
        assertTrue(ui.contains("darkColorScheme"))
        assertTrue(ui.contains("0xFF0B0F14"))
        assertTrue(ui.contains("0xFF4DD4E8"))
        assertTrue(ui.contains("0xFFEEF3F6"))
    }
}
