<script lang="ts">
  import type {
    LoginError,
    LoginResult,
    LoginStep,
    NotesRepoTarget,
    PendingInitialization,
    RepositoryListResult,
    RepositoryState,
    UnlockResult,
  } from "../../login/login";
  import {
    isTransient,
    listRepositories,
    repositoryLabel,
  } from "../../login/login";
  import type { Session } from "../../session/session";
  import type { StorageAdapter } from "../../forge/storage-adapter";
  import type { ProviderId } from "../../forge/provider-id";
  import type {
    StorageProvider,
    RepositorySummary,
  } from "../../forge/storage-provider";
  import { inputKindAttributes } from "../../input-kind/input-kind";
  import { tick, untrack } from "svelte";
  import {
    DEFAULT_ACCESS_TOKEN_HINT,
    describeLoginError,
    describeLoginStep,
    describeSetUp,
    FOREIGN_REPOSITORY_HINT,
    FOREIGN_REPOSITORY_HINT_LINK,
    GENERIC_LOGIN_ERROR,
    PUBLIC_REPOSITORY_WARNING,
  } from "./login-messages";
  import { providerWording } from "../provider-wording";
  import { rawSettingsOf } from "../../settings/settings";
  import { resolveEffectiveSettings } from "../../settings/setting-scope";
  import type { DeviceSettingsStore } from "../../settings/device-settings-store";
  import type { AccentColorId } from "../../settings/accent-palette";
  import type { ColorModeId } from "../../settings/color-mode";
  import { getStandalone } from "../standalone-context";
  import UnlockForm from "./UnlockForm.svelte";
  import CreateNotesRepoForm from "./CreateNotesRepoForm.svelte";
  import Wordmark from "../wordmark/Wordmark.svelte";
  import { LOGIN_TAB_TITLE, tabTitle } from "../../app/tab-title";

  interface Props {
    providers: readonly StorageProvider[];
    initialRepoUrl: string;
    initialProviderId?: string | null;
    initialError?: LoginError | null;
    inspect: (
      repository: RepositorySummary,
      accessToken: string,
    ) => Promise<RepositoryState>;
    unlock: (
      target: NotesRepoTarget,
      passphrase: string,
      onStep: (step: LoginStep) => void,
    ) => Promise<UnlockResult>;
    initialize: (
      pending: PendingInitialization,
      passphrase: string,
      onStep: (step: LoginStep) => void,
    ) => Promise<LoginResult>;
    onLoggedIn: (result: {
      session: Session;
      adapter: StorageAdapter;
      rememberMe: boolean;
    }) => void;
    onAccentColor: (id: AccentColorId) => void;
    onColorMode: (id: ColorModeId) => void;
    deviceSettingsStore: DeviceSettingsStore;
    belowInstallBar?: boolean;
    unsavedNote?: { name: string; body: string } | null;
  }

  const {
    providers,
    initialRepoUrl,
    initialProviderId = null,
    initialError = null,
    inspect,
    unlock,
    initialize,
    belowInstallBar = false,
    unsavedNote = null,
    onLoggedIn,
    onAccentColor,
    onColorMode,
    deviceSettingsStore,
  }: Props = $props();

  type TokenError =
    | { readonly kind: "message"; readonly text: string }
    | { readonly kind: "noRepositories" };

  /** `error: null` stands for an unexpected failure. */
  type Inspection =
    | { readonly kind: "checking" }
    | Exclude<RepositoryState, { kind: "unusable" }>
    | { readonly kind: "unusable"; readonly error: LoginError | null };

  let providerId = $state(
    untrack(
      () => (providers.find((p) => p.id === initialProviderId) ?? providers[0]).id,
    ),
  );
  let accessToken = $state("");
  let repositories = $state.raw<RepositorySummary[] | null>(null);
  let selectedRepoUrl = $state("");
  let listing = $state(false);
  let tokenError = $state.raw<TokenError | null>(
    untrack(() =>
      initialError
        ? {
            kind: "message",
            text: describeLoginError(
              initialError,
              providerWording(
                providers.find((p) => p.id === initialProviderId) ?? providers[0],
              ),
            ),
          }
        : null,
    ),
  );

  $effect(() => tabTitle.override(LOGIN_TAB_TITLE));

  let inspection = $state.raw<Inspection | null>(null);

  let deviceRecord = $state.raw(untrack(() => deviceSettingsStore.read()));

  $effect(() => {
    deviceRecord = deviceSettingsStore.read();
    return deviceSettingsStore.subscribe(() => {
      deviceRecord = deviceSettingsStore.read();
    });
  });

  $effect(() => {
    const repoSettings =
      inspection?.kind === "notesRepo"
        ? rawSettingsOf(inspection.target.config.settings)
        : null;
    const effective = resolveEffectiveSettings(repoSettings ?? {}, deviceRecord);
    onAccentColor(effective.settings.accentColor);
    if (repoSettings !== null || effective.scopes.colorMode === "device")
      onColorMode(effective.settings.colorMode);
  });
  let inspectedRepository = $state.raw<RepositorySummary | null>(null);
  let inspectionRun = 0;

  let passphrase = $state("");
  let repeatedPassphrase = $state("");
  let passphrasesDiffer = $state(false);
  const standalone = getStandalone();
  let rememberMe = $state(false);
  let submitting = $state(false);
  let step = $state<LoginStep | null>(null);
  let formError = $state<string | null>(null);

  let repositorySelect = $state<HTMLSelectElement | null>(null);
  let passphraseForm = $state<{ focus(): void } | null>(null);

  const provider = $derived(
    providers.find((p) => p.id === providerId) ?? providers[0],
  );
  const wording = $derived(providerWording(provider));
  const accessTokenLogin = $derived(
    provider.loginMethod.kind === "access-token-and-repository"
      ? provider.loginMethod
      : null,
  );
  const tokenCreationUrl = $derived(
    accessTokenLogin?.accessTokenCreationUrl(new Date()),
  );
  const repositoryCreationUrl = $derived(
    accessTokenLogin?.repositoryCreationUrl(),
  );
  const username = $derived(
    inspectedRepository === null
      ? ""
      : repositoryLabel(inspectedRepository.coordinates),
  );

  function resetInspection(): void {
    inspectionRun++;
    inspection = null;
    inspectedRepository = null;
    passphrase = "";
    repeatedPassphrase = "";
    passphrasesDiffer = false;
    formError = null;
    step = null;
  }

  function forgetRepositories(): void {
    repositories = null;
    selectedRepoUrl = "";
    resetInspection();
  }

  function selectProvider(id: ProviderId): void {
    if (id === providerId) return;
    providerId = id;
    accessToken = "";
    tokenError = null;
    forgetRepositories();
  }

  function preselectedRepoUrl(listed: readonly RepositorySummary[]): string {
    const remembered = listed.find(
      (r) => r.url.toLowerCase() === initialRepoUrl.trim().toLowerCase(),
    );
    if (remembered) return remembered.url;
    return listed.length === 1 ? listed[0].url : "";
  }

  function canMoveFocus(): boolean {
    const active = document.activeElement;
    return (
      active === null || active === document.body || active === repositorySelect
    );
  }

  async function inspectSelected(): Promise<void> {
    const repository = repositories?.find((r) => r.url === selectedRepoUrl);
    if (repository === undefined) return;
    resetInspection();
    const run = inspectionRun;
    inspection = { kind: "checking" };
    inspectedRepository = repository;

    let state: Inspection;
    try {
      state = await inspect(repository, accessToken);
    } catch (e) {
      console.error(e);
      state = { kind: "unusable", error: null };
    }
    if (run !== inspectionRun) return;
    inspection = state;

    await tick();
    if (run !== inspectionRun || !canMoveFocus()) return;
    if (state.kind === "unusable") {
      repositorySelect?.focus();
    } else {
      passphraseForm?.focus();
    }
  }

  function handleRepositoryChange(event: Event): void {
    selectedRepoUrl = (event.currentTarget as HTMLSelectElement).value;
    void inspectSelected();
  }

  async function handleTokenSubmit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (accessTokenLogin === null) return;
    if (accessToken.trim() === "") {
      tokenError = { kind: "message", text: "Enter the access token." };
      return;
    }

    forgetRepositories();
    tokenError = null;
    listing = true;
    let result: RepositoryListResult;
    try {
      result = await listRepositories(accessTokenLogin, accessToken);
    } catch (e) {
      console.error(e);
      tokenError = { kind: "message", text: GENERIC_LOGIN_ERROR };
      return;
    } finally {
      listing = false;
    }

    if (result.kind === "failed") {
      tokenError = {
        kind: "message",
        text: describeLoginError(result.error, wording),
      };
      return;
    }
    if (result.repositories.length === 0) {
      tokenError = { kind: "noRepositories" };
      return;
    }

    repositories = result.repositories;
    selectedRepoUrl = preselectedRepoUrl(result.repositories);
    await tick();
    repositorySelect?.focus();
    if (selectedRepoUrl !== "") {
      void inspectSelected();
    }
  }

  async function submit(action: () => Promise<UnlockResult>): Promise<void> {
    formError = null;
    step = null;
    submitting = true;
    let result: UnlockResult;
    try {
      result = await action();
    } catch (e) {
      console.error(e);
      formError = GENERIC_LOGIN_ERROR;
      return;
    } finally {
      submitting = false;
    }

    if (result.kind === "loggedIn") {
      onLoggedIn({
        session: result.session,
        adapter: result.adapter,
        rememberMe: standalone || rememberMe,
      });
      return;
    }

    if (result.error.kind === "wrongPassphrase") {
      if (result.target !== undefined) {
        inspection = { kind: "notesRepo", target: result.target };
      }
      formError = describeLoginError(result.error, wording);
      passphrase = "";
      await tick();
      passphraseForm?.focus();
    } else if (isTransient(result.error)) {
      formError = describeLoginError(result.error, wording);
    } else {
      inspection = { kind: "unusable", error: result.error };
    }
  }

  function onStep(s: LoginStep): void {
    step = s;
  }

  async function handleUnlock(): Promise<void> {
    if (inspection?.kind !== "notesRepo") return;
    if (passphrase.trim() === "") {
      formError = "Enter the passphrase.";
      return;
    }
    const { target } = inspection;
    const entered = passphrase;
    await submit(() => unlock(target, entered, onStep));
  }

  async function handleSetUp(): Promise<void> {
    if (inspection?.kind !== "uninitialized") return;
    passphrasesDiffer = false;
    if (passphrase.trim() === "") {
      formError = "Create a passphrase.";
      return;
    }
    if (repeatedPassphrase !== passphrase) {
      formError = null;
      passphrasesDiffer = true;
      return;
    }
    const { pending } = inspection;
    const entered = passphrase;
    await submit(() => initialize(pending, entered, onStep));
  }

  function canCheckAgain(error: LoginError | null): boolean {
    return error?.kind !== "unauthorized";
  }
