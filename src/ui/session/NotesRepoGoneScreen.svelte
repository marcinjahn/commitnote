<script lang="ts">
  import { exportNotesArchive } from "../../export/export-notes-archive";
  import type { SyncEngine } from "../../sync/sync-engine";
  import {
    NOTES_REPO_GONE_EXPORT_LABEL,
    NOTES_REPO_GONE_REMOVE_LABEL,
    NOTES_REPO_GONE_TITLE,
    notesRepoGoneBody,
    notesRepoGoneLeftOutNotesMessage,
  } from "../data-deletion/data-deletion-messages";
  import type { ProviderWording } from "../provider-wording";
  import Wordmark from "../wordmark/Wordmark.svelte";
  import { EXPORT_FAILED_MESSAGE, EXPORTING_LABEL } from "./session-messages";

  interface Props {
    engine: SyncEngine;
    provider: ProviderWording;
    onRemove: () => void;
  }

  const { engine, provider, onRemove }: Props = $props();

  let exporting = $state(false);
  let exportFailed = $state(false);
  let leftOutNotes = $state(0);

  async function handleExport(): Promise<void> {
    const snapshot = engine.snapshotNotes();
    if (snapshot === null || exporting) return;
    exporting = true;
    exportFailed = false;
    leftOutNotes = 0;
    try {
      const exported = await exportNotesArchive(snapshot);
      if (exported.delivery !== "cancelled") {
        leftOutNotes = exported.leftOutNotes;
      }
    } catch {
      exportFailed = true;
    } finally {
      exporting = false;
    }
  }
</script>

<main class="gone-shell window-drag">
  <div class="gone-card">
    <Wordmark />
    <h1>{NOTES_REPO_GONE_TITLE}</h1>
    <p role="alert">{notesRepoGoneBody(provider)}</p>
    {#if exportFailed}
      <p role="alert" class="alert-error">{EXPORT_FAILED_MESSAGE}</p>
    {/if}
    {#if leftOutNotes > 0}
      <p role="status">{notesRepoGoneLeftOutNotesMessage(leftOutNotes)}</p>
    {/if}
    <div class="actions">
      <button
        type="button"
        class="button button-primary"
        disabled={exporting}
        onclick={() => void handleExport()}
      >
        {exporting ? EXPORTING_LABEL : NOTES_REPO_GONE_EXPORT_LABEL}
      </button>
      <button type="button" class="button button-danger" onclick={onRemove}>
        {NOTES_REPO_GONE_REMOVE_LABEL}
      </button>
    </div>
  </div>
</main>

<style>
  .gone-shell {
    flex: 1 0 auto;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--color-background);
    padding: calc(var(--space-5) + env(safe-area-inset-top)) calc(var(--space-4) + env(safe-area-inset-right)) var(--space-5) calc(var(--space-4) + env(safe-area-inset-left));
  }

  .gone-card {
    width: 100%;
    max-width: var(--login-card-width);
    display: grid;
    gap: var(--space-3);
    background: var(--color-surface-raised);
    border: var(--hairline) solid var(--color-border);
    border-radius: var(--radius);
    padding: var(--space-5);
    box-shadow: var(--shadow-2);
  }

  h1 {
    margin: 0;
    font-size: var(--font-size-lg);
  }

  p {
    margin: 0;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    margin-top: var(--space-2);
  }

  @media (max-width: 767px) {
    .gone-shell {
      padding: var(--space-4) var(--space-3);
    }

    .gone-card {
      border: none;
      box-shadow: none;
    }

    .actions {
      flex-direction: column;
    }
  }

  @media (display-mode: window-controls-overlay) {
    .gone-shell {
      padding-top: max(
        calc(var(--space-5) + env(safe-area-inset-top)),
        calc(env(titlebar-area-y, 0px) + env(titlebar-area-height, 0px))
      );
    }
  }
</style>
