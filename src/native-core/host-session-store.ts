import { parseNotesRepoId } from "../forge/native/notes-repo-id";
import type { RepoCoordinates } from "../forge/repo-coordinates";
import type { Session } from "../session/session";
import {
  LEGACY_PROVIDER_ID_STORAGE_KEY,
  PROVIDER_ID_STORAGE_KEY,
  REPO_URL_STORAGE_KEY,
  type SessionStore,
} from "../session/session-store";
import type { HostServices, RememberedSessionRecord } from "./host-services";
import { cryptoKeyFromHandle, handleOfCryptoKey } from "./runtime/crypto-shim";

const AES_USAGES: KeyUsage[] = ["encrypt", "decrypt"];
const HMAC_USAGES: KeyUsage[] = ["sign", "verify"];

function parseCoordinates(value: unknown): RepoCoordinates | null {
  if (typeof value !== "object" || value === null) return null;
  const coordinates = value as Record<string, unknown>;
  switch (coordinates.provider) {
    case "github":
    case "gitlab":
      return typeof coordinates.owner === "string" &&
        typeof coordinates.repo === "string"
        ? {
            provider: coordinates.provider,
            owner: coordinates.owner,
            repo: coordinates.repo,
          }
        : null;
    case "native": {
      const notesRepoId =
        typeof coordinates.notesRepoId === "string"
          ? parseNotesRepoId(coordinates.notesRepoId)
          : null;
      return notesRepoId === null ? null : { provider: "native", notesRepoId };
    }
    default:
      return null;
  }
}

function toRecordCoordinates(
  coordinates: RepoCoordinates,
): RememberedSessionRecord["coordinates"] {
  switch (coordinates.provider) {
    case "github":
    case "gitlab":
      return {
        provider: coordinates.provider,
        owner: coordinates.owner,
        repo: coordinates.repo,
      };
    case "native":
      return { provider: "native", notesRepoId: coordinates.notesRepoId };
  }
}

/** The coordinates of a well-formed record, null for anything else. */
function parseRecordCoordinates(value: unknown): RepoCoordinates | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.accessToken !== "string") return null;
  const coordinates = parseCoordinates(record.coordinates);
  if (coordinates === null) return null;
  const hasRepoUrl = coordinates.provider !== "native";
  if (hasRepoUrl ? typeof record.repoUrl !== "string" : record.repoUrl !== null) {
    return null;
  }
  const keys = record.keys as Record<string, unknown> | null;
  if (typeof keys !== "object" || keys === null) return null;
  if (keys.authKey !== undefined && typeof keys.authKey !== "string") {
    return null;
  }
  const hasKeys = (
    ["contentKey", "nameKey", "nameIvKey", "keyCheckKey"] as const
  ).every((field) => typeof keys[field] === "string");
  return hasKeys ? coordinates : null;
}

export function createHostSessionStore(host: HostServices): SessionStore {
  function readHint(key: string): string | null {
    try {
      return host.deviceSettings.getItem(key);
    } catch {
      return null;
    }
  }

  function writeLastLogin(session: Session): void {
    try {
      if (session.repoUrl === null) {
        host.deviceSettings.removeItem(REPO_URL_STORAGE_KEY);
      } else {
        host.deviceSettings.setItem(REPO_URL_STORAGE_KEY, session.repoUrl);
      }
      host.deviceSettings.setItem(
        PROVIDER_ID_STORAGE_KEY,
        session.coordinates.provider,
      );
    } catch {
      // Treated as an unavailable store: the in-memory session still starts.
    }
  }

  async function clearRecord(): Promise<void> {
    try {
      await host.rememberedSession.clear();
    } catch {
      // Treated as an unavailable store.
    }
  }

  return {
    async start(session, { rememberMe }) {
      writeLastLogin(session);

      if (!rememberMe) {
        await clearRecord();
        return { remembered: false };
      }

      try {
        await host.rememberedSession.save({
          repoUrl: session.repoUrl,
          coordinates: toRecordCoordinates(session.coordinates),
          accessToken: session.accessToken,
          keys: {
            contentKey: handleOfCryptoKey(session.keyring.contentKey),
            nameKey: handleOfCryptoKey(session.keyring.nameKey),
            nameIvKey: handleOfCryptoKey(session.keyring.nameIvKey),
            keyCheckKey: handleOfCryptoKey(session.keyring.keyCheckKey),
            ...(session.keyring.authKey !== null && {
              authKey: handleOfCryptoKey(session.keyring.authKey),
            }),
          },
        });
        return { remembered: true };
      } catch {
        return { remembered: false };
      }
    },

    async loadRememberedSession() {
      let record: RememberedSessionRecord | null;
      try {
        record = await host.rememberedSession.load();
      } catch {
        return null;
      }
      if (record === null) return null;
      const coordinates = parseRecordCoordinates(record);
      if (coordinates === null) {
        await clearRecord();
        return null;
      }
      return {
        repoUrl: record.repoUrl,
        coordinates,
        accessToken: record.accessToken,
        keyring: {
          contentKey: cryptoKeyFromHandle(
            record.keys.contentKey,
            "AES-GCM",
            AES_USAGES,
          ),
          nameKey: cryptoKeyFromHandle(
            record.keys.nameKey,
            "AES-GCM",
            AES_USAGES,
          ),
          nameIvKey: cryptoKeyFromHandle(
            record.keys.nameIvKey,
            "HMAC-SHA-256",
            HMAC_USAGES,
          ),
          keyCheckKey: cryptoKeyFromHandle(
            record.keys.keyCheckKey,
            "HMAC-SHA-256",
            HMAC_USAGES,
          ),
          authKey:
            record.keys.authKey === undefined
              ? null
              : cryptoKeyFromHandle(
                  record.keys.authKey,
                  "HMAC-SHA-256",
                  HMAC_USAGES,
                ),
        },
      };
    },

    clear: clearRecord,

    lastRepoUrl: () => readHint(REPO_URL_STORAGE_KEY),

    lastProviderId: () =>
      readHint(PROVIDER_ID_STORAGE_KEY) ??
      readHint(LEGACY_PROVIDER_ID_STORAGE_KEY),
  };
}
