package io.github.marcinjahn.commitnote.app

import io.github.marcinjahn.commitnote.core.api.CoreCommands
import io.github.marcinjahn.commitnote.core.api.LoginCreateNotesRepoParams
import io.github.marcinjahn.commitnote.core.api.LoginCreateNotesRepoResult
import io.github.marcinjahn.commitnote.core.api.LoginInspectRepositoryParams
import io.github.marcinjahn.commitnote.core.api.LoginInspectRepositoryResult
import io.github.marcinjahn.commitnote.core.api.LoginListRepositoriesParams
import io.github.marcinjahn.commitnote.core.api.LoginOpenNotesRepoParams
import io.github.marcinjahn.commitnote.core.api.PassphraseParams
import io.github.marcinjahn.commitnote.core.api.ProviderId
import io.github.marcinjahn.commitnote.core.api.ProviderView
import io.github.marcinjahn.commitnote.core.api.Secret
import io.github.marcinjahn.commitnote.core.runtime.services.RepositoryCoordinates
import io.github.marcinjahn.commitnote.host.PersistableRememberedSession
import kotlinx.coroutines.flow.MutableStateFlow

/** What it takes to open a repository again without asking for the access token. */
class Credentials(
    val coordinates: RepositoryCoordinates,
    val accessToken: Secret,
    /** Null exactly when [coordinates] is a notes repo. */
    val repositoryUrl: String?,
)

/**
 * The steps from an access token to an unlocked repository. Each method moves the session phase
 * to the next step; a [io.github.marcinjahn.commitnote.core.runtime.CoreException] it throws
 * belongs next to the field that caused it.
 */
