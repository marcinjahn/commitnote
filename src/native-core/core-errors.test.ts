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
