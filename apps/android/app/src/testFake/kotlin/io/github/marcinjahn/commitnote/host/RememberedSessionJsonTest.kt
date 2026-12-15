package io.github.marcinjahn.commitnote.host

import io.github.marcinjahn.commitnote.core.api.ProviderId
import io.github.marcinjahn.commitnote.core.api.Secret
import io.github.marcinjahn.commitnote.core.runtime.services.RememberedKeys
import io.github.marcinjahn.commitnote.core.runtime.services.RememberedSession
import io.github.marcinjahn.commitnote.core.runtime.services.RepositoryCoordinates
import kotlinx.serialization.SerializationException
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64

class RememberedSessionJsonTest {
    private val key = Base64.getEncoder().encodeToString(ByteArray(32) { it.toByte() })

    @Test
    fun decodesARecordThatNamesTheProviderForge() {
        val legacy =
            """
            {"repoUrl":"https://github.com/octocat/notes",
            "coordinates":{"forge":"github","owner":"octocat","repo":"notes"},
            "accessToken":"token",
            "keys":{"contentKey":"$key","nameKey":"$key","nameIvKey":"$key","keyCheckKey":"$key"}}
            """.trimIndent()

        val session = RememberedSessionJson.decode(legacy.toByteArray())

        assertEquals(ProviderId.GITHUB, session.coordinates.provider)
        assertEquals("octocat", session.coordinates.owner)
        assertEquals("notes", session.coordinates.repo)
    }

    @Test
    fun writesTheProviderKeyOnly() {
        val session =
            RememberedSession(
                repoUrl = "https://gitlab.com/octocat/notes",
                coordinates = RepositoryCoordinates(ProviderId.GITLAB, "octocat", "notes"),
                accessToken = Secret("token"),
                keys =
                    RememberedKeys(
                        contentKey = ByteArray(32),
                        nameKey = ByteArray(32),
                        nameIvKey = ByteArray(32),
                        keyCheckKey = ByteArray(32),
                    ),
            )

        val json = RememberedSessionJson.encode(session).toString(Charsets.UTF_8)

        assertTrue(json.contains(""""provider":"gitlab""""))
        assertFalse(json.contains("forge"))
        assertEquals(
            ProviderId.GITLAB,
            RememberedSessionJson.decode(json.toByteArray()).coordinates.provider,
        )
    }

    @Test
    fun decodesARecordWithoutAnAuthKeyAndReturnsNone() {
        val beforeAuthKey =
            """
            {"repoUrl":"https://github.com/octocat/notes",
            "coordinates":{"provider":"github","owner":"octocat","repo":"notes"},
            "accessToken":"token",
            "keys":{"contentKey":"$key","nameKey":"$key","nameIvKey":"$key","keyCheckKey":"$key"}}
            """.trimIndent()

        val session = RememberedSessionJson.decode(beforeAuthKey.toByteArray())

        assertNull(session.keys.authKey)
        assertEquals(32, session.keys.keyCheckKey.size)
    }

    @Test
    fun roundTripsTheAuthKeyWhenPresent() {
        val authKey = ByteArray(32) { (it + 7).toByte() }
        val session =
            RememberedSession(
                repoUrl = "https://github.com/octocat/notes",
                coordinates = RepositoryCoordinates(ProviderId.GITHUB, "octocat", "notes"),
                accessToken = Secret("token"),
                keys =
                    RememberedKeys(
                        contentKey = ByteArray(32),
                        nameKey = ByteArray(32),
                        nameIvKey = ByteArray(32),
                        keyCheckKey = ByteArray(32),
                        authKey = authKey,
                    ),
            )

        val json = RememberedSessionJson.encode(session)
        val decoded = RememberedSessionJson.decode(json)

        assertArrayEquals(authKey, decoded.keys.authKey)
    }

    @Test
    fun omitsTheAuthKeyFieldWhenThereIsNone() {
        val session =
            RememberedSession(
                repoUrl = "https://github.com/octocat/notes",
                coordinates = RepositoryCoordinates(ProviderId.GITHUB, "octocat", "notes"),
                accessToken = Secret("token"),
                keys =
                    RememberedKeys(ByteArray(32), ByteArray(32), ByteArray(32), ByteArray(32)),
            )

        val json = RememberedSessionJson.encode(session).toString(Charsets.UTF_8)

        assertFalse(json.contains("authKey"))
    }

    @Test(expected = SerializationException::class)
    fun rejectsMalformedJson() {
        RememberedSessionJson.decode("{\"repoUrl\":".toByteArray())
    }
}
