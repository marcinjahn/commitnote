<script lang="ts">
  import { onMount, tick } from "svelte";
  import type {
    DataDeletion,
    DataDeletionStep,
  } from "../../data-deletion/data-deletion";
  import { inputKindAttributes } from "../../input-kind/input-kind";
  import Dialog from "../dialogs/Dialog.svelte";
  import type { ProviderWording } from "../provider-wording";
  import {
    dataDeletedNotice,
    dataDeletionForm,
    dataDeletionOutcome,
    type DataDeletionOutcome,
  } from "./data-deletion-view";

  interface Props {
    providerWording: ProviderWording;
    dataDeletion: DataDeletion;
    exportDisabled: boolean;
    onExport: () => void;
    onDeleted: (notice: string) => void;
    onLogOut: () => void;
    onClose: () => void;
  }

  const {
    providerWording,
    dataDeletion,
    exportDisabled,
    onExport,
    onDeleted,
    onLogOut,
    onClose,
  }: Props = $props();

  const uid = $props.id();
  const formId = `delete-all-data-form-${uid}`;
  const passphraseId = `delete-all-data-passphrase-${uid}`;
  const promptId = `delete-all-data-prompt-${uid}`;

  const form = $derived(dataDeletionForm(dataDeletion.describe()));

  type Offer = Extract<
    DataDeletionOutcome,
    { kind: "retry" | "confirmAnyway" }
  >;
  type Stage =
    | { readonly kind: "form" }
    | { readonly kind: "working" }
    | { readonly kind: "offer"; readonly offer: Offer };

  let stage = $state.raw<Stage>({ kind: "form" });
  let passphrase = $state("");
  let error = $state<string | null>(null);
  let passphraseInput: HTMLInputElement | undefined = $state();
  let offerButton: HTMLButtonElement | undefined = $state();

  const working = $derived(stage.kind === "working");

  onMount(() => {
    void tick().then(() => passphraseInput?.focus({ preventScroll: true }));
  });

  $effect(() => {
    if (stage.kind === "offer") offerButton?.focus();
  });

  function show(step: DataDeletionStep): void {
    if (step.kind === "deleted") {
      passphrase = "";
      onDeleted(dataDeletedNotice(step.sharesLeft));
      return;
    }
    const outcome = dataDeletionOutcome(step, providerWording);
    switch (outcome.kind) {
      case "deleted":
        return;
      case "stopped":
        onClose();
        return;
      case "failed":
        stage = { kind: "form" };
        error = outcome.message;
        if (outcome.clearPassphrase) {
          passphrase = "";
          queueMicrotask(() => passphraseInput?.focus());
        }
        return;
      case "retry":
      case "confirmAnyway":
        error = null;
        stage = { kind: "offer", offer: outcome };
        return;
    }
  }

  async function run(step: () => Promise<DataDeletionStep>): Promise<void> {
    stage = { kind: "working" };
    show(await step());
  }

  function handleSubmit(event: SubmitEvent): void {
    event.preventDefault();
    if (working || passphrase === "") return;
    error = null;
    void run(() => dataDeletion.start(passphrase));
  }

  function cancel(): void {
    if (working) return;
    dataDeletion.cancel();
    onClose();
  }
</script>

<Dialog
  open={true}
  title={form.copy.title}
  onClose={cancel}
  closeButton={!working}
  swipeToClose={!working}
>
  {#snippet children()}
    {#if form.kind === "byUser"}
      <div class="content">
        {#each form.copy.body as paragraph (paragraph)}
          <p>{paragraph}</p>
        {/each}
      </div>
    {:else if stage.kind === "offer"}
      <p role="alert" class="alert-error">{stage.offer.message}</p>
    {:else}
      <form id={formId} class="content" onsubmit={handleSubmit}>
        {#each form.copy.body as paragraph (paragraph)}
          <p>{paragraph}</p>
        {/each}
        <p class="alert-warning">{form.copy.warning}</p>
        <div>
          <button
            type="button"
            class="button"
            disabled={exportDisabled || working}
            onclick={onExport}
          >
            {form.copy.exportLabel}
          </button>
        </div>
        <p id={promptId}>{form.copy.passphrasePrompt}</p>
        <fieldset disabled={working}>
          {#if error !== null}
            <p role="alert" class="alert-error">{error}</p>
          {/if}
          <div class="field">
            <label for={passphraseId}>{form.copy.passphraseLabel}</label>
            <input
              id={passphraseId}
              type="password"
              {...inputKindAttributes("verbatim")}
              autocomplete="current-password"
              aria-describedby={promptId}
              bind:this={passphraseInput}
              bind:value={passphrase}
            />
          </div>
        </fieldset>
      </form>
      {#if working}
        <div role="status" class="step-progress">
          <progress></progress>
          <span>{form.copy.workingLabel}</span>
        </div>
      {/if}
    {/if}
  {/snippet}
  {#snippet actions()}
    {#if form.kind === "byUser"}
      <button type="button" class="button button-ghost" onclick={onClose}>
        {form.copy.closeLabel}
      </button>
      <button type="button" class="button button-danger" onclick={onLogOut}>
        {form.copy.logOutLabel}
      </button>
    {:else if stage.kind === "offer"}
      <button type="button" class="button button-ghost" onclick={cancel}>
        {stage.offer.cancelLabel}
      </button>
      {#if stage.offer.kind === "retry"}
        <button
          type="button"
          class="button button-primary"
          bind:this={offerButton}
          onclick={() => void run(() => dataDeletion.continue())}
        >
          {stage.offer.retryLabel}
        </button>
      {:else}
        <button
          type="button"
          class="button button-danger"
          bind:this={offerButton}
          onclick={() => void run(() => dataDeletion.continue())}
        >
          {stage.offer.confirmLabel}
        </button>
      {/if}
    {:else}
      <button
        type="button"
        class="button button-ghost"
        disabled={working}
        onclick={cancel}
      >
        {form.copy.cancelLabel}
      </button>
      <button
        type="submit"
        form={formId}
        class="button button-danger"
        disabled={working || passphrase === ""}
      >
        {working ? form.copy.workingLabel : form.copy.confirmLabel}
      </button>
    {/if}
  {/snippet}
</Dialog>

<style>
  .content {
    display: grid;
    gap: var(--space-3);
  }

  .content p {
    margin: 0;
  }

  .content fieldset {
    display: grid;
    gap: var(--space-3);
    margin: 0;
    padding: 0;
    border: none;
    min-width: 0;
  }

  .step-progress {
    display: grid;
    gap: var(--space-1);
    margin-top: var(--space-3);
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
  }

  .step-progress progress {
    width: 100%;
    height: var(--space-1);
  }
</style>
