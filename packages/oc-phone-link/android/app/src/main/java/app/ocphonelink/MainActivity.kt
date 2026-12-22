package app.ocphonelink

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import app.ocphonelink.data.PairingStore
import app.ocphonelink.ui.OcPhoneLinkApp

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val store = PairingStore(this)
        setContent { OcPhoneLinkApp(store) }
    }
}
