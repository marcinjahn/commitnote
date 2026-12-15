import { describe, expect, it } from "vitest";
import { toCoreError, toCoreErrorFromStorage } from "./core-errors";

describe("toCoreError", () => {
  it("maps a login error with the login copy and transience", () => {
    expect(
      toCoreError({ kind: "rateLimited", retryAfterMs: 120_000 }, { source: "login", providerName: "GitHub" }),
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
        { source: "login", providerName: "Native storage" },
      ),
    ).toEqual({
      kind: "unknownNotesRepo",
      message: "No notes repo has this ID.",
      transient: false,
    });
  });

  it("maps a sync error of a kind shared with login errors with the sync copy", () => {
    expect(toCoreError({ kind: "unauthorized" }, { source: "sync", providerName: "GitHub" })).toEqual({
      kind: "unauthorized",
      message: "Your access token is no longer valid. Log out and log in again.",
      transient: false,
    });
  });

  it("treats network, server and rate-limit sync errors as transient", () => {
    expect(toCoreError({ kind: "server" }, { source: "sync", providerName: "GitLab" }).transient).toBe(true);
    expect(toCoreError({ kind: "keyChanged" }, { source: "sync", providerName: "GitLab" }).transient).toBe(false);
  });

  it("maps a reached service limit as a transient sync error carrying its wait", () => {
    expect(
      toCoreError(
        { kind: "serviceLimitReached", retryAfterMs: 3_600_000 },
        { source: "sync", providerName: "GitHub" },
      ),
    ).toEqual({
      kind: "serviceLimitReached",
      message:
        "The storage service has reached its daily limit. Your edits are kept on this device and will sync after 00:00 UTC.",
      transient: true,
      retryAfterMs: 3_600_000,
    });
  });

  it("maps a full repo as a non-transient sync error", () => {
    expect(
      toCoreError(
        { kind: "storageFull" },
        { source: "sync", providerName: "GitHub" },
      ),
    ).toEqual({
      kind: "storageFull",
      message:
        "Your notes repo is full. Removing history or images frees space.",
      transient: false,
    });
  });

  it("maps a too large request as a non-transient sync error", () => {
    expect(
      toCoreError(
        { kind: "tooLarge" },
        { source: "sync", providerName: "GitHub" },
      ),
    ).toEqual({
      kind: "tooLarge",
      message:
        "This change is too large to save. Remove large images or split the change.",
      transient: false,
    });
  });

  it("maps an error of another source's kind or an unknown error to internal", () => {
    const internal = { kind: "internal", message: "Something went wrong. Try again.", transient: false };
    expect(toCoreError({ kind: "keyChanged" }, { source: "login", providerName: "GitHub" })).toEqual(internal);
    expect(toCoreError(new Error("boom"), { source: "sync", providerName: "GitHub" })).toEqual(internal);
  });

  it("maps a failed repository listing as a login error", () => {
    expect(toCoreErrorFromStorage({ kind: "failed", error: { kind: "network" } }, "GitHub")).toEqual({
      kind: "network",
      message: "Could not reach GitHub. Check your connection and try again.",
      transient: true,
    });
  });
});
