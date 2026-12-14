package io.github.marcinjahn.commitnote.core.api

import kotlinx.serialization.Serializable

@Serializable
data class ProviderView(
    val id: ProviderId,
    val name: String,
    val accessTokenHint: String,
    val accessTokenCreationUrl: String,
    val repositoryCreationUrl: String,
)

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
