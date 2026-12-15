import type { Keyring } from "../crypto/keyring";
import type { RepoCoordinates } from "../forge/repo-coordinates";

export interface Session {
  /** Null for Native storage, which has no repository URL. */
  readonly repoUrl: string | null;
  readonly coordinates: RepoCoordinates;
  readonly accessToken: string;
  readonly keyring: Keyring;
}
