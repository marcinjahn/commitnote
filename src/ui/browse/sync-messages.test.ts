import { describe, expect, it } from "vitest";
import type { SyncEngineState, SyncError } from "../../sync/sync-engine";
import type { SyncState } from "../../sync/sync-state";
import type { ProviderWording } from "../provider-wording";
import {
  blockedSaveMessage,
  describeKeyChangedUnsaved,
  describeOffline,
  describeSaveShortcutResult,
  describeSyncError,
  describeSyncState,
  describeSyncStatus,
  describeUndecryptableFiles,
  SERVICE_LIMIT_REACHED_MESSAGE,
  STORAGE_FULL_MESSAGE,
  TOO_LARGE_MESSAGE,
} from "./sync-messages";

const GITHUB: ProviderWording = {
  name: "GitHub",
  loginMethod: "access-token-and-repository",
  repositoryLink: true,
};
const NATIVE: ProviderWording = {
  name: "Native storage",
  loginMethod: "notes-repo-id",
  repositoryLink: false,
};

describe("describeSyncState", () => {
  it("describes synced", () => {
    const state: SyncState = { kind: "synced" };
    expect(describeSyncState(state)).toBe("Synced");
  });

  it("describes saving", () => {
    const state: SyncState = { kind: "syncing" };
    expect(describeSyncState(state)).toBe("Saving");
  });

  it("describes out-of-sync pending", () => {
    const state: SyncState = { kind: "out-of-sync", reason: "pending" };
    expect(describeSyncState(state)).toBe("Out of sync: waiting to save");
  });

  it("describes out-of-sync failed", () => {
    const state: SyncState = { kind: "out-of-sync", reason: "failed" };
    expect(describeSyncState(state)).toBe(
      "Out of sync: saving failed, will retry",
    );
  });

  it("describes out-of-sync conflict", () => {
    const state: SyncState = { kind: "out-of-sync", reason: "conflict" };
    expect(describeSyncState(state)).toBe(
      "Out of sync: conflict, needs your decision",
    );
  });
});

describe("describeSyncError", () => {
  it("describes an unauthorized error", () => {
    const error: SyncError = { kind: "unauthorized" };
    expect(describeSyncError(error, GITHUB)).toBe(
      "Your access token is no longer valid. Log out and log in again.",
    );
  });

  it("describes a forbidden error", () => {
    const error: SyncError = { kind: "forbidden" };
    expect(describeSyncError(error, GITHUB)).toBe(
      "The notes repo is no longer accessible with this access token.",
    );
  });

  it("describes a notFound error", () => {
    const error: SyncError = { kind: "notFound" };
    expect(describeSyncError(error, GITHUB)).toBe(
      "The notes repo is no longer accessible with this access token.",
    );
  });

  it("describes a network error", () => {
    const error: SyncError = { kind: "network" };
    expect(describeSyncError(error, GITHUB)).toBe(
      "Could not reach GitHub. Showing the last loaded notes.",
    );
  });

  it("describes a server error", () => {
    const error: SyncError = { kind: "server" };
    expect(describeSyncError(error, GITHUB)).toBe(
      "GitHub returned an error. Try Refresh again later.",
    );
  });

  it("describes a treeTruncated error", () => {
    const error: SyncError = { kind: "treeTruncated" };
    expect(describeSyncError(error, GITHUB)).toBe(
      "This notes repo is too large to load.",
    );
  });

  it("describes an undecryptable error", () => {
    const error: SyncError = { kind: "undecryptable" };
    expect(describeSyncError(error, GITHUB)).toBe("This note could not be decrypted.");
  });

  it("describes a keyChanged error", () => {
    const error: SyncError = { kind: "keyChanged" };
    expect(describeSyncError(error, GITHUB)).toBe(
      "The passphrase was changed on another device. Log in again.",
    );
  });

  it("rounds up to whole minutes for rateLimited", () => {
    const error: SyncError = { kind: "rateLimited", retryAfterMs: 61_000 };
    expect(describeSyncError(error, GITHUB)).toBe(
      "GitHub's rate limit was reached. Refresh again in 2 minutes.",
    );
  });

  it("floors to a minimum of one minute for rateLimited", () => {
    const error: SyncError = { kind: "rateLimited", retryAfterMs: 1_000 };
    expect(describeSyncError(error, GITHUB)).toBe(
      "GitHub's rate limit was reached. Refresh again in 1 minute.",
    );
  });

  it("uses the singular form for exactly one minute", () => {
    const error: SyncError = { kind: "rateLimited", retryAfterMs: 60_000 };
    expect(describeSyncError(error, GITHUB)).toBe(
      "GitHub's rate limit was reached. Refresh again in 1 minute.",
    );
  });

  it("uses the plural form for exactly two minutes", () => {
    const error: SyncError = { kind: "rateLimited", retryAfterMs: 120_000 };
    expect(describeSyncError(error, GITHUB)).toBe(
      "GitHub's rate limit was reached. Refresh again in 2 minutes.",
    );
  });

  it("explains a full notes repo", () => {
    expect(describeSyncError({ kind: "storageFull" }, GITHUB)).toBe(
      "Your notes repo is full. Your edits are kept on this device. Deleting the old history when you change your passphrase, or removing images, frees space.",
    );
  });

  it("explains a too large change", () => {
    expect(describeSyncError({ kind: "tooLarge" }, GITHUB)).toBe(
      "This change is too large to save. Your edits are kept on this device. Remove a large image or make the change in smaller steps.",
    );
  });

  it("explains a reached service limit", () => {
    const error: SyncError = {
      kind: "serviceLimitReached",
      retryAfterMs: 1_000,
    };
    expect(describeSyncError(error, GITHUB)).toBe(
      "The storage service has reached its daily limit. Your edits are kept on this device and will sync later.",
    );
  });

  it("words the notes repo ID login failures without an access token", () => {
    expect(describeSyncError({ kind: "unauthorized" }, NATIVE)).toBe(
      "Native storage no longer accepts the saved login for this notes repo. Log out and log in again.",
    );
    for (const kind of ["forbidden", "notFound"] as const) {
      expect(describeSyncError({ kind }, NATIVE)).toBe(
        "This notes repo can no longer be found on Native storage.",
      );
    }
  });

  it("names the storage in network and server errors", () => {
    expect(describeSyncError({ kind: "network" }, NATIVE)).toBe(
      "Could not reach Native storage. Showing the last loaded notes.",
    );
    expect(describeSyncError({ kind: "server" }, NATIVE)).toBe(
      "Native storage returned an error. Try Refresh again later.",
    );
  });

  it("words the storage limits the same for every provider", () => {
    expect(STORAGE_FULL_MESSAGE).toBe(
      "Your notes repo is full. Your edits are kept on this device. Deleting the old history when you change your passphrase, or removing images, frees space.",
    );
    expect(TOO_LARGE_MESSAGE).toBe(
      "This change is too large to save. Your edits are kept on this device. Remove a large image or make the change in smaller steps.",
    );
    expect(SERVICE_LIMIT_REACHED_MESSAGE).toBe(
      "The storage service has reached its daily limit. Your edits are kept on this device and will sync later.",
    );
    for (const provider of [GITHUB, NATIVE]) {
      expect(describeSyncError({ kind: "storageFull" }, provider)).toBe(STORAGE_FULL_MESSAGE);
      expect(describeSyncError({ kind: "tooLarge" }, provider)).toBe(TOO_LARGE_MESSAGE);
      expect(
        describeSyncError({ kind: "serviceLimitReached", retryAfterMs: 1_000 }, provider),
      ).toBe(SERVICE_LIMIT_REACHED_MESSAGE);
    }
  });
});

