<script lang="ts">
  import { tick, untrack } from "svelte";
  import type { LoginResult, LoginStep } from "../../login/login";
  import type { CreateNotesRepoResult } from "../../login/notes-repo-id-login";
  import type { Session } from "../../session/session";
  import type { StorageAdapter } from "../../forge/storage-adapter";
  import { formatNotesRepoId } from "../../forge/native/notes-repo-id";
  import { inputKindAttributes } from "../../input-kind/input-kind";
  import type { ProviderWording } from "../provider-wording";
  import { getStandalone } from "../standalone-context";
  import { copyText } from "../share/copy-text";
  import { COPY_FAILED_TEXT } from "../share/share-messages";
  import {
    CREATE_NOTES_REPO_DESCRIPTION,
    describeLoginError,
    describeLoginStep,
    GENERIC_LOGIN_ERROR,
    NOTES_REPO_ID_WARNING,
    rememberMeHint,
  } from "./login-messages";
  import CreateNotesRepoForm from "./CreateNotesRepoForm.svelte";
  import LoginFormFooter from "./LoginFormFooter.svelte";

  type Mode = "create" | "open";

  const MODE_OPTIONS: readonly { readonly id: Mode; readonly label: string }[] = [
    { id: "create", label: "Create a notes repo" },
    { id: "open", label: "Open a notes repo" },
  ];

  interface Props {
    wording: ProviderWording;
    /** Opens an existing notes repo first, as for someone who logged in here before. */
    returning: boolean;
    /** Shown when the form opens, for a login that failed before it was shown. */
    initialError: string | null;
    rememberMe: boolean;
    /** True while a request runs or a created notes repo waits to be continued. */
    locked: boolean;
    createNotesRepo: (
      passphrase: string,
      onStep: (step: LoginStep) => void,
    ) => Promise<CreateNotesRepoResult>;
    openNotesRepo: (
      notesRepoId: string,
      passphrase: string,
      onStep: (step: LoginStep) => void,
    ) => Promise<LoginResult>;
    onLoggedIn: (result: {
      session: Session;
      adapter: StorageAdapter;
      rememberMe: boolean;
    }) => void;
  }

  let {
    wording,
    returning,
    initialError,
    rememberMe = $bindable(),
    locked = $bindable(),
    createNotesRepo,
    openNotesRepo,
    onLoggedIn,
  }: Props = $props();

  interface CreatedNotesRepo {
    readonly notesRepoId: string;
    readonly passphrase: string;
    readonly session: Session;
    readonly adapter: StorageAdapter;
  }

  const standalone = getStandalone();

  let mode = $state<Mode>(untrack(() => (returning ? "open" : "create")));
  let busyStep = $state<LoginStep | null>(null);
  let formError = $state<string | null>(untrack(() => initialError));
  let created = $state.raw<CreatedNotesRepo | null>(null);

  let createPassphrase = $state("");
  let repeatedPassphrase = $state("");
  let passphrasesDiffer = $state(false);

  let notesRepoId = $state("");
  let idError = $state<string | null>(null);
  let openPassphrase = $state("");
  let idInput = $state<HTMLInputElement | null>(null);
  let openPassphraseInput = $state<HTMLInputElement | null>(null);

  let createdIdInput = $state<HTMLInputElement | null>(null);
  let copyStatus = $state<string | null>(null);

  const busy = $derived(busyStep !== null);
  $effect(() => {
    locked = busy || created !== null;
  });

  function selectMode(next: Mode): void {
    if (next === mode) return;
    mode = next;
    createPassphrase = "";
    repeatedPassphrase = "";
    passphrasesDiffer = false;
    openPassphrase = "";
    idError = null;
    formError = null;
  }

  function onStep(step: LoginStep): void {
    busyStep = step;
  }

  async function handleCreate(): Promise<void> {
    passphrasesDiffer = false;
    if (createPassphrase.trim() === "") {
      formError = "Create a passphrase.";
      return;
    }
    if (repeatedPassphrase !== createPassphrase) {
      formError = null;
      passphrasesDiffer = true;
      return;
    }

    formError = null;
    busyStep = "derivingKeys";
    const passphrase = createPassphrase;
    let result: CreateNotesRepoResult;
    try {
      result = await createNotesRepo(passphrase, onStep);
    } catch (e) {
      console.error(e);
      formError = GENERIC_LOGIN_ERROR;
      return;
    } finally {
      busyStep = null;
    }

    if (result.kind === "failed") {
      formError = describeLoginError(result.error, wording);
      return;
    }
    created = {
      notesRepoId: formatNotesRepoId(result.notesRepoId),
      passphrase,
      session: result.session,
      adapter: result.adapter,
    };
    createPassphrase = "";
    repeatedPassphrase = "";
    await tick();
    createdIdInput?.focus();
  }

  async function copyNotesRepoId(): Promise<void> {
    if (created === null) return;
    if (await copyText(created.notesRepoId)) {
      copyStatus = "Copied.";
      return;
    }
    copyStatus = COPY_FAILED_TEXT;
    createdIdInput?.focus();
    createdIdInput?.select();
  }

  function continueToNotes(event: SubmitEvent): void {
    event.preventDefault();
    if (created === null) return;
    const { session, adapter } = created;
    onLoggedIn({ session, adapter, rememberMe: standalone || rememberMe });
  }

  async function handleOpen(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    idError = null;
    formError = null;
    if (notesRepoId.trim() === "") {
      idError = "Enter the notes repo ID.";
      idInput?.focus();
      return;
    }
    if (openPassphrase.trim() === "") {
      formError = "Enter the passphrase.";
      return;
    }

    busyStep = "checkingRepository";
    let result: LoginResult;
    try {
      result = await openNotesRepo(notesRepoId, openPassphrase, onStep);
    } catch (e) {
      console.error(e);
      formError = GENERIC_LOGIN_ERROR;
      return;
    } finally {
      busyStep = null;
    }

    if (result.kind === "loggedIn") {
      onLoggedIn({
        session: result.session,
        adapter: result.adapter,
        rememberMe: standalone || rememberMe,
      });
      return;
    }

    if (result.error.kind === "unknownNotesRepo") {
      idError = describeLoginError(result.error, wording);
      await tick();
      idInput?.focus();
      return;
    }
    formError = describeLoginError(result.error, wording);
    if (result.error.kind === "wrongPassphrase") {
      openPassphrase = "";
      await tick();
      openPassphraseInput?.focus();
    }
  }
