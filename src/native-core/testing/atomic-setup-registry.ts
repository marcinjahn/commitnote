import { delegateAdapter } from "../../forge/fake/delegating-adapter";
import type { StorageProviderRegistry } from "../../forge/registry";
import type { AtomicCommitSupport } from "../../forge/storage-adapter";

/**
 * Makes the github adapter mimic a forge whose atomic commits need a
 * settings change first, which `enable` applies.
 */
export function withAtomicSetupNeeded(
  base: StorageProviderRegistry,
): StorageProviderRegistry {
  let support: AtomicCommitSupport = { kind: "needsSetup", canConfigure: true };
  const github = base.github;
  return {
    ...base,
    github: {
      ...github,
      createAdapter: (coordinates, options) =>
        delegateAdapter(github.createAdapter(coordinates, options), {
          capabilities: {
            atomicCommits: {
              kind: "afterSetup",
              support: async () => support,
              enable: async () => {
                support = { kind: "available" };
                return support;
              },
              sweepAbandoned: async () => {},
            },
          },
        }),
    },
  };
}
