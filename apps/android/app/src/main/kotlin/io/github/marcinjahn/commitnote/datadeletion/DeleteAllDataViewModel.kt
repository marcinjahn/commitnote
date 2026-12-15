package io.github.marcinjahn.commitnote.datadeletion

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.marcinjahn.commitnote.app.AppSession
import io.github.marcinjahn.commitnote.core.api.CoreCommands
import io.github.marcinjahn.commitnote.core.api.DataDeletionOutcome
import io.github.marcinjahn.commitnote.core.api.DataDeletionOutcomeResult
import io.github.marcinjahn.commitnote.core.api.Empty
import io.github.marcinjahn.commitnote.core.api.PassphraseParams
import io.github.marcinjahn.commitnote.core.api.Secret
import io.github.marcinjahn.commitnote.core.runtime.CoreException
import io.github.marcinjahn.commitnote.transfer.NotesExporter
import io.github.marcinjahn.commitnote.ui.UiText
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** Where the deletion is; the core runs it, except while the form waits for the passphrase. */
sealed interface DeletionStage {
    data object Form : DeletionStage

    data object Working : DeletionStage

    data class Retry(
        val message: String,
        val retryLabel: String,
        val cancelLabel: String,
    ) : DeletionStage

    data class ConfirmAnyway(
        val message: String,
        val confirmLabel: String,
        val cancelLabel: String,
    ) : DeletionStage
}

data class DeletionState(
    val stage: DeletionStage = DeletionStage.Form,
    val error: UiText? = null,
    val clearPassphrase: Boolean = false,
    /** The core stopped the session, so its own event drives the screen from here. */
    val stopped: Boolean = false,
)

/** Deletes the notes repo and every share of it, as the core runs the steps. */
class DeleteAllDataViewModel(
    private val session: AppSession,
) : ViewModel() {
    private val mutableState = MutableStateFlow(DeletionState())
    val state: StateFlow<DeletionState> = mutableState.asStateFlow()

    val exporter = NotesExporter(session, includeImages = true, scope = viewModelScope)

    private var submitted = false

    fun start(passphrase: String) {
        if (state.value.stage != DeletionStage.Form || passphrase.isEmpty()) return
        submitted = true
        run { session.send(CoreCommands.dataDeletionStart, PassphraseParams(Secret(passphrase))) }
    }

    fun continueDeletion() {
        val stage = state.value.stage
        if (stage !is DeletionStage.Retry && stage !is DeletionStage.ConfirmAnyway) return
        run { session.send(CoreCommands.dataDeletionContinue, Empty) }
    }

    fun clearPassphraseHandled() = mutableState.update { it.copy(clearPassphrase = false) }

    /** The core keeps a deletion that offers to continue until it is told to drop it. */
    fun cancel() {
        if (!submitted) return
        submitted = false
        session.launchInSession { session.send(CoreCommands.dataDeletionCancel, Empty) }
    }

    /** Whether leaving now is allowed; it is not while a request runs. */
    fun canLeave(): Boolean = state.value.stage != DeletionStage.Working

    override fun onCleared() = cancel()

    private fun run(request: suspend () -> DataDeletionOutcomeResult) {
        mutableState.update { DeletionState(stage = DeletionStage.Working) }
        viewModelScope.launch {
            val outcome =
                try {
                    request().outcome
                } catch (error: CancellationException) {
                    throw error
                } catch (failure: CoreException) {
                    mutableState.value =
                        DeletionState(error = UiText.Plain(failure.error.message))
                    return@launch
                }
            mutableState.value = outcome.toState()
        }
    }

    private fun DataDeletionOutcome.toState(): DeletionState =
        when (this) {
            DataDeletionOutcome.Deleted -> {
                submitted = false
                DeletionState(stage = DeletionStage.Working)
            }

            is DataDeletionOutcome.Failed -> {
                DeletionState(error = UiText.Plain(message), clearPassphrase = clearPassphrase)
            }

            is DataDeletionOutcome.Retry -> {
                DeletionState(stage = DeletionStage.Retry(message, retryLabel, cancelLabel))
            }

            is DataDeletionOutcome.ConfirmAnyway -> {
                DeletionState(
                    stage = DeletionStage.ConfirmAnyway(message, confirmLabel, cancelLabel),
                )
            }

            DataDeletionOutcome.Stopped -> {
                submitted = false
                DeletionState(stopped = true)
            }
        }
}