class GettingIn internal constructor(
    private val session: AppSession,
    private val phase: MutableStateFlow<SessionPhase>,
    private val rememberedSession: PersistableRememberedSession,
) {
    private var provider: ProviderId? = null
    private var accessToken: Secret? = null

    private val step: GettingInStep?
        get() = (phase.value as? SessionPhase.GettingIn)?.step

    /** Returns false when the token can open no repository at all. */
    suspend fun listRepositories(
        provider: ProviderView,
        accessToken: Secret,
    ): Boolean {
        val login = startLogin() ?: return true
        val repositories =
            session
                .send(
                    CoreCommands.loginListRepositories,
                    LoginListRepositoriesParams(provider.id, accessToken),
                ).repositories
        if (repositories.isEmpty()) return false
        this.provider = provider.id
        this.accessToken = accessToken
        val single = repositories.singleOrNull()
        if (single != null) {
            inspect(single.url, previous = login)
        } else {
            show(GettingInStep.RepositoryPicker(provider, repositories, previous = login))
        }
        return true
    }

    suspend fun chooseRepository(url: String) {
        val picker = step as? GettingInStep.RepositoryPicker ?: return
        inspect(url, previous = picker)
    }

    suspend fun checkAgain() {
        val unusable = step as? GettingInStep.Unusable ?: return
        inspect(unusable.repository.url, unusable.previous)
    }

    suspend fun unlock(
        passphrase: Secret,
        remember: Boolean,
    ) {
        if (step !is GettingInStep.Unlock) return
        rememberedSession.setPersist(remember)
        session.send(CoreCommands.loginUnlock, PassphraseParams(passphrase))
        enterUnlocked()
    }

    suspend fun initialize(
        passphrase: Secret,
        remember: Boolean,
    ) {
        if (step !is GettingInStep.Initialize) return
        rememberedSession.setPersist(remember)
        session.send(CoreCommands.loginInitialize, PassphraseParams(passphrase))
        enterUnlocked()
    }

    /** Creates a notes repo; its session is running, so the ID is shown before the notes are. */
    suspend fun createNotesRepo(
        provider: ProviderView,
        passphrase: Secret,
        remember: Boolean,
    ) {
        if (startLogin() == null) return
        rememberedSession.setPersist(remember)
        val created =
            session.send(
                CoreCommands.loginCreateNotesRepo,
                LoginCreateNotesRepoParams(provider.id, passphrase),
            )
        when (created) {
            is LoginCreateNotesRepoResult.Done -> {
                show(GettingInStep.NotesRepoCreated(created.notesRepoId))
            }
        }
    }

    suspend fun openNotesRepo(
        provider: ProviderView,
        notesRepoId: String,
        passphrase: Secret,
        remember: Boolean,
    ) {
        if (startLogin() == null) return
        signInToNotesRepo(provider.id, notesRepoId, passphrase, remember)
    }

    suspend fun finishNotesRepoCreation() {
        if (step !is GettingInStep.NotesRepoCreated) return
        enterUnlocked()
    }

    /** Returns false when there is no earlier step. */
    fun back(): Boolean {
        val previous = step?.previous ?: return false
        show(previous)
        return true
    }

    /** Back to the first step that does not depend on the chosen repository. */
    fun chooseAnotherRepository() {
        var target = step?.previous ?: return
        while (target !is GettingInStep.RepositoryPicker && target !is GettingInStep.Login) {
            target = target.previous ?: return
        }
        show(target)
    }

    internal suspend fun open(
        credentials: Credentials,
        passphrase: Secret,
        remember: Boolean,
    ) {
        when (val coordinates = credentials.coordinates) {
            is RepositoryCoordinates.Repository -> {
                openRepository(coordinates, credentials, passphrase, remember)
            }

            is RepositoryCoordinates.NotesRepo -> {
                signInToNotesRepo(
                    coordinates.provider,
                    coordinates.notesRepoId,
                    passphrase,
                    remember,
                )
            }
        }
    }

    private suspend fun signInToNotesRepo(
        provider: ProviderId,
        notesRepoId: String,
        passphrase: Secret,
        remember: Boolean,
    ) {
        rememberedSession.setPersist(remember)
        session.send(
            CoreCommands.loginOpenNotesRepo,
            LoginOpenNotesRepoParams(provider, notesRepoId, passphrase),
        )
        enterUnlocked()
    }

    private suspend fun openRepository(
        coordinates: RepositoryCoordinates.Repository,
        credentials: Credentials,
        passphrase: Secret,
        remember: Boolean,
    ) {
        provider = coordinates.provider
        accessToken = credentials.accessToken
        val result = inspectResult(checkNotNull(credentials.repositoryUrl))
        if (result !is LoginInspectRepositoryResult.NotesRepo) {
            show(stepFor(result, previous = session.loginStep(error = null)))
            return
        }
        rememberedSession.setPersist(remember)
        session.send(CoreCommands.loginUnlock, PassphraseParams(passphrase))
        enterUnlocked()
    }

    private suspend fun inspect(
        url: String,
        previous: GettingInStep,
    ) {
        show(stepFor(inspectResult(url), previous))
    }

    private suspend fun inspectResult(url: String): LoginInspectRepositoryResult =
        session.send(
            CoreCommands.loginInspectRepository,
            LoginInspectRepositoryParams(checkNotNull(provider), checkNotNull(accessToken), url),
        )

    private fun stepFor(
        result: LoginInspectRepositoryResult,
        previous: GettingInStep,
    ): GettingInStep =
        when (result) {
            is LoginInspectRepositoryResult.NotesRepo -> {
                GettingInStep.Unlock(result.repository, previous)
            }

            is LoginInspectRepositoryResult.Uninitialized -> {
                GettingInStep.Initialize(result.repository, result.setUpDescription, previous)
            }

            is LoginInspectRepositoryResult.Unusable -> {
                GettingInStep.Unusable(
                    result.repository,
                    result.error.message,
                    result.canCheckAgain,
                    result.foreignHint,
                    previous,
                )
            }
        }

    private suspend fun enterUnlocked() {
        accessToken = null
        session.enterUnlocked()
    }

    /** The login step with its notice dropped, which a login that starts makes obsolete. */
    private fun startLogin(): GettingInStep.Login? {
        val login = step as? GettingInStep.Login ?: return null
        if (login.notice == null) return login
        return login.copy(notice = null).also(::show)
    }

    private fun show(step: GettingInStep) {
        phase.value = SessionPhase.GettingIn(step)
    }
}