</script>

{#if created === null}
  <fieldset class="provider-picker" disabled={busy}>
    <legend>Notes repo</legend>
    <div
      class="segmented-control"
      style:--segmented-control-count={MODE_OPTIONS.length}
      style:--segmented-control-option-min-width="9rem"
    >
      {#each MODE_OPTIONS as option (option.id)}
        <label class="segmented-control-option">
          <input
            type="radio"
            name="login-notes-repo-mode"
            value={option.id}
            checked={mode === option.id}
            onchange={() => selectMode(option.id)}
          />
          <span>{option.label}</span>
        </label>
      {/each}
    </div>
  </fieldset>
{/if}

{#if created !== null}
  <form onsubmit={continueToNotes}>
    <h2 class="notes-repo-id-heading">Your notes repo ID</h2>

    <div class="field">
      <label for="login-new-notes-repo-id">Notes repo ID</label>
      <div class="copy-row">
        <input
          id="login-new-notes-repo-id"
          type="text"
          name="username"
          autocomplete="username"
          readonly
          {...inputKindAttributes("verbatim")}
          value={created.notesRepoId}
          bind:this={createdIdInput}
        />
        <button type="button" class="button" onclick={() => void copyNotesRepoId()}>
          Copy
        </button>
      </div>
      <p role="status" class="field-hint copy-status">{copyStatus}</p>
    </div>

    <input
      class="visually-hidden"
      type="password"
      name="password"
      autocomplete="new-password"
      value={created.passphrase}
      readonly
      tabindex="-1"
      aria-hidden="true"
    />

    <p role="note" class="alert-warning">{NOTES_REPO_ID_WARNING}</p>

    <button type="submit" class="button button-primary">Continue</button>
  </form>
{:else if mode === "create"}
  <CreateNotesRepoForm
    bind:passphrase={createPassphrase}
    bind:repeatedPassphrase
    mismatch={passphrasesDiffer}
    username={null}
    submitLabel="Create notes repo"
    description={CREATE_NOTES_REPO_DESCRIPTION}
    {busy}
    onsubmit={() => void handleCreate()}
  >
    <LoginFormFooter
      {standalone}
      bind:rememberMe
      hint={rememberMeHint(wording)}
      busyLabel={busyStep === null ? null : describeLoginStep(busyStep)}
      error={formError}
    />
  </CreateNotesRepoForm>
{:else}
  <form onsubmit={handleOpen}>
    <div class="field">
      <label for="login-notes-repo-id">Notes repo ID</label>
      <input
        id="login-notes-repo-id"
        type="text"
        name="username"
        autocomplete="username"
        {...inputKindAttributes("verbatim")}
        required
        bind:this={idInput}
        bind:value={notesRepoId}
        disabled={busy}
        aria-invalid={idError !== null ? "true" : undefined}
        aria-describedby={idError !== null
          ? "login-notes-repo-id-hint login-notes-repo-id-error"
          : "login-notes-repo-id-hint"}
      />
      <p id="login-notes-repo-id-hint" class="field-hint">
        The ID shown when the notes repo was created.
      </p>
      {#if idError !== null}
        <p id="login-notes-repo-id-error" role="alert" class="alert-error">
          {idError}
        </p>
      {/if}
    </div>

    <div class="field">
      <label for="login-open-passphrase">Passphrase</label>
      <input
        id="login-open-passphrase"
        type="password"
        {...inputKindAttributes("verbatim")}
        autocomplete="current-password"
        bind:this={openPassphraseInput}
        bind:value={openPassphrase}
        disabled={busy}
        aria-invalid={formError !== null ? "true" : undefined}
        aria-describedby={formError !== null ? "login-form-error" : undefined}
      />
    </div>

    <LoginFormFooter
      {standalone}
      bind:rememberMe
      hint={rememberMeHint(wording)}
      busyLabel={busyStep === null ? null : describeLoginStep(busyStep)}
      error={formError}
    />

    <button type="submit" class="button button-primary" disabled={busy}>
      Open notes repo
    </button>
  </form>
{/if}

<style>
  form {
    display: grid;
    gap: var(--space-4);
  }

  form > .button-primary {
    width: 100%;
  }

  .notes-repo-id-heading {
    margin: 0;
    font-size: var(--font-size-base);
  }

  .copy-row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }

  .copy-row input {
    flex: 1 1 16rem;
    min-width: 0;
    font-size: var(--font-size-sm);
  }

  .copy-status {
    margin: 0;
  }
</style>