</script>

{#snippet newRepositoryNote()}
  No notes repo yet?
  <a href={repositoryCreationUrl} target="_blank" rel="noopener noreferrer"
    >Create an empty private repository</a
  > first, then give the token access to it.
{/snippet}

{#snippet progress(label: string)}
  <div role="status" class="step-progress">
    <progress></progress>
    <span>{label}</span>
  </div>
{/snippet}

{#snippet passphraseFormFooter()}
  {#if standalone}
    <p class="field-hint">You stay logged in on this device until you log out.</p>
  {:else}
    <div>
      <label class="checkbox-field">
        <input
          type="checkbox"
          bind:checked={rememberMe}
          disabled={submitting}
          aria-describedby="login-remember-me-hint"
        />
        Remember me
      </label>
      <p id="login-remember-me-hint" class="field-hint">
        Keeps your access token and keys in this browser until you log out. Use
        only on your own device.
      </p>
    </div>
  {/if}

  {#if submitting}
    {@render progress(describeLoginStep(step ?? "derivingKeys"))}
  {/if}

  {#if formError !== null}
    <p id="login-form-error" role="alert" class="alert-error">{formError}</p>
  {/if}
{/snippet}

<main class="login-shell window-drag" class:below-install-bar={belowInstallBar}>
  <div class="login-card">
    <Wordmark element="h1" />
    <p class="login-tagline">
      Encrypted markdown notes in your own git repository.
    </p>

    <form onsubmit={handleTokenSubmit}>
      {#if providers.length > 1}
        <fieldset class="provider-picker" disabled={listing || submitting}>
          <legend>Git host</legend>
          <div class="provider-options">
            {#each providers as option (option.id)}
              <label class="provider-option">
                <input
                  type="radio"
                  name="login-provider"
                  value={option.id}
                  checked={option.id === providerId}
                  onchange={() => selectProvider(option.id)}
                />
                <span>{option.name}</span>
              </label>
            {/each}
          </div>
        </fieldset>
      {/if}

      {#if accessTokenLogin !== null}
        <div class="field">
          <label for="login-access-token">Access token</label>
          <input
            id="login-access-token"
            type="password"
            {...inputKindAttributes("verbatim")}
            autocomplete="off"
            bind:value={accessToken}
            oninput={forgetRepositories}
            disabled={listing || submitting}
            aria-invalid={tokenError !== null ? "true" : undefined}
            aria-describedby={tokenError !== null
              ? "login-access-token-hint login-access-token-error"
              : "login-access-token-hint"}
          />
          <p id="login-access-token-hint" class="field-hint">
            {accessTokenLogin.accessTokenHint ?? DEFAULT_ACCESS_TOKEN_HINT}
          <a href={tokenCreationUrl} target="_blank" rel="noopener noreferrer"
            >Create a token on {provider.name}</a
          > with these settings filled in, then choose the repository there.
        </p>
        <p class="field-hint">{@render newRepositoryNote()}</p>
      </div>

      {#if listing}
        {@render progress(describeLoginStep("listingRepositories"))}
      {/if}

      {#if tokenError?.kind === "message"}
        <p id="login-access-token-error" role="alert" class="alert-error">
          {tokenError.text}
        </p>
      {:else if tokenError?.kind === "noRepositories"}
        <div
          id="login-access-token-error"
          role="alert"
          class="alert-error"
        >
          <p>
            This access token has no access to any repository. Edit it on {provider.name}
            and add your notes repository.
          </p>
          <p>{@render newRepositoryNote()}</p>
        </div>
      {/if}

      {#if repositories === null}
        <button type="submit" class="button button-primary" disabled={listing}>
          Continue
        </button>
        {/if}
      {/if}
    </form>

    {#if accessTokenLogin !== null}
      {#if repositories !== null}
        <div class="field">
          <label for="login-repository">Repository</label>
          <select
            id="login-repository"
            bind:this={repositorySelect}
            bind:value={selectedRepoUrl}
            onchange={handleRepositoryChange}
            disabled={submitting}
            aria-describedby="login-repository-hint"
          >
            {#if selectedRepoUrl === ""}
              <option value="" disabled>Choose a repository</option>
            {/if}
            {#each repositories as repository (repository.url)}
              <option value={repository.url}>
                {repositoryLabel(repository.coordinates)}
              </option>
            {/each}
          </select>
          <p id="login-repository-hint" class="field-hint">
            Repositories this access token can open. Pick your notes repo, or an
            empty one to start a new notes repo.
          </p>
        </div>
      {/if}
    {/if}

    {#if inspection?.kind === "checking"}
      {@render progress(describeLoginStep("checkingRepository"))}
    {:else if inspection?.kind === "unusable"}
      <div class="repository-problem">
        <p role="alert" class="alert-error">
          {inspection.error === null
            ? GENERIC_LOGIN_ERROR
            : describeLoginError(inspection.error, wording)}
        </p>
        {#if inspection.error?.kind === "foreign" && repositoryCreationUrl !== undefined}
          {@const [beforeLink, afterLink] = FOREIGN_REPOSITORY_HINT.split(
            FOREIGN_REPOSITORY_HINT_LINK,
          )}
          <p class="field-hint">
            {beforeLink}<a
              href={repositoryCreationUrl}
              target="_blank"
              rel="noopener noreferrer">{FOREIGN_REPOSITORY_HINT_LINK}</a
            >{afterLink}
          </p>
        {/if}
        {#if canCheckAgain(inspection.error)}
          <button type="button" class="button" onclick={inspectSelected}>
            Check again
          </button>
        {/if}
      </div>
    {:else if inspection !== null}
      {#if inspectedRepository !== null && !inspectedRepository.private}
        <p role="note" class="alert-warning">{PUBLIC_REPOSITORY_WARNING}</p>
      {/if}

      {#if inspection.kind === "notesRepo"}
        <UnlockForm
          bind:this={passphraseForm}
          bind:passphrase
          {username}
          busy={submitting}
          invalid={formError !== null}
          onsubmit={() => void handleUnlock()}
        >
          {@render passphraseFormFooter()}
        </UnlockForm>
      {:else}
        <CreateNotesRepoForm
          bind:this={passphraseForm}
          bind:passphrase
          bind:repeatedPassphrase
          mismatch={passphrasesDiffer}
          {username}
          description={describeSetUp(inspection.pending)}
          busy={submitting}
          onsubmit={() => void handleSetUp()}
        >
          {@render passphraseFormFooter()}
        </CreateNotesRepoForm>
      {/if}
    {/if}
    {#if unsavedNote !== null}
      <section class="unsaved-note" aria-labelledby="unsaved-note-heading">
        <h2 id="unsaved-note-heading">Unsaved note</h2>
        <p class="unsaved-note-hint">
          This note is not saved yet. It opens as a new note after you log in.
        </p>
        {#if unsavedNote.name !== ""}
          <p class="unsaved-note-name">{unsavedNote.name}</p>
        {/if}
        <p class="unsaved-note-body">{unsavedNote.body}</p>
      </section>
    {/if}
  </div>
</main>

<style>
  .login-shell {
    flex: 1 0 auto;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--color-background);
    --login-top-inset: env(safe-area-inset-top);
    padding: calc(var(--space-5) + var(--login-top-inset)) calc(var(--space-4) + env(safe-area-inset-right)) var(--space-5) calc(var(--space-4) + env(safe-area-inset-left));
  }

  .login-shell.below-install-bar {
    --login-top-inset: 0px;
  }

  .login-card {
    width: 100%;
    max-width: var(--login-card-width);
    display: grid;
    gap: var(--space-4);
    background: var(--color-surface-raised);
    border: var(--hairline) solid var(--color-border);
    border-radius: var(--radius);
    padding: var(--space-5);
    box-shadow: var(--shadow-2);
  }

  .login-tagline {
    margin: 0;
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
  }

  .unsaved-note {
    display: grid;
    gap: var(--space-2);
    border-top: var(--hairline) solid var(--color-border);
    padding-top: var(--space-4);
  }

  .unsaved-note h2 {
    margin: 0;
    font-size: var(--font-size-base);
  }

  .unsaved-note p {
    margin: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    user-select: text;
  }

  .unsaved-note .unsaved-note-hint {
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
  }

  .unsaved-note .unsaved-note-name {
    font-weight: 600;
  }

  .unsaved-note .unsaved-note-body {
    max-height: 12rem;
    overflow-y: auto;
  }

  form {
    display: grid;
    gap: var(--space-4);
  }

  div.alert-error {
    display: grid;
    gap: var(--space-2);
  }

  div.alert-error p {
    margin: 0;
  }

  .repository-problem {
    display: grid;
    gap: var(--space-3);
    justify-items: start;
  }

  .repository-problem p {
    margin: 0;
  }

  .step-progress {
    display: grid;
    gap: var(--space-1);
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
  }

  .step-progress progress {
    width: 100%;
    height: var(--space-1);
  }

  .provider-picker {
    display: grid;
    gap: var(--space-1);
    min-width: 0;
    margin: 0;
    padding: 0;
    border: none;
  }

  .provider-picker legend {
    padding: 0;
    margin-bottom: var(--space-1);
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-medium);
  }

  .provider-options {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(7.5rem, 1fr));
    gap: var(--space-1);
  }

  .provider-option {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: var(--touch-target);
    padding: 0 var(--space-2);
    border: var(--hairline) solid var(--color-border-strong);
    border-radius: var(--radius);
    background: var(--color-surface-raised);
    font-weight: var(--font-weight-medium);
    text-align: center;
    overflow-wrap: anywhere;
    cursor: pointer;
    transition:
      background-color var(--motion-duration) var(--motion-easing),
      border-color var(--motion-duration) var(--motion-easing);
  }

  @media (hover: hover) {
    .provider-option:hover {
      border-color: var(--color-text);
    }
  }

  .provider-option:has(input:checked) {
    background: var(--color-ink);
    border-color: var(--color-ink);
    color: var(--color-on-ink);
  }

  .provider-option:has(input:focus-visible) {
    outline: 2px solid var(--color-focus);
    outline-offset: 2px;
  }

  .provider-option input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    cursor: pointer;
  }

  fieldset:disabled .provider-option {
    cursor: default;
    opacity: 0.6;
  }

  form > .button-primary {
    width: 100%;
  }

  @media (max-width: 767px) {
    .login-shell {
      padding: var(--space-4) var(--space-3);
    }

    .login-card {
      border: none;
      box-shadow: none;
    }
  }

  @media (display-mode: window-controls-overlay) {
    .login-shell {
      padding-top: max(
        calc(var(--space-5) + var(--login-top-inset)),
        calc(env(titlebar-area-y, 0px) + env(titlebar-area-height, 0px))
      );
    }
  }
</style>
