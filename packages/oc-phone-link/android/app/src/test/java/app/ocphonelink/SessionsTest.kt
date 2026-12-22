package app.ocphonelink

import app.ocphonelink.data.ChatRole
import app.ocphonelink.data.CompatGuard
import app.ocphonelink.data.PromptRequest
import app.ocphonelink.data.SessionClassify
import app.ocphonelink.data.SessionError
import app.ocphonelink.data.SessionPaths
import app.ocphonelink.data.SessionsJson
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionParseTest {
    @Test fun parsesSessionListEnvelope() {
        val json = """{"data":[{"id":"ses_1","projectID":"p","title":"Fix \"login\" bug","cost":0.5,"tokens":{"input":10},"time":{"created":1000,"updated":2000}},{"id":"ses_2","title":"","time":{"created":3000,"updated":4000}}],"cursor":{"next":null,"previous":null}}"""
        val sessions = SessionsJson.parseSessions(json)
        assertEquals(2, sessions.size)
        assertEquals("ses_1", sessions[0].id)
        assertEquals("Fix \"login\" bug", sessions[0].title)
        assertEquals(1000L, sessions[0].created)
        assertEquals(2000L, sessions[0].updated)
        assertEquals("", sessions[1].title)
    }

    @Test fun parsesBareArrayFallback() {
        val sessions = SessionsJson.parseSessions("""[{"id":"ses_9","title":"Old","time":{"created":5,"updated":6}}]""")
        assertEquals(1, sessions.size)
        assertEquals("ses_9", sessions[0].id)
        assertEquals(6L, sessions[0].updated)
    }

    @Test fun emptyAndGarbageGiveEmpty() {
        assertTrue(SessionsJson.parseSessions("""{"data":[],"cursor":{}}""").isEmpty())
        assertTrue(SessionsJson.parseSessions("not json").isEmpty())
        assertTrue(SessionsJson.parseMessages("").isEmpty())
    }

    @Test fun parsesUserAndAssistantMessages() {
        val json = """{"data":[
            {"id":"msg_1","time":{"created":111},"text":"Plan the migration","files":[],"type":"user"},
            {"id":"msg_2","time":{"created":222},"type":"assistant","agent":"ALPHA","model":{"id":"m"},"content":[{"type":"reasoning","text":"thinking aloud"},{"type":"text","text":"Here is the plan."},{"type":"text","text":" Second part."}]},
            {"id":"msg_3","time":{"created":333},"type":"system","text":"note"}
        ],"cursor":{}}"""
        val msgs = SessionsJson.parseMessages(json)
        assertEquals(3, msgs.size)
        assertEquals(ChatRole.USER, msgs[0].role)
        assertEquals("Plan the migration", msgs[0].text)
        assertEquals(111L, msgs[0].created)
        assertEquals(ChatRole.ASSISTANT, msgs[1].role)
        // reasoning/tool text must not leak; only type=text parts concatenate
        assertEquals("Here is the plan. Second part.", msgs[1].text)
        assertEquals(ChatRole.SYSTEM, msgs[2].role)
        assertEquals("note", msgs[2].text)
    }

    @Test fun parsesPreV2MessageShape() {
        val json = """[{"info":{"id":"m1","role":"user"},"parts":[{"id":"p1","type":"text","text":"hello "},{"id":"p2","type":"text","text":"world"}]},{"info":{"id":"m2","role":"assistant"},"parts":[{"type":"text","text":"hi"}]}]"""
        val msgs = SessionsJson.parseMessages(json)
        assertEquals(2, msgs.size)
        assertEquals(ChatRole.USER, msgs[0].role)
        assertEquals("hello world", msgs[0].text)
        assertEquals(ChatRole.ASSISTANT, msgs[1].role)
        assertEquals("hi", msgs[1].text)
    }

    @Test fun parsesServerInfo() {
        assertEquals("2.6.6", SessionsJson.parseServerInfo("""{"version":"2.6.6","pid":42}""").version)
        assertEquals("", SessionsJson.parseServerInfo("""{}""").version)
    }
}

class SessionPathsTest {
    @Test fun shapes() {
        assertEquals("/api/session?limit=50", SessionPaths.sessions())
        assertEquals("/api/session/ses_1/message?limit=100&order=asc", SessionPaths.messages("ses_1"))
        assertEquals("/api/session/ses_1/prompt", SessionPaths.prompt("ses_1"))
        assertEquals("/api/info", SessionPaths.SERVER_INFO)
    }

    @Test fun encodesIdSegment() {
        assertEquals("/api/session/a%20b%2Fc/prompt", SessionPaths.prompt("a b/c"))
    }
}

class PromptRequestTest {
    @Test fun shapesBody() {
        assertEquals("""{"text":"hello"}""", PromptRequest.body("hello"))
        assertTrue(PromptRequest.body("say \"hi\"\\now").contains("say \\\"hi\\\"\\\\now"))
    }

    @Test fun blankNotSendable() {
        assertFalse(PromptRequest.isSendable(""))
        assertFalse(PromptRequest.isSendable("  \n "))
        assertTrue(PromptRequest.isSendable(" x "))
    }
}

class CompatGuardTest {
    @Test fun compatibleVersionsPass() {
        assertNull(CompatGuard.banner(2, "2.6.6"))
        assertNull(CompatGuard.banner(2, "2.0.0"))
        assertNull(CompatGuard.banner(0, null))
        assertNull(CompatGuard.banner(2, ""))
    }

    @Test fun incompatibleVersionsBannerWithNextAction() {
        val upstream = CompatGuard.banner(2, "1.9.0")
        assertTrue(upstream!!.contains("1.9.0"))
        assertTrue(upstream.contains("Update OpenCode"))
        val beacon = CompatGuard.banner(1, "2.6.6")
        assertTrue(beacon!!.contains("protocol v1"))
        assertTrue(beacon.contains("Update oc-phone-link"))
    }
}

class SessionClassifyTest {
    @Test fun mapsBeaconEnvelopes() {
        assertEquals(SessionError.NOT_PAIRED, SessionClassify.of(401, """{"ok":false,"error":"pin"}"""))
        assertEquals(SessionError.NOT_PAIRED, SessionClassify.of(401, """{"ok":false,"error":"setup"}"""))
        assertEquals(SessionError.UPSTREAM_DOWN, SessionClassify.of(502, """{"ok":false,"error":"upstream"}"""))
    }

    @Test fun mapsUpstreamStatuses() {
        assertEquals(SessionError.INCOMPATIBLE, SessionClassify.of(404, "{}"))
        assertEquals(SessionError.NOT_PAIRED, SessionClassify.of(401, "{}"))
        assertEquals(SessionError.UPSTREAM_DOWN, SessionClassify.of(500, "{}"))
        assertEquals(SessionError.UNKNOWN, SessionClassify.of(400, "{}"))
    }

    @Test fun throttledCarriesRetryAfter() {
        val body = """{"ok":false,"error":"throttled","retryAfter":42}"""
        assertEquals(SessionError.THROTTLED, SessionClassify.of(429, body))
        assertEquals(42, SessionClassify.retryAfterSeconds(body))
    }

    @Test fun transportFailureIsUnreachable() {
        assertEquals(SessionError.UNREACHABLE, SessionClassify.of(0, "", transportFailed = true))
    }

    @Test fun everyErrorNamesNextAction() {
        for (e in SessionError.entries) {
            assertTrue("${e.name} missing next action", e.nextAction.length > 10)
        }
    }
}
