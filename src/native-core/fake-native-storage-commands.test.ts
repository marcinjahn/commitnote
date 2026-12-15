import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NATIVE_CAPABILITIES } from "../forge/native/native-capabilities";
import { FAKE_NATIVE_SAMPLE_NOTES_REPO_ID } from "../testing/fake-forge/fake-native-sample-id";
import { SAMPLE_NOTES_REPO_PASSPHRASE } from "../testing/sample-notes-repo/sample-source";
import type { ProviderView } from "./api";
import {
  createCoreTestContext,
  type CoreTestContext,
} from "./testing/core-test-harness";

const PASSPHRASE = "violet tractor whispers under 41 frozen lanterns";
const UNUSED_ID = "0123 4567 89ab cdef ghjk mnpq rstv";
const DISPLAY_FORM = /^[a-z0-9]{4}(-[a-z0-9]{4}){6}$/;

let ctx: CoreTestContext;

beforeEach(async () => {
  ctx = await createCoreTestContext({ nativeStorage: true });
});

afterEach(() => {
  ctx.dispose();
});

describe("session.notesRepoId", () => {
  it("is the display ID for a Native storage session", async () => {
    const core = ctx.startCore();
    await ctx.call(core, "login.openNotesRepo", {
      provider: "native",
      notesRepoId: FAKE_NATIVE_SAMPLE_NOTES_REPO_ID,
      passphrase: SAMPLE_NOTES_REPO_PASSPHRASE,
    });

    const { notesRepoId } = await ctx.call(core, "session.notesRepoId");

    expect(notesRepoId).toMatch(DISPLAY_FORM);
    expect(notesRepoId?.replaceAll("-", "")).toBe(
      FAKE_NATIVE_SAMPLE_NOTES_REPO_ID,
    );
  });

  it("is null for a forge session", async () => {
    const core = ctx.startCore();
    await ctx.logIn(core);

    expect(await ctx.call(core, "session.notesRepoId")).toEqual({
      notesRepoId: null,
    });
  });

  it("is null with no session", async () => {
    expect(await ctx.call(ctx.startCore(), "session.notesRepoId")).toEqual({
      notesRepoId: null,
    });
  });
});

describe("the fake registry with Native storage", () => {
  it("lists Native storage first with its capabilities and login method", async () => {
    const { providers } = await ctx.call(ctx.startCore(), "providers.list");

    expect(providers.map(({ id }: ProviderView) => id)).toEqual([
      "native",
      "github",
      "gitlab",
    ]);
    expect(providers[0]).toEqual({
      id: "native",
      name: "Native storage",
      capabilities: NATIVE_CAPABILITIES,
      loginMethod: { kind: "notes-repo-id" },
    });
  });

  it("opens the seeded notes repo with the sample passphrase", async () => {
    const core = ctx.startCore();

    const result = await ctx.call(core, "login.openNotesRepo", {
      provider: "native",
      notesRepoId: FAKE_NATIVE_SAMPLE_NOTES_REPO_ID,
      passphrase: SAMPLE_NOTES_REPO_PASSPHRASE,
    });

    expect(result).toEqual({ kind: "loggedIn" });
    expect(await ctx.call(core, "tree.get")).toEqual({ tree: expect.any(Array) });
  });

  it("opens a created notes repo by the ID it returned, after logout", async () => {
    const core = ctx.startCore();
    const { notesRepoId } = await ctx.call(core, "login.createNotesRepo", {
      provider: "native",
      passphrase: PASSPHRASE,
    });
    expect(notesRepoId).toMatch(DISPLAY_FORM);
    await ctx.call(core, "session.logout", { anyway: false });

    const result = await ctx.call(core, "login.openNotesRepo", {
      provider: "native",
      notesRepoId,
      passphrase: PASSPHRASE,
    });

    expect(result).toEqual({ kind: "loggedIn" });
  });

  it("rejects an unknown notes repo ID", async () => {
    const response = await ctx.send(ctx.startCore(), "login.openNotesRepo", {
      provider: "native",
      notesRepoId: UNUSED_ID,
      passphrase: PASSPHRASE,
    });

    expect(response).toMatchObject({
      ok: false,
      error: { kind: "unknownNotesRepo" },
    });
  });

  it("rejects a wrong passphrase", async () => {
    const response = await ctx.send(ctx.startCore(), "login.openNotesRepo", {
      provider: "native",
      notesRepoId: FAKE_NATIVE_SAMPLE_NOTES_REPO_ID,
      passphrase: "not the passphrase",
    });

    expect(response).toMatchObject({
      ok: false,
      error: { kind: "wrongPassphrase" },
    });
  });
});
