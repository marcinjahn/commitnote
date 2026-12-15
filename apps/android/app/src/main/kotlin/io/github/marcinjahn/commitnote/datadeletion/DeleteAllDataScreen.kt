package io.github.marcinjahn.commitnote.datadeletion

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import io.github.marcinjahn.commitnote.R
import io.github.marcinjahn.commitnote.app.AppSession
import io.github.marcinjahn.commitnote.core.api.DataDeletionConfirmationCopy
import io.github.marcinjahn.commitnote.transfer.ExportState
import io.github.marcinjahn.commitnote.ui.ErrorText
import io.github.marcinjahn.commitnote.ui.FormScaffold
import io.github.marcinjahn.commitnote.ui.Progress
import io.github.marcinjahn.commitnote.ui.SecretField

/** Asks for the passphrase and deletes the notes repo and its shares, then ends the session. */
@Composable
fun DeleteAllDataScreen(
    session: AppSession,
    copy: DataDeletionConfirmationCopy,
    onBack: () -> Unit,
) {
    val viewModel: DeleteAllDataViewModel =
        viewModel(factory = viewModelFactory { initializer { DeleteAllDataViewModel(session) } })
    val state by viewModel.state.collectAsStateWithLifecycle()
    val export by viewModel.exporter.state.collectAsStateWithLifecycle()
    val contentResolver = LocalContext.current.contentResolver
    val saveDocument =
        rememberLauncherForActivityResult(
            ActivityResultContracts.CreateDocument("application/zip"),
        ) { uri ->
            viewModel.exporter.save(uri, contentResolver)
        }
    LaunchedEffect(viewModel) {
        viewModel.exporter.saveRequests.collect { saveDocument.launch(it) }
    }
    var passphrase by remember { mutableStateOf("") }
    val locked = !viewModel.canLeave()
    BackHandler(enabled = locked) {}
    val cancel = {
        viewModel.cancel()
        onBack()
    }

    LaunchedEffect(state.clearPassphrase) {
        if (state.clearPassphrase) {
            passphrase = ""
            viewModel.clearPassphraseHandled()
        }
    }
    LaunchedEffect(state.stopped) { if (state.stopped) onBack() }

    FormScaffold(title = copy.title, onBack = onBack.takeUnless { locked }) {
        when (val stage = state.stage) {
            DeletionStage.Form, DeletionStage.Working -> {
                ConfirmationStage(
                    copy = copy,
                    state = state,
                    passphrase = passphrase,
                    exporting = export == ExportState.Exporting,
                    exportFailed = export == ExportState.Failed,
                    onPassphrase = { passphrase = it },
                    onExport = viewModel.exporter::export,
                    onConfirm = { viewModel.start(passphrase) },
                    onCancel = cancel,
                )
            }

            is DeletionStage.Retry -> {
                Text(stage.message, modifier = Modifier.testTag("delete-all-data-status"))
                Button(
                    onClick = viewModel::continueDeletion,
                    modifier = Modifier.fillMaxWidth().testTag("delete-all-data-retry"),
                ) {
                    Text(stage.retryLabel)
                }
                CancelButton(stage.cancelLabel, cancel)
            }

            is DeletionStage.ConfirmAnyway -> {
                Text(stage.message, modifier = Modifier.testTag("delete-all-data-status"))
                DestructiveButton(
                    label = stage.confirmLabel,
                    enabled = true,
                    tag = "delete-all-data-anyway",
                    onClick = viewModel::continueDeletion,
                )
                CancelButton(stage.cancelLabel, cancel)
            }
        }
    }
}

@Composable
private fun ColumnScope.ConfirmationStage(
    copy: DataDeletionConfirmationCopy,
    state: DeletionState,
    passphrase: String,
    exporting: Boolean,
    exportFailed: Boolean,
    onPassphrase: (String) -> Unit,
    onExport: () -> Unit,
    onConfirm: () -> Unit,
    onCancel: () -> Unit,
) {
    val working = state.stage == DeletionStage.Working
    copy.body.forEach { Text(it, style = MaterialTheme.typography.bodyMedium) }
    Text(
        copy.warning,
        style = MaterialTheme.typography.bodyMedium,
        fontWeight = FontWeight.Bold,
        color = MaterialTheme.colorScheme.error,
        modifier = Modifier.testTag("delete-all-data-warning"),
    )
    OutlinedButton(
        onClick = onExport,
        enabled = !exporting && !working,
        modifier = Modifier.fillMaxWidth().testTag("delete-all-data-export"),
    ) {
        Text(if (exporting) stringResource(R.string.export_progress) else copy.exportLabel)
    }
    if (exportFailed) {
        ErrorText(
            stringResource(R.string.export_failed),
            Modifier.testTag("delete-all-data-export-error"),
        )
    }
    Text(copy.passphrasePrompt, style = MaterialTheme.typography.bodyMedium)
    SecretField(
        value = passphrase,
        onValueChange = onPassphrase,
        label = copy.passphraseLabel,
        tag = "delete-all-data-passphrase",
        error = null,
        enabled = !working,
        imeAction = ImeAction.Go,
        onIme = { if (passphrase.isNotEmpty()) onConfirm() },
    )
    state.error?.let { ErrorText(it.resolve(), Modifier.testTag("delete-all-data-error")) }
    if (working) {
        Progress(copy.workingLabel)
    } else {
        DestructiveButton(
            label = copy.confirmLabel,
            enabled = passphrase.isNotEmpty(),
            tag = "delete-all-data-confirm",
            onClick = onConfirm,
        )
        CancelButton(copy.cancelLabel, onCancel)
    }
}

@Composable
private fun DestructiveButton(
    label: String,
    enabled: Boolean,
    tag: String,
    onClick: () -> Unit,
) {
    Button(
        onClick = onClick,
        enabled = enabled,
        colors =
            ButtonDefaults.buttonColors(
                containerColor = MaterialTheme.colorScheme.error,
                contentColor = MaterialTheme.colorScheme.onError,
            ),
        modifier = Modifier.fillMaxWidth().testTag(tag),
    ) {
        Text(label)
    }
}

@Composable
private fun CancelButton(
    label: String,
    onClick: () -> Unit,
) {
    OutlinedButton(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth().testTag("delete-all-data-cancel"),
    ) {
        Text(label)
    }
}
