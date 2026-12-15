package io.github.marcinjahn.commitnote.app

import io.github.marcinjahn.commitnote.core.api.ProviderId
import io.github.marcinjahn.commitnote.core.api.ProviderView
import io.github.marcinjahn.commitnote.core.api.RepositoryListing
import io.github.marcinjahn.commitnote.core.api.RepositoryView

sealed interface SessionPhase {
    data object Starting : SessionPhase

    /** Resuming the remembered session failed in a way that may pass. */
    data class ResumeFailed(
        val message: String,
    ) : SessionPhase

    data class StartupFailed(
        val failure: StartupFailure,
    ) : SessionPhase

    data class GettingIn(
        val step: GettingInStep,
    ) : SessionPhase

    data object Unlocked : SessionPhase

    /** [canUnlock] is false when the credentials to open the repository again are gone. */
    data class KeyChanged(
        val unsavedCount: Int,
        val message: String,
        val detail: String,
        val exportLabel: String,
        val canUnlock: Boolean,
    ) : SessionPhase

    /** The notes repo was deleted elsewhere; nothing is removed until the user chooses to. */
    data class NotesRepoGone(
        val title: String,
        val message: String,
        val exportLabel: String,
        val removeLabel: String,
    ) : SessionPhase
}

sealed interface StartupFailure {
    data class ApiVersionMismatch(
        val expected: Int,
        val found: Long,
    ) : StartupFailure

    data object Unloadable : StartupFailure
}

/** One step of getting into a repository; [previous] is where going back leads. */
sealed interface GettingInStep {
    val previous: GettingInStep?

    data class Login(
        val providers: List<ProviderView>,
        val preferredProvider: ProviderId?,
        val error: String?,
        /** A neutral message about how the last session ended, shown until a login starts. */
        val notice: String? = null,
    ) : GettingInStep {
        override val previous: GettingInStep? get() = null
    }

    /** The notes repo's session is already running; its ID is shown before the notes are. */
    data class NotesRepoCreated(
        val notesRepoId: String,
    ) : GettingInStep {
        override val previous: GettingInStep? get() = null
    }

    data class RepositoryPicker(
        val provider: ProviderView,
        val repositories: List<RepositoryListing>,
        override val previous: GettingInStep,
    ) : GettingInStep

    data class Unlock(
        val repository: RepositoryView,
        override val previous: GettingInStep,
    ) : GettingInStep

    data class Initialize(
        val repository: RepositoryView,
        val setUpDescription: String,
        override val previous: GettingInStep,
    ) : GettingInStep

    data class Unusable(
        val repository: RepositoryView,
        val message: String,
        val canCheckAgain: Boolean,
        val foreignHint: String?,
        override val previous: GettingInStep,
    ) : GettingInStep
}
