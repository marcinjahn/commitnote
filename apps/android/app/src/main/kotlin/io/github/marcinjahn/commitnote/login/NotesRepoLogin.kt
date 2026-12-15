package io.github.marcinjahn.commitnote.login

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import io.github.marcinjahn.commitnote.R
import io.github.marcinjahn.commitnote.app.AppSession
import io.github.marcinjahn.commitnote.app.GettingInStep
import io.github.marcinjahn.commitnote.core.api.CoreErrorKind
import io.github.marcinjahn.commitnote.core.api.PassphraseStrengthResult
import io.github.marcinjahn.commitnote.core.api.ProviderView
import io.github.marcinjahn.commitnote.core.api.Secret
import io.github.marcinjahn.commitnote.core.runtime.CoreException
import io.github.marcinjahn.commitnote.share.copyToClipboard
import io.github.marcinjahn.commitnote.ui.ErrorText
import io.github.marcinjahn.commitnote.ui.FormScaffold
import io.github.marcinjahn.commitnote.ui.FormViewModel
import io.github.marcinjahn.commitnote.ui.PassphraseStrengthTracker
import io.github.marcinjahn.commitnote.ui.Progress
import io.github.marcinjahn.commitnote.ui.RememberSwitch
import io.github.marcinjahn.commitnote.ui.SecretField
import io.github.marcinjahn.commitnote.ui.StrengthMeter
import io.github.marcinjahn.commitnote.ui.UiText
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch

class NotesRepoLoginViewModel(
    private val session: AppSession,
) : FormViewModel() {
    private val strengthTracker = PassphraseStrengthTracker(session, viewModelScope)
    val strength: StateFlow<PassphraseStrengthResult?> = strengthTracker.strength

    private val mutableIdRejected = MutableStateFlow(false)

    /** True when the last attempt failed because no notes repo has the ID that was entered. */
    val idRejected: StateFlow<Boolean> = mutableIdRejected.asStateFlow()

    private val wrongPassphraseChannel = Channel<Unit>(Channel.CONFLATED)

    /** Emits when the passphrase that was entered did not open the notes repo. */
    val wrongPassphrase: Flow<Unit> = wrongPassphraseChannel.receiveAsFlow()

    fun passphraseChanged(passphrase: String) = strengthTracker.passphraseChanged(passphrase, "")

    fun modeChanged() {
        clearError()
        mutableIdRejected.value = false
        strengthTracker.passphraseChanged("", "")
    }

    fun create(
        provider: ProviderView,
        passphrase: String,
        repeated: String,
        remember: Boolean,
    ) {
        val invalid =
            when {
                passphrase.isEmpty() -> UiText.Resource(R.string.initialize_passphrase_blank)
                passphrase != repeated -> UiText.Resource(R.string.initialize_mismatch)
                else -> null
            }
        submit(invalid) {
            session.gettingIn.createNotesRepo(provider, Secret(passphrase), remember)
            null
        }
    }

    fun open(
        provider: ProviderView,
        notesRepoId: String,
        passphrase: String,
        remember: Boolean,
    ) {
        mutableIdRejected.value = false
        submit {
            try {
                session.gettingIn.openNotesRepo(
                    provider,
                    notesRepoId.trim(),
                    Secret(passphrase),
                    remember,
                )
            } catch (failure: CoreException) {
                when (failure.error.kind) {
                    CoreErrorKind.UNKNOWN_NOTES_REPO -> mutableIdRejected.value = true
                    CoreErrorKind.WRONG_PASSPHRASE -> wrongPassphraseChannel.trySend(Unit)
                }
                throw failure
            }
            null
        }
    }
}