describe("describeUndecryptableFiles", () => {
  it("counts the files left out of the tree", () => {
    expect(describeUndecryptableFiles(1)).toBe(
      "1 file can't be decrypted with this passphrase and is not shown.",
    );
    expect(describeUndecryptableFiles(3)).toBe(
      "3 files can't be decrypted with this passphrase and are not shown.",
    );
  });
});

describe("describeOffline", () => {
  it("tells the user to keep the tab open when changes are unsaved", () => {
    expect(describeOffline(true, false)).toBe(
      "Offline. Changes will save when you're back online. Keep this tab open.",
    );
  });

  it("is just Offline when everything is saved", () => {
    expect(describeOffline(false, false)).toBe("Offline");
    expect(describeOffline(false, true)).toBe("Offline");
  });

  it("tells the installed app to keep the app open when changes are unsaved", () => {
    expect(describeOffline(true, true)).toBe(
      "Offline. Changes will save when you're back online. Keep the app open.",
    );
  });
});

describe("describeSyncStatus", () => {
  it("prefers the offline copy over the sync state", () => {
    const state: SyncState = { kind: "out-of-sync", reason: "failed" };
    expect(describeSyncStatus({ state, offline: true, hasUnsaved: true, standalone: false })).toBe(
      describeOffline(true, false),
    );
    expect(describeSyncStatus({ state, offline: true, hasUnsaved: false, standalone: false })).toBe(
      "Offline",
    );
  });

  it("tells the installed app to keep the app open", () => {
    const state: SyncState = { kind: "synced" };
    expect(
      describeSyncStatus({ state, offline: true, hasUnsaved: true, standalone: true }),
    ).toBe("Offline. Changes will save when you're back online. Keep the app open.");
  });

  it("describes the sync state when online", () => {
    const state: SyncState = { kind: "out-of-sync", reason: "pending" };
    expect(describeSyncStatus({ state, offline: false, hasUnsaved: true, standalone: false })).toBe(
      "Out of sync: waiting to save",
    );
  });
});

