package app.ocphonelink

import app.ocphonelink.data.Health
import org.junit.Assert.assertEquals
import org.junit.Test

class HealthTest {
    @Test fun readsUpstreamState() {
        assertEquals("up", Health.upstreamState("""{"ok":true,"agent":"2.6.1","upstream":"up","port":28894}"""))
        assertEquals("down", Health.upstreamState("""{"ok":true,"agent":"2.6.1","upstream":"down","port":28894}"""))
    }

    @Test fun missingOrJunkIsEmpty() {
        assertEquals("", Health.upstreamState("""{"ok":false}"""))
        assertEquals("", Health.upstreamState("not json"))
        assertEquals("", Health.upstreamState(""))
        assertEquals("starting", Health.upstreamState("""{"upstream" : "starting"}"""))
    }
}
