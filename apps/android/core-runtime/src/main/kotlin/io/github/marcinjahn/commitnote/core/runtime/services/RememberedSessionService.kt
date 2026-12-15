package io.github.marcinjahn.commitnote.core.runtime.services

import io.github.marcinjahn.commitnote.core.api.ProviderId
import io.github.marcinjahn.commitnote.core.api.Secret

sealed interface RepositoryCoordinates {
    val provider: ProviderId

    data class Repository(
        override val provider: ProviderId,
        val owner: String,
        val repo: String,
    ) : RepositoryCoordinates

    data class NotesRepo(
        override val provider: ProviderId,
        val notesRepoId: String,
    ) : RepositoryCoordinates
}

class RememberedKeys(
    val contentKey: ByteArray,
    val nameKey: ByteArray,
    val nameIvKey: ByteArray,
    val keyCheckKey: ByteArray,
    /** Absent in sessions remembered before the core began deriving it. */
    val authKey: ByteArray? = null,
)

class RememberedSession(
    /** Null exactly for a notes repo, which has no repository URL. */
    val repoUrl: String?,
    val coordinates: RepositoryCoordinates,
    val accessToken: Secret,
    val keys: RememberedKeys,
) {
    init {
        require((repoUrl == null) == (coordinates is RepositoryCoordinates.NotesRepo)) {
            "A remembered session has a repository URL exactly when it is not a notes repo"
        }
    }
}

/** Persists raw key material, never a passphrase. */
interface RememberedSessionService {
    fun save(session: RememberedSession)

    fun load(): RememberedSession?

    fun clear()
}
