export const PROVIDER_IDS = ["github", "gitlab", "native"] as const;

export type ProviderId = (typeof PROVIDER_IDS)[number];

/** Providers that exist only in builds configured for them, such as with a service URL. */
export const BUILD_CONFIGURED_PROVIDER_IDS = ["native"] as const satisfies readonly ProviderId[];

export type BuildConfiguredProviderId =
  (typeof BUILD_CONFIGURED_PROVIDER_IDS)[number];

export function isProviderId(value: unknown): value is ProviderId {
  return (PROVIDER_IDS as readonly unknown[]).includes(value);
}

export const PROVIDER_NAMES: { readonly [P in ProviderId]: string } = {
  github: "GitHub",
  gitlab: "GitLab",
  native: "Native storage",
};
