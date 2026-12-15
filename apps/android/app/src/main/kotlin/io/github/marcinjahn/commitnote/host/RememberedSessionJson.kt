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
        val repoUrl: String?,
        val coordinates: StoredCoordinates,
        val accessToken: String,
        val keys: StoredKeys,
    )

    @OptIn(ExperimentalSerializationApi::class)
    @Serializable
    private class StoredCoordinates(
        @JsonNames("forge") val provider: ProviderId,
        val owner: String? = null,
        val repo: String? = null,
        val notesRepoId: String? = null,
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
                coordinates = storedCoordinates(session.coordinates),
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
                repositoryCoordinates(stored.coordinates),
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

    private fun storedCoordinates(coordinates: RepositoryCoordinates): StoredCoordinates =
        when (coordinates) {
            is RepositoryCoordinates.Repository -> {
                StoredCoordinates(
                    provider = coordinates.provider,
                    owner = coordinates.owner,
                    repo = coordinates.repo,
                )
            }

            is RepositoryCoordinates.NotesRepo -> {
                StoredCoordinates(
                    provider = coordinates.provider,
                    notesRepoId = coordinates.notesRepoId,
                )
            }
        }

    /** A record that mixes the shapes, or whose provider does not fit its shape, is unreadable. */
    private fun repositoryCoordinates(stored: StoredCoordinates): RepositoryCoordinates {
        val isNative = stored.provider == ProviderId.NATIVE
        if (stored.notesRepoId != null) {
            require(isNative && stored.owner == null && stored.repo == null) {
                "Mixed notes repo coordinates"
            }
            return RepositoryCoordinates.NotesRepo(stored.provider, stored.notesRepoId)
        }
        require(!isNative && stored.owner != null && stored.repo != null) {
            "Incomplete repository coordinates"
        }
        return RepositoryCoordinates.Repository(stored.provider, stored.owner, stored.repo)
    }
}
