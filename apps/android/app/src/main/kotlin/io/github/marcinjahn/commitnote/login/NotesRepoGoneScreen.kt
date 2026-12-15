package io.github.marcinjahn.commitnote.login

import android.content.ContentResolver
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import io.github.marcinjahn.commitnote.R
import io.github.marcinjahn.commitnote.app.AppSession
import io.github.marcinjahn.commitnote.app.SessionPhase
import io.github.marcinjahn.commitnote.transfer.ExportState
import io.github.marcinjahn.commitnote.transfer.NotesExporter
import io.github.marcinjahn.commitnote.ui.ErrorText
import io.github.marcinjahn.commitnote.ui.FormScaffold
import io.github.marcinjahn.commitnote.ui.FormViewModel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow

/** Exports what the device holds to a document the user picks, or removes it from the device. */
class NotesRepoGoneViewModel(
    private val session: AppSession,
) : FormViewModel() {
    private val exporter = NotesExporter(session, includeImages = false, scope = viewModelScope)
    val export: StateFlow<ExportState> = exporter.state
    val exportNotice: StateFlow<String?> = exporter.notice

    /** The file names to ask the user where to save the export under. */
    val saveRequests: Flow<String> = exporter.saveRequests

    fun export() = exporter.export()

    fun save(
        uri: Uri?,
        contentResolver: ContentResolver,
    ) = exporter.save(uri, contentResolver)

    fun removeFromDevice() =
        submit {
            session.removeLocalData()
            null
        }
}

@Composable
fun NotesRepoGoneScreen(
    session: AppSession,
    phase: SessionPhase.NotesRepoGone,
) {
    val viewModel: NotesRepoGoneViewModel =
        viewModel(factory = viewModelFactory { initializer { NotesRepoGoneViewModel(session) } })
    val form by viewModel.form.collectAsStateWithLifecycle()
    val export by viewModel.export.collectAsStateWithLifecycle()
    val exportNotice by viewModel.exportNotice.collectAsStateWithLifecycle()
    val contentResolver = LocalContext.current.contentResolver
    val saveDocument =
        rememberLauncherForActivityResult(
            ActivityResultContracts.CreateDocument("application/zip"),
        ) { uri ->
            viewModel.save(uri, contentResolver)
        }
    LaunchedEffect(viewModel) { viewModel.saveRequests.collect { saveDocument.launch(it) } }

    FormScaffold(title = phase.title, onBack = null) {
        Text(
            phase.message,
            style = MaterialTheme.typography.bodyLarge,
            modifier = Modifier.testTag("notes-repo-gone-message"),
        )
        OutlinedButton(
            onClick = viewModel::export,
            enabled = export != ExportState.Exporting && !form.busy,
            modifier = Modifier.fillMaxWidth().testTag("notes-repo-gone-export"),
        ) {
            Text(
                if (export == ExportState.Exporting) {
                    stringResource(R.string.export_progress)
                } else {
                    phase.exportLabel
                },
            )
        }
        if (export == ExportState.Failed) {
            ErrorText(stringResource(R.string.export_failed), Modifier.testTag("export-error"))
        }
        exportNotice?.let {
            Text(
                it,
                style = MaterialTheme.typography.bodyMedium,
                modifier =
                    Modifier
                        .testTag("notes-repo-gone-export-notice")
                        .semantics { liveRegion = LiveRegionMode.Polite },
            )
        }
        form.error?.let { ErrorText(it.resolve(), Modifier.testTag("notes-repo-gone-error")) }
        Button(
            onClick = viewModel::removeFromDevice,
            enabled = !form.busy,
            modifier = Modifier.fillMaxWidth().testTag("notes-repo-gone-remove"),
        ) {
            Text(phase.removeLabel)
        }
    }
}
