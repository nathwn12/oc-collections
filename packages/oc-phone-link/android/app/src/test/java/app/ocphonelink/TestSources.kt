package app.ocphonelink

import java.io.File

object TestSources {
    fun mainDir(): File {
        var dir: File? = File(System.getProperty("user.dir") ?: ".").canonicalFile
        while (true) {
            val cur = dir ?: break
            for (rel in listOf("src/main", "app/src/main")) {
                val cand = File(cur, rel)
                if (File(cand, "AndroidManifest.xml").exists()) return cand
            }
            dir = cur.parentFile
        }
        throw AssertionError("AndroidManifest.xml not found upward from user.dir")
    }

    fun mainText(rel: String): String = File(mainDir(), rel).readText()

    fun appDir(): File = mainDir().parentFile!!.parentFile!!

    fun ui(): String = mainText("java/app/ocphonelink/ui/AppUi.kt")

    fun manifest(): String = mainText("AndroidManifest.xml")

    fun buildGradle(): String = File(appDir(), "build.gradle.kts").readText()

    fun webViewHome(): String {
        val ui = ui()
        val start = ui.indexOf("private fun WebViewHome")
        if (start < 0) throw AssertionError("WebViewHome not found")
        return ui.substring(start)
    }

    fun codeScreen(): String {
        val ui = ui()
        val start = ui.indexOf("private fun CodeScreen")
        val end = ui.indexOf("private fun WebViewHome")
        if (start < 0 || end <= start) throw AssertionError("CodeScreen not found")
        return ui.substring(start, end)
    }

    fun discoverScreen(): String {
        val ui = ui()
        val start = ui.indexOf("private fun DiscoverScreen")
        val end = ui.indexOf("private fun localSubnetPrefix")
        if (start < 0 || end <= start) throw AssertionError("DiscoverScreen not found")
        return ui.substring(start, end)
    }

    fun sslBlock(): String {
        val home = webViewHome()
        val start = home.indexOf("override fun onReceivedSslError")
        val end = home.indexOf("override fun onPageStarted", start.coerceAtLeast(0))
        if (start < 0 || end <= start) throw AssertionError("onReceivedSslError block not found")
        return home.substring(start, end)
    }

    fun mainJavaFiles(): List<File> =
        File(mainDir(), "java").walkTopDown().filter { it.isFile && it.extension == "kt" }.toList()
}
