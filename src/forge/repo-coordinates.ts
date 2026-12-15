import type { ProviderId } from "./provider-id";

export interface ForgeRepoLocation {
  readonly owner: string;
  readonly repo: string;
}

interface RepoLocationOf {
  readonly github: ForgeRepoLocation;
  readonly gitlab: ForgeRepoLocation;
}

export type RepoCoordinatesOf<P extends ProviderId> = {
  readonly provider: P;
} & RepoLocationOf[P];

export type RepoCoordinates = {
  [P in ProviderId]: RepoCoordinatesOf<P>;
}[ProviderId];
