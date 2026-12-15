<script lang="ts">
  interface Props {
    standalone: boolean;
    rememberMe: boolean;
    hint: string;
    busyLabel: string | null;
    error: string | null;
  }

  let {
    standalone,
    rememberMe = $bindable(),
    hint,
    busyLabel,
    error,
  }: Props = $props();
</script>

{#if standalone}
  <p class="field-hint">You stay logged in on this device until you log out.</p>
{:else}
  <div>
    <label class="checkbox-field">
      <input
        type="checkbox"
        bind:checked={rememberMe}
        disabled={busyLabel !== null}
        aria-describedby="login-remember-me-hint"
      />
      Remember me
    </label>
    <p id="login-remember-me-hint" class="field-hint">{hint}</p>
  </div>
{/if}

{#if busyLabel !== null}
  <div role="status" class="step-progress">
    <progress></progress>
    <span>{busyLabel}</span>
  </div>
{/if}

{#if error !== null}
  <p id="login-form-error" role="alert" class="alert-error">{error}</p>
{/if}

<style>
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
</style>
