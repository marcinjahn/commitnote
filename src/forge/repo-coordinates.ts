const PROVIDER_IDS = ["github", "gitlab"] as const;

export type ProviderId = (typeof PROVIDER_IDS)[number];

export interface RepoCoordinates {
  readonly provider: ProviderId;
  readonly owner: string;
  readonly repo: string;
}

export function isProviderId(value: unknown): value is ProviderId {
  return (PROVIDER_IDS as readonly unknown[]).includes(value);
}
