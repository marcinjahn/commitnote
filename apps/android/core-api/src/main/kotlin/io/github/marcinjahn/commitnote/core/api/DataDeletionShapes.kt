@file:OptIn(ExperimentalSerializationApi::class)

package io.github.marcinjahn.commitnote.core.api

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonClassDiscriminator

@Serializable
data class DataDeletionConfirmationCopy(
    val title: String,
    val body: List<String>,
    val warning: String,
    val exportLabel: String,
    val passphrasePrompt: String,
    val passphraseLabel: String,
    val cancelLabel: String,
    val confirmLabel: String,
    val workingLabel: String,
)

@Serializable
data class DataDeletionMessageCopy(
    val title: String,
    val body: List<String>,
    val closeLabel: String,
    val logOutLabel: String,
)

@Serializable
@JsonClassDiscriminator("kind")
sealed interface DataDeletionForm {
    @Serializable
    @SerialName("byApp")
    data class ByApp(
        val copy: DataDeletionConfirmationCopy,
    ) : DataDeletionForm

    @Serializable
    @SerialName("byUser")
    data class ByUser(
        val copy: DataDeletionMessageCopy,
    ) : DataDeletionForm
}

@Serializable
@JsonClassDiscriminator("kind")
sealed interface DataDeletionOutcome {
    /** The session already ended; the `sessionEnded` event carries the notice. */
    @Serializable
    @SerialName("deleted")
    data object Deleted : DataDeletionOutcome

    /** Nothing was deleted; the form stays. */
    @Serializable
    @SerialName("failed")
    data class Failed(
        val message: String,
        val clearPassphrase: Boolean,
    ) : DataDeletionOutcome

    @Serializable
    @SerialName("retry")
    data class Retry(
        val message: String,
        val retryLabel: String,
        val cancelLabel: String,
    ) : DataDeletionOutcome

    @Serializable
    @SerialName("confirmAnyway")
    data class ConfirmAnyway(
        val message: String,
        val confirmLabel: String,
        val cancelLabel: String,
    ) : DataDeletionOutcome

    /** The session stopped for good; the `notesRepoGone` or `keyChanged` event drives the screen. */
    @Serializable
    @SerialName("stopped")
    data object Stopped : DataDeletionOutcome
}

@Serializable
data class DataDeletionFormResult(
    val form: DataDeletionForm,
)

/** The result of `dataDeletion.start` and `dataDeletion.continue`. */
@Serializable
data class DataDeletionOutcomeResult(
    val outcome: DataDeletionOutcome,
)
