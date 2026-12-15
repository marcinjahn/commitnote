<script lang="ts">
  import SettingRow from "./SettingRow.svelte";
  import { commandIcons } from "../browse/action-icons";
  import { IMPORTING_LABEL } from "../import/import-messages";
  import { NOTES_REPO_ID_WARNING } from "../login/login-messages";
  import {
    CHANGE_PASSPHRASE_LABEL,
    COPY_NOTES_REPO_ID_LABEL,
    DELETE_ALL_DATA_LABEL,
    EXPORT_NOTES_LABEL,
    EXPORTING_LABEL,
    IMPORT_NOTES_LABEL,
    NOTES_REPO_ID_LABEL,
  } from "./settings-messages";
  import type { DataSecurityActions } from "./data-security-actions";

  interface Props extends DataSecurityActions {
    notesRepoId: string | null;
    onCopyNotesRepoId: (id: string) => void;
  }

  const {
    exporting,
    exportDisabled,
    onExport,
    importing,
    importDisabled,
    onImportFiles,
    changePassphraseDisabled,
    onChangePassphrase,
    deleteAllDataDisabled,
    onDeleteAllData,
    notesRepoId,
    onCopyNotesRepoId,
  }: Props = $props();

  let importInput: HTMLInputElement | undefined = $state();

  function onImportChange(event: Event & { currentTarget: HTMLInputElement }) {
    const input = event.currentTarget;
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (files.length > 0) onImportFiles(files);
  }
</script>

{#if notesRepoId !== null}
  <SettingRow hint={NOTES_REPO_ID_WARNING}>
    {#snippet label()}{NOTES_REPO_ID_LABEL}{/snippet}
    <span class="notes-repo-id">
      <span class="notes-repo-id-value">{notesRepoId}</span>
      <button
        type="button"
        class="button button-icon button-ghost"
        aria-label={COPY_NOTES_REPO_ID_LABEL}
        title={COPY_NOTES_REPO_ID_LABEL}
        onclick={() => onCopyNotesRepoId(notesRepoId)}
      >
        <svg class="icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          {#each commandIcons.copy as d (d)}
            <path {d} />
          {/each}
        </svg>
      </button>
    </span>
  </SettingRow>
{/if}

<SettingRow stacked>
  {#snippet label()}
    <span class="visually-hidden">Data &amp; security actions</span>
  {/snippet}
  <div class="data-security">
    <button
      type="button"
      class="button"
      disabled={exportDisabled}
      onclick={onExport}
    >
      {exporting ? EXPORTING_LABEL : EXPORT_NOTES_LABEL}
    </button>
    <button
      type="button"
      class="button"
      disabled={importDisabled}
      onclick={() => importInput?.click()}
    >
      {importing ? IMPORTING_LABEL : IMPORT_NOTES_LABEL}
    </button>
    <button
      type="button"
      class="button"
      disabled={changePassphraseDisabled}
      onclick={onChangePassphrase}
    >
      {CHANGE_PASSPHRASE_LABEL}
    </button>
    <button
      type="button"
      class="button button-danger"
      disabled={deleteAllDataDisabled}
      onclick={onDeleteAllData}
    >
      {DELETE_ALL_DATA_LABEL}
    </button>
    <input
      bind:this={importInput}
      type="file"
      accept=".zip,application/zip,.md,.markdown,.txt"
      multiple
      class="visually-hidden"
      tabindex="-1"
      aria-hidden="true"
      data-testid="import-file"
      onchange={onImportChange}
    />
  </div>
</SettingRow>

<style>
  .notes-repo-id {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .notes-repo-id-value {
    min-width: 0;
    overflow-wrap: anywhere;
    font-family: var(--font-mono);
    font-size: var(--font-size-sm);
    user-select: text;
  }

  .data-security {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }

  .data-security .button:disabled {
    background: transparent;
    color: var(--color-text-muted);
    border-color: var(--color-text-muted);
    opacity: 1;
    cursor: default;
  }
</style>