/** Creates a notes repo or opens one by its ID, for a provider that has no access token. */
@Composable
fun NotesRepoLogin(
    viewModel: NotesRepoLoginViewModel,
    provider: ProviderView,
    opensExisting: Boolean,
    initialError: String?,
    loading: String?,
) {
    val form by viewModel.form.collectAsStateWithLifecycle()
    var creating by rememberSaveable { mutableStateOf(!opensExisting) }
    var rememberMe by rememberSaveable { mutableStateOf(true) }
    val error = form.error?.resolve() ?: initialError

    Text(
        stringResource(R.string.notes_repo_mode_label),
        style = MaterialTheme.typography.labelLarge,
    )
    SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
        listOf(
            Triple(true, R.string.notes_repo_mode_create, "notes-repo-mode-create"),
            Triple(false, R.string.notes_repo_mode_open, "notes-repo-mode-open"),
        ).forEachIndexed { index, (create, label, tag) ->
            SegmentedButton(
                selected = creating == create,
                onClick = {
                    if (creating != create) {
                        creating = create
                        viewModel.modeChanged()
                    }
                },
                enabled = !form.busy,
                shape = SegmentedButtonDefaults.itemShape(index, 2),
                modifier = Modifier.testTag(tag),
            ) {
                Text(stringResource(label))
            }
        }
    }
    if (creating) {
        CreateNotesRepoForm(viewModel, provider, rememberMe, { rememberMe = it }, error, loading)
    } else {
        OpenNotesRepoForm(viewModel, provider, rememberMe, { rememberMe = it }, error, loading)
    }
}

@Composable
private fun CreateNotesRepoForm(
    viewModel: NotesRepoLoginViewModel,
    provider: ProviderView,
    rememberMe: Boolean,
    onRememberMeChange: (Boolean) -> Unit,
    error: String?,
    loading: String?,
) {
    val form by viewModel.form.collectAsStateWithLifecycle()
    val strength by viewModel.strength.collectAsStateWithLifecycle()
    var passphrase by remember { mutableStateOf("") }
    var repeated by remember { mutableStateOf("") }
    val submit = { viewModel.create(provider, passphrase, repeated, rememberMe) }
    LaunchedEffect(passphrase) { viewModel.passphraseChanged(passphrase) }

    Text(
        stringResource(R.string.notes_repo_create_description),
        style = MaterialTheme.typography.bodyMedium,
    )
    SecretField(
        value = passphrase,
        onValueChange = { passphrase = it },
        label = stringResource(R.string.initialize_passphrase_label),
        tag = "notes-repo-passphrase-field",
        error = null,
        enabled = !form.busy,
        imeAction = ImeAction.Next,
        onIme = {},
        contentType = ContentType.NewPassword,
    )
    strength?.let { StrengthMeter(it) }
    SecretField(
        value = repeated,
        onValueChange = { repeated = it },
        label = stringResource(R.string.initialize_repeat_label),
        tag = "notes-repo-repeat-field",
        error = null,
        enabled = !form.busy,
        imeAction = ImeAction.Go,
        onIme = submit,
        contentType = ContentType.NewPassword,
    )
    NotesRepoFormFooter(
        rememberMe = rememberMe,
        onRememberMeChange = onRememberMeChange,
        busy = form.busy,
        error = error,
        progress = loading ?: stringResource(R.string.initialize_progress),
        action = stringResource(R.string.notes_repo_create_action),
        onSubmit = submit,
    )
}

