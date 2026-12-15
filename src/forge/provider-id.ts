export const PROVIDER_IDS = ["github", "gitlab"] as const;

export type ProviderId = (typeof PROVIDER_IDS)[number];

export function isProviderId(value: unknown): value is ProviderId {
  return (PROVIDER_IDS as readonly unknown[]).includes(value);
}

export const PROVIDER_NAMES: { readonly [P in ProviderId]: string } = {
  github: "GitHub",
  gitlab: "GitLab",
};
