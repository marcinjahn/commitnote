package io.github.marcinjahn.commitnote.login

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import io.github.marcinjahn.commitnote.R
import io.github.marcinjahn.commitnote.app.AppSession
import io.github.marcinjahn.commitnote.app.GettingInStep
import io.github.marcinjahn.commitnote.core.api.LoginMethodView
import io.github.marcinjahn.commitnote.core.api.ProviderView
import io.github.marcinjahn.commitnote.core.api.Secret
import io.github.marcinjahn.commitnote.ui.FormScaffold
import io.github.marcinjahn.commitnote.ui.FormViewModel
import io.github.marcinjahn.commitnote.ui.Progress
import io.github.marcinjahn.commitnote.ui.UiText
import io.github.marcinjahn.commitnote.ui.openUrl

class LoginViewModel(
    private val session: AppSession,
) : FormViewModel() {
    fun continueWith(
        provider: ProviderView,
        accessToken: String,
    ) {
        val token = accessToken.trim()
        submit(invalid = UiText.Resource(R.string.login_token_blank).takeIf { token.isEmpty() }) {
            if (session.gettingIn.listRepositories(provider, Secret(token))) {
                null
            } else {
                UiText.Resource(R.string.login_no_repositories, listOf(provider.name))
            }
        }
    }
}

@Composable
fun LoginScreen(
    session: AppSession,
    step: GettingInStep.Login,
) {
    val viewModel: LoginViewModel =
        viewModel(factory = viewModelFactory { initializer { LoginViewModel(session) } })
    val notesRepoViewModel: NotesRepoLoginViewModel =
        viewModel(factory = viewModelFactory { initializer { NotesRepoLoginViewModel(session) } })
    val form by viewModel.form.collectAsStateWithLifecycle()
    val notesRepoForm by notesRepoViewModel.form.collectAsStateWithLifecycle()
    val loading by session.loading.collectAsStateWithLifecycle()
    val context = LocalContext.current
    var providerId by rememberSaveable {
        mutableStateOf(
            (
                step.preferredProvider
                    ?: step.providers.firstOrNull()?.id
            )?.name,
        )
    }
    var token by rememberSaveable { mutableStateOf("") }
    val provider =
        step.providers.firstOrNull { it.id.name == providerId } ?: step.providers.firstOrNull()
            ?: return
    val login = provider.accessTokenLogin
    val error = form.error?.resolve() ?: step.error
    val submit = { viewModel.continueWith(provider, token) }
    val busy = form.busy || notesRepoForm.busy

    FormScaffold(title = stringResource(R.string.login_title), onBack = null) {
        if (step.providers.size > 1) {
            val storage = step.providers.any { it.loginMethod is LoginMethodView.NotesRepoId }
            Text(
                stringResource(
                    if (storage) R.string.login_storage_label else R.string.login_provider_label,
                ),
                style = MaterialTheme.typography.labelLarge,
            )
            SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
                step.providers.forEachIndexed { index, option ->
                    SegmentedButton(
                        selected = option.id == provider.id,
                        onClick = { providerId = option.id.name },
                        enabled = !busy,
                        shape = SegmentedButtonDefaults.itemShape(index, step.providers.size),
                        modifier = Modifier.testTag("provider-${option.id.name.lowercase()}"),
                    ) {
                        Text(option.name)
                    }
                }
            }
        }
        step.notice?.let {
            Text(
                it,
                style = MaterialTheme.typography.bodyMedium,
                modifier =
                    Modifier
                        .semantics { liveRegion = LiveRegionMode.Polite }
                        .testTag("login-notice"),
            )
        }
        if (login == null) {
            NotesRepoLogin(
                viewModel = notesRepoViewModel,
                provider = provider,
                opensExisting = step.preferredProvider == provider.id,
                initialError = step.error,
                loading = loading,
            )
            return@FormScaffold
        }
        Text(
            stringResource(R.string.login_token_link, provider.name),
            style = MaterialTheme.typography.bodyMedium,
        )
        OutlinedButton(onClick = { context.openUrl(login.accessTokenCreationUrl) }) {
            Text(stringResource(R.string.login_open_token_page))
        }
        OutlinedTextField(
            value = token,
            onValueChange = { token = it },
            label = { Text(stringResource(R.string.login_token_label)) },
            placeholder = { Text(login.accessTokenHint) },
            singleLine = true,
            enabled = !form.busy,
            isError = error != null,
            supportingText =
                error?.let {
                    {
                        Text(
                            it,
                            modifier = Modifier.testTag("login-error"),
                        )
                    }
                },
            visualTransformation = PasswordVisualTransformation(),
            keyboardOptions =
                KeyboardOptions(
                    keyboardType = KeyboardType.Password,
                    imeAction = ImeAction.Go,
                ),
            keyboardActions = KeyboardActions(onGo = { submit() }),
            modifier =
                Modifier
                    .fillMaxWidth()
                    .semantics { contentType = ContentType.Password }
                    .testTag("token-field"),
        )
        Text(
            stringResource(R.string.login_new_repository_note),
            style = MaterialTheme.typography.bodyMedium,
        )
        TextButton(onClick = { context.openUrl(login.repositoryCreationUrl) }) {
            Text(stringResource(R.string.login_create_repository))
        }
        if (form.busy) {
            Progress(loading ?: stringResource(R.string.login_listing))
        } else {
            Button(
                onClick = submit,
                modifier = Modifier.fillMaxWidth().testTag("continue-button"),
            ) {
                Text(stringResource(R.string.action_continue))
            }
        }
    }
}