@Composable
private fun OpenNotesRepoForm(
    viewModel: NotesRepoLoginViewModel,
    provider: ProviderView,
    rememberMe: Boolean,
    onRememberMeChange: (Boolean) -> Unit,
    error: String?,
    loading: String?,
) {
    val form by viewModel.form.collectAsStateWithLifecycle()
    val idRejected by viewModel.idRejected.collectAsStateWithLifecycle()
    var notesRepoId by rememberSaveable { mutableStateOf("") }
    var passphrase by remember { mutableStateOf("") }
    val canSubmit = notesRepoId.isNotBlank() && passphrase.isNotEmpty()
    val submit = {
        if (canSubmit) viewModel.open(provider, notesRepoId, passphrase, rememberMe)
    }
    LaunchedEffect(viewModel) { viewModel.wrongPassphrase.collect { passphrase = "" } }

    OutlinedTextField(
        value = notesRepoId,
        onValueChange = { notesRepoId = it },
        label = { Text(stringResource(R.string.notes_repo_id_label)) },
        singleLine = true,
        enabled = !form.busy,
        isError = idRejected,
        supportingText = {
            if (idRejected && error != null) {
                Text(error, modifier = Modifier.testTag("login-error"))
            } else {
                Text(stringResource(R.string.notes_repo_id_hint))
            }
        },
        keyboardOptions =
            KeyboardOptions(
                capitalization = KeyboardCapitalization.None,
                autoCorrectEnabled = false,
                keyboardType = KeyboardType.Ascii,
                imeAction = ImeAction.Next,
            ),
        modifier =
            Modifier
                .fillMaxWidth()
                .semantics { contentType = ContentType.Username }
                .testTag("notes-repo-id-field"),
    )
    SecretField(
        value = passphrase,
        onValueChange = { passphrase = it },
        label = stringResource(R.string.passphrase_label),
        tag = "notes-repo-passphrase-field",
        error = null,
        enabled = !form.busy,
        imeAction = ImeAction.Go,
        onIme = { submit() },
    )
    NotesRepoFormFooter(
        rememberMe = rememberMe,
        onRememberMeChange = onRememberMeChange,
        busy = form.busy,
        error = error.takeUnless { idRejected },
        progress = loading ?: stringResource(R.string.login_checking),
        action = stringResource(R.string.notes_repo_open_action),
        onSubmit = { submit() },
        actionEnabled = canSubmit,
    )
}

@Composable
private fun NotesRepoFormFooter(
    rememberMe: Boolean,
    onRememberMeChange: (Boolean) -> Unit,
    busy: Boolean,
    error: String?,
    progress: String,
    action: String,
    onSubmit: () -> Unit,
    actionEnabled: Boolean = true,
) {
    RememberSwitch(checked = rememberMe, onCheckedChange = onRememberMeChange, enabled = !busy)
    error?.let { ErrorText(it, modifier = Modifier.testTag("login-error")) }
    if (busy) {
        Progress(progress)
    } else {
        Button(
            onClick = onSubmit,
            enabled = actionEnabled,
            modifier = Modifier.fillMaxWidth().testTag("notes-repo-button"),
        ) {
            Text(action)
        }
    }
}

/** Shows the ID of the notes repo that was just created, which the session already runs. */
@Composable
fun NotesRepoCreatedScreen(
    session: AppSession,
    step: GettingInStep.NotesRepoCreated,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val snackbar = remember { SnackbarHostState() }
    val copied = stringResource(R.string.notes_repo_copied)

    FormScaffold(
        title = stringResource(R.string.notes_repo_created_title),
        onBack = null,
        snackbar = snackbar,
    ) {
        Text(
            stringResource(R.string.notes_repo_id_label),
            style = MaterialTheme.typography.labelLarge,
        )
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            SelectionContainer(modifier = Modifier.weight(1f)) {
                Text(
                    step.notesRepoId,
                    style =
                        MaterialTheme.typography.bodyLarge.copy(fontFamily = FontFamily.Monospace),
                    modifier = Modifier.testTag("notes-repo-id"),
                )
            }
            OutlinedButton(
                onClick = {
                    context.copyToClipboard(step.notesRepoId, sensitive = true)
                    scope.launch { snackbar.showSnackbar(copied) }
                },
                modifier = Modifier.testTag("notes-repo-copy-button"),
            ) {
                Text(stringResource(R.string.notes_repo_copy))
            }
        }
        Text(
            stringResource(R.string.notes_repo_warning),
            style = MaterialTheme.typography.bodyMedium,
        )
        Button(
            onClick = { session.launchInSession { session.gettingIn.finishNotesRepoCreation() } },
            modifier = Modifier.fillMaxWidth().testTag("notes-repo-continue-button"),
        ) {
            Text(stringResource(R.string.action_continue))
        }
    }
}
