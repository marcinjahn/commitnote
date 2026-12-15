import { encodeInitializeMessage } from "../changes/encode-change-set";
import type { Keyring } from "../crypto/keyring";
import type { RepoConfig } from "../crypto/repo-config";
import { parseRepoConfig } from "../crypto/repo-config";
import { isStorageError } from "../forge/errors";
import type { LoginDependencies, LoginError } from "./login";

export function mapInspectError(error: unknown): LoginError {
  if (!isStorageError(error)) throw error;
  switch (error.kind) {
    case "Unauthorized":
      return { kind: "unauthorized" };
    case "NotFound":
    case "Forbidden":
      return { kind: "noAccess" };
    case "RateLimited":
      return {
        kind: "rateLimited",
        retryAfterMs: error.retryAfterMs ?? 60_000,
      };
    case "ServiceLimitReached":
      return {
        kind: "serviceLimitReached",
        retryAfterMs: error.retryAfterMs ?? 60_000,
      };
    case "Network":
      return { kind: "network" };
    case "Server":
    case "StorageFull":
    case "TooLarge":
    case "TreeTruncated":
      return { kind: "server" };
  }
}

export type RepoConfigReading =
  | { readonly kind: "config"; readonly config: RepoConfig }
  | { readonly kind: "error"; readonly error: LoginError };

/** How login interprets the repo config text a repository holds. */
export function readRepoConfig(text: string): RepoConfigReading {
  const parsed = parseRepoConfig(text);
  if (parsed.kind === "invalid") {
    return { kind: "error", error: { kind: "foreign" } };
  }
  if (parsed.kind === "newerFormat") {
    return {
      kind: "error",
      error: { kind: "newerFormat", formatVersion: parsed.formatVersion },
    };
  }
  return { kind: "config", config: parsed.config };
}

export function initializeMessageFor(
  keyring: Keyring,
  deps: LoginDependencies,
): Promise<string> {
  return encodeInitializeMessage(
    deps.deviceName === undefined
      ? null
      : {
          name: deps.deviceName(),
          contentKey: keyring.contentKey,
          random: deps.random,
        },
  );
}