describe("describeSaveShortcutResult", () => {
  const settled = {
    stopped: false,
    suspended: false,
    unsavedCount: 0,
    settingsPending: false,
    offline: false,
    waitingForRateBudget: false,
    standalone: false,
  };

  it("says nothing when sync is stopped", () => {
    expect(describeSaveShortcutResult({ ...settled, stopped: true })).toBeNull();
  });

  it("says nothing when sync is suspended", () => {
    expect(describeSaveShortcutResult({ ...settled, suspended: true })).toBeNull();
  });

  it("reports everything saved", () => {
    expect(describeSaveShortcutResult(settled)).toBe("All saved");
  });

  it("reports everything saved while offline with nothing unsaved", () => {
    expect(describeSaveShortcutResult({ ...settled, offline: true })).toBe("All saved");
  });

  it("does not report saved while settings are pending", () => {
    expect(describeSaveShortcutResult({ ...settled, settingsPending: true })).toBeNull();
  });

  it("describes unsaved changes offline", () => {
    expect(
      describeSaveShortcutResult({ ...settled, unsavedCount: 2, offline: true }),
    ).toBe(describeOffline(true, false));
  });

  it("tells the installed app to keep the app open offline", () => {
    expect(
      describeSaveShortcutResult({
        ...settled,
        unsavedCount: 2,
        offline: true,
        standalone: true,
      }),
    ).toBe("Offline. Changes will save when you're back online. Keep the app open.");
  });

  it("describes pending settings offline", () => {
    expect(
      describeSaveShortcutResult({ ...settled, settingsPending: true, offline: true }),
    ).toBe(describeOffline(true, false));
  });

  it("describes waiting for the rate budget", () => {
    expect(
      describeSaveShortcutResult({
        ...settled,
        unsavedCount: 1,
        waitingForRateBudget: true,
      }),
    ).toBe("Saving soon (commit limit reached)");
  });

  it("prefers the offline copy over the rate budget copy", () => {
    expect(
      describeSaveShortcutResult({
        ...settled,
        unsavedCount: 1,
        offline: true,
        waitingForRateBudget: true,
      }),
    ).toBe(describeOffline(true, false));
  });

  it("says nothing for unsaved changes that remain after the attempt", () => {
    expect(describeSaveShortcutResult({ ...settled, unsavedCount: 1 })).toBeNull();
  });

  it("lets stopped win over everything else", () => {
    expect(
      describeSaveShortcutResult({ ...settled, stopped: true, offline: true }),
    ).toBeNull();
  });
});

describe("describeKeyChangedUnsaved", () => {
  it("says everything was saved when nothing is unsaved", () => {
    expect(describeKeyChangedUnsaved(0)).toBe(
      "All your changes were saved before this happened.",
    );
  });

  it("counts a single unsaved note or folder", () => {
    expect(describeKeyChangedUnsaved(1)).toBe(
      "1 note or folder was not saved and are lost when you log in again. Export your notes first to keep them.",
    );
  });

  it("counts several unsaved notes or folders", () => {
    expect(describeKeyChangedUnsaved(3)).toBe(
      "3 notes or folders were not saved and are lost when you log in again. Export your notes first to keep them.",
    );
  });
});

describe("blockedSaveMessage", () => {
  const failed = (error: SyncError | null): SyncEngineState["save"] => ({
    kind: "waiting",
    reason: "failed",
    retryAt: null,
    error,
  });

  it("reports a full notes repo as an error", () => {
    expect(blockedSaveMessage(failed({ kind: "storageFull" }), GITHUB)).toEqual(
      { tone: "error", text: STORAGE_FULL_MESSAGE },
    );
  });

  it("reports a change that is too large as an error", () => {
    expect(blockedSaveMessage(failed({ kind: "tooLarge" }), NATIVE)).toEqual({
      tone: "error",
      text: TOO_LARGE_MESSAGE,
    });
  });

  it("reports a reached service limit as a warning", () => {
    expect(
      blockedSaveMessage(
        failed({ kind: "serviceLimitReached", retryAfterMs: 60_000 }),
        NATIVE,
      ),
    ).toEqual({ tone: "warning", text: SERVICE_LIMIT_REACHED_MESSAGE });
  });

  it("ignores other save errors", () => {
    expect(blockedSaveMessage(failed({ kind: "network" }), GITHUB)).toBeNull();
    expect(
      blockedSaveMessage(
        failed({ kind: "rateLimited", retryAfterMs: 60_000 }),
        GITHUB,
      ),
    ).toBeNull();
    expect(blockedSaveMessage(failed(null), GITHUB)).toBeNull();
  });

  it("ignores saves that are not waiting after a failure", () => {
    expect(blockedSaveMessage({ kind: "idle" }, GITHUB)).toBeNull();
    expect(blockedSaveMessage({ kind: "saving" }, GITHUB)).toBeNull();
    expect(
      blockedSaveMessage(
        {
          kind: "waiting",
          reason: "offline",
          retryAt: null,
          error: { kind: "storageFull" },
        },
        GITHUB,
      ),
    ).toBeNull();
  });
});
