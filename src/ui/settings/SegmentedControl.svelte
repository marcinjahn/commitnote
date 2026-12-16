<script lang="ts" generics="T extends SettingOption">
  import type { Snippet } from "svelte";
  import type { SettingOption } from "../../settings/setting-option";

  interface Props {
    readonly label: string;
    readonly name: string;
    readonly options: readonly T[];
    readonly value: string;
    readonly onSelect: (id: T["id"]) => void;
    readonly segment?: Snippet<[T]>;
    readonly describedBy?: (option: T) => string | undefined;
  }

  const { label, name, options, value, onSelect, segment, describedBy }: Props =
    $props();
</script>

<div class="segmented-control" role="radiogroup" aria-label={label}>
  {#each options as option (option.id)}
    <label class="segmented-control-option">
      <input
        type="radio"
        {name}
        value={option.id}
        checked={value === option.id}
        aria-describedby={describedBy?.(option)}
        onchange={() => onSelect(option.id)}
      />
      {#if segment}
        {@render segment(option)}
      {:else}
        {option.label}
      {/if}
    </label>
  {/each}
</div>

<style>
  .segmented-control-option {
    padding-inline: var(--space-3);
  }

  @media (min-width: 768px) {
    .segmented-control-option {
      min-height: var(--control-height-compact);
    }
  }
</style>
