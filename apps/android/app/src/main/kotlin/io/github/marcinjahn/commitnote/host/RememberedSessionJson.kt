package io.github.marcinjahn.commitnote.host

import io.github.marcinjahn.commitnote.core.api.ProviderId
import io.github.marcinjahn.commitnote.core.api.Secret
import io.github.marcinjahn.commitnote.core.runtime.services.RememberedKeys
import io.github.marcinjahn.commitnote.core.runtime.services.RememberedSession
import io.github.marcinjahn.commitnote.core.runtime.services.RepositoryCoordinates
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNames
import java.util.Base64

/**
 * The JSON form of a remembered session before it is sealed. Records written before providers were
 * named as such carry the provider under the key `forge`, and still decode.
 */
internal object RememberedSessionJson {
    @Serializable
    private class StoredSession(
        val repoUrl: String,
        val coordinates: StoredCoordinates,
        val accessToken: String,
        val keys: StoredKeys,
    )

    @OptIn(ExperimentalSerializationApi::class)
    @Serializable
    private class StoredCoordinates(
        @JsonNames("forge") val provider: ProviderId,
        val owner: String,
        val repo: String,
    )

    @Serializable
    private class StoredKeys(
        val contentKey: String,
        val nameKey: String,
        val nameIvKey: String,
        val keyCheckKey: String,
        val authKey: String? = null,
    )

    fun encode(session: RememberedSession): ByteArray {
        val base64 = Base64.getEncoder()
        val stored =
            StoredSession(
                repoUrl = session.repoUrl,
                coordinates =
                    StoredCoordinates(
                        provider = session.coordinates.provider,
                        owner = session.coordinates.owner,
                        repo = session.coordinates.repo,
                    ),
                accessToken = session.accessToken.expose(),
                keys =
                    StoredKeys(
                        contentKey = base64.encodeToString(session.keys.contentKey),
                        nameKey = base64.encodeToString(session.keys.nameKey),
                        nameIvKey = base64.encodeToString(session.keys.nameIvKey),
                        keyCheckKey = base64.encodeToString(session.keys.keyCheckKey),
                        authKey = session.keys.authKey?.let(base64::encodeToString),
                    ),
            )
        return Json.encodeToString(StoredSession.serializer(), stored).toByteArray(Charsets.UTF_8)
    }

    fun decode(plaintext: ByteArray): RememberedSession {
        val stored =
            Json.decodeFromString(StoredSession.serializer(), plaintext.toString(Charsets.UTF_8))
        val base64 = Base64.getDecoder()
        return RememberedSession(
            repoUrl = stored.repoUrl,
            coordinates =
                RepositoryCoordinates(
                    provider = stored.coordinates.provider,
                    owner = stored.coordinates.owner,
                    repo = stored.coordinates.repo,
                ),
            accessToken = Secret(stored.accessToken),
            keys =
                RememberedKeys(
                    contentKey = base64.decode(stored.keys.contentKey),
                    nameKey = base64.decode(stored.keys.nameKey),
                    nameIvKey = base64.decode(stored.keys.nameIvKey),
                    keyCheckKey = base64.decode(stored.keys.keyCheckKey),
                    authKey = stored.keys.authKey?.let(base64::decode),
                ),
        )
    }
}
