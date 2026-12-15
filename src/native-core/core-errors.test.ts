import { describe, expect, it } from "vitest";
import {
  SERVICE_LIMIT_REACHED_MESSAGE,
  STORAGE_FULL_MESSAGE,
  TOO_LARGE_MESSAGE,
} from "../ui/browse/sync-messages";
import type { ProviderWording } from "../ui/provider-wording";
import { toCoreError, toCoreErrorFromStorage } from "./core-errors";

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

describe("toCoreError", () => {
  it("maps a login error with the login copy and transience", () => {
    expect(
      toCoreError({ kind: "rateLimited", retryAfterMs: 120_000 }, { source: "login", provider: GITHUB }),
    ).toEqual({
      kind: "rateLimited",
      message: "GitHub's rate limit was reached. Try again in 2 minutes.",
      transient: true,
      retryAfterMs: 120_000,
    });
  });

  it("maps an unknown notes repo as a non-transient login error", () => {
    expect(
      toCoreError(
        { kind: "unknownNotesRepo" },
        { source: "login", provider: NATIVE },
      ),
    ).toEqual({
      kind: "unknownNotesRepo",
      message: "No notes repo has this ID. Check the ID and try again.",
      transient: false,
    });
  });

  it("maps a notes repo gone as a non-transient login and sync error", () => {
    expect(
      toCoreError({ kind: "notesRepoGone" }, { source: "login", provider: NATIVE }),
    ).toEqual({
      kind: "notesRepoGone",
      message: "This notes repo no longer exists. It was deleted from Native storage.",
      transient: false,
    });
    expect(
      toCoreError({ kind: "notesRepoGone" }, { source: "sync", provider: NATIVE }),
    ).toEqual({
      kind: "notesRepoGone",
      message: "This notes repo no longer exists.",
      transient: false,
    });
  });

  it("maps a reached service limit to the service limit core kind", () => {
    expect(
      toCoreError(
        { kind: "serviceLimitReached", retryAfterMs: 3_600_000 },
        { source: "login", provider: NATIVE },
      ),
    ).toEqual({
      kind: "serviceLimitReached",
      message: "Native storage has reached its daily limit. Try again in 60 minutes.",
      transient: true,
      retryAfterMs: 3_600_000,
    });
  });

  it("maps a sync error of a kind shared with login errors with the sync copy", () => {
    expect(toCoreError({ kind: "unauthorized" }, { source: "sync", provider: GITHUB })).toEqual({
      kind: "unauthorized",
      message: "Your access token is no longer valid. Log out and log in again.",
      transient: false,
    });
  });

  it("treats network, server and rate-limit sync errors as transient", () => {
    expect(toCoreError({ kind: "server" }, { source: "sync", provider: GITHUB }).transient).toBe(true);
    expect(toCoreError({ kind: "keyChanged" }, { source: "sync", provider: GITHUB }).transient).toBe(false);
  });

  it("maps a reached service limit as a transient sync error carrying its wait", () => {
    expect(
      toCoreError(
        { kind: "serviceLimitReached", retryAfterMs: 3_600_000 },
        { source: "sync", provider: GITHUB },
      ),
    ).toEqual({
      kind: "serviceLimitReached",
      message: SERVICE_LIMIT_REACHED_MESSAGE,
      transient: true,
      retryAfterMs: 3_600_000,
    });
  });

  it("maps a full repo as a non-transient sync error", () => {
    expect(
      toCoreError(
        { kind: "storageFull" },
        { source: "sync", provider: GITHUB },
      ),
    ).toEqual({
      kind: "storageFull",
      message: STORAGE_FULL_MESSAGE,
      transient: false,
    });
  });

  it("maps a too large request as a non-transient sync error", () => {
    expect(
      toCoreError(
        { kind: "tooLarge" },
        { source: "sync", provider: GITHUB },
      ),
    ).toEqual({
      kind: "tooLarge",
      message: TOO_LARGE_MESSAGE,
      transient: false,
    });
  });

  it("maps an error of another source's kind or an unknown error to internal", () => {
    const internal = { kind: "internal", message: "Something went wrong. Try again.", transient: false };
    expect(toCoreError({ kind: "keyChanged" }, { source: "login", provider: GITHUB })).toEqual(internal);
    expect(toCoreError(new Error("boom"), { source: "sync", provider: GITHUB })).toEqual(internal);
  });

  it("maps a failed repository listing as a login error", () => {
    expect(toCoreErrorFromStorage({ kind: "failed", error: { kind: "network" } }, GITHUB)).toEqual({
      kind: "network",
      message: "Could not reach GitHub. Check your connection and try again.",
      transient: true,
    });
  });
});
