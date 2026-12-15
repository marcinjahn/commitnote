package io.github.marcinjahn.commitnote.core.api

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonClassDiscriminator

@Serializable
enum class AtomicCommits {
    @SerialName("native")
    NATIVE,

    @SerialName("afterSetup")
    AFTER_SETUP,
}

@Serializable
data class SharingCapability(
    val maxImages: Int,
    val needsExtraTokenPermissions: Boolean,
)

@OptIn(ExperimentalSerializationApi::class)
@Serializable
@JsonClassDiscriminator("by")
sealed interface DataDeletionCapability {
    @Serializable
    @SerialName("app")
    data object App : DataDeletionCapability

    @Serializable
    @SerialName("user")
    data class User(
        val shareNoun: String,
        val repositoryDeleteHint: String,
    ) : DataDeletionCapability
}

@Serializable
data class ProviderCapabilities(
    val atomicCommits: AtomicCommits,
    val historyRemoval: Boolean,
    val blobPreUpload: Boolean,
    val observedRateLimit: Boolean,
    val sharing: SharingCapability,
    val repositoryLink: Boolean,
    val dataDeletion: DataDeletionCapability,
)

@OptIn(ExperimentalSerializationApi::class)
@Serializable
@JsonClassDiscriminator("kind")
sealed interface LoginMethodView {
    @Serializable
    @SerialName("access-token-and-repository")
    data class AccessTokenAndRepository(
        val accessTokenHint: String,
        val accessTokenCreationUrl: String,
        val repositoryCreationUrl: String,
    ) : LoginMethodView

    @Serializable
    @SerialName("notes-repo-id")
    data object NotesRepoId : LoginMethodView
}

@Serializable
data class ProviderView(
    val id: ProviderId,
    val name: String,
    val capabilities: ProviderCapabilities,
    val loginMethod: LoginMethodView,
) {
    /** The login method of the existing token-based flow, or null for a provider that signs in otherwise. */
    val accessTokenLogin: LoginMethodView.AccessTokenAndRepository?
        get() = loginMethod as? LoginMethodView.AccessTokenAndRepository
}

@Serializable
data class ProvidersListResult(
    val providers: List<ProviderView>,
)

@Serializable
data class LoginLastRepositoryResult(
    val repoUrl: String?,
    val provider: ProviderId?,
)

@Serializable
data class PassphraseStrengthParams(
    val passphrase: Secret,
    val repositoryLabel: String,
)

@Serializable
data class PassphraseStrengthResult(
    val score: Int,
    val label: String,
    val filledSegments: Int,
    val weak: Boolean,
    val warning: String,
)
