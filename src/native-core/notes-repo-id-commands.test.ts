import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { NativeCoreHandle } from "./api";
import {
  createCoreTestContext,
  type CoreTestContext,
} from "./testing/core-test-harness";
import { withInMemoryNativeStorage } from "./testing/in-memory-native-storage";

const PASSPHRASE = "violet tractor whispers under 41 frozen lanterns";
const UNUSED_ID = "0123 4567 89ab cdef ghjk mnpq rstv";
const DISPLAY_FORM = /^[a-z0-9]{4}(-[a-z0-9]{4}){6}$/;

let ctx: CoreTestContext;

beforeEach(async () => {
  ctx = await createCoreTestContext();
});

afterEach(() => {
  ctx.dispose();
});

function startWithNativeStorage(): NativeCoreHandle {
  return ctx.startCore(withInMemoryNativeStorage(ctx.registry));
}

async function createNotesRepoWith(
  core: NativeCoreHandle,
): Promise<{ notesRepoId: string }> {
  return ctx.call(core, "login.createNotesRepo", {
    provider: "native",
    passphrase: PASSPHRASE,
  });
}

describe("login.createNotesRepo", () => {
  it("creates a notes repo, returns its ID in display form and starts the app", async () => {
    const core = startWithNativeStorage();

    const result = await createNotesRepoWith(core);

    expect(result).toEqual({
      kind: "loggedIn",
      notesRepoId: expect.stringMatching(DISPLAY_FORM),
    });
    expect(ctx.events("loadingProgress")).toContainEqual({
      step: "initializing",
      message: "Setting up notes repo…",
    });
    expect(await ctx.call(core, "tree.get")).toEqual({ tree: expect.any(Array) });
    expect(await ctx.host.rememberedSession.load()).toMatchObject({
      repoUrl: null,
      coordinates: { provider: "native" },
    });
  });

  it("rejects a provider that does not log in by notes repo ID", async () => {
    const core = startWithNativeStorage();

    for (const provider of ["github", "gitlab"]) {
      expect(
        await ctx.send(core, "login.createNotesRepo", {
          provider,
          passphrase: PASSPHRASE,
        }),
      ).toMatchObject({ ok: false, error: { kind: "invalidParams" } });
    }
    expect(await ctx.host.rememberedSession.load()).toBeNull();
  });

  it("rejects Native storage when the build has none", async () => {
    const response = await ctx.send(ctx.startCore(), "login.createNotesRepo", {
      provider: "native",
      passphrase: PASSPHRASE,
    });

    expect(response).toMatchObject({
      ok: false,
      error: { kind: "invalidParams" },
    });
  });
});

describe("login.openNotesRepo", () => {
  it("logs in with the ID as typed, in upper case with spaces", async () => {
    const registry = withInMemoryNativeStorage(ctx.registry);
    const { notesRepoId } = await createNotesRepoWith(ctx.startCore(registry));
    await ctx.host.rememberedSession.clear();

    const opener = ctx.startCore(registry);
    const result = await ctx.call(opener, "login.openNotesRepo", {
      provider: "native",
      notesRepoId: notesRepoId.replaceAll("-", " ").toUpperCase(),
      passphrase: PASSPHRASE,
    });

    expect(result).toEqual({ kind: "loggedIn" });
    expect(await ctx.host.rememberedSession.load()).toMatchObject({
      repoUrl: null,
      coordinates: { provider: "native" },
    });
    expect(await ctx.call(opener, "tree.get")).toEqual({ tree: expect.any(Array) });
  });

  it("rejects a wrong passphrase", async () => {
    const registry = withInMemoryNativeStorage(ctx.registry);
    const { notesRepoId } = await createNotesRepoWith(ctx.startCore(registry));
    await ctx.host.rememberedSession.clear();

    const response = await ctx.send(
      ctx.startCore(registry),
      "login.openNotesRepo",
      { provider: "native", notesRepoId, passphrase: "not the passphrase" },
    );

    expect(response).toMatchObject({
      ok: false,
      error: { kind: "wrongPassphrase" },
    });
    expect(await ctx.host.rememberedSession.load()).toBeNull();
  });

  it("rejects an ID no notes repo has", async () => {
    const core = startWithNativeStorage();

    for (const notesRepoId of [UNUSED_ID, "not an id"]) {
      expect(
        await ctx.send(core, "login.openNotesRepo", {
          provider: "native",
          notesRepoId,
          passphrase: PASSPHRASE,
        }),
      ).toMatchObject({ ok: false, error: { kind: "unknownNotesRepo" } });
    }
  });

  it("rejects a forge provider id", async () => {
    const core = startWithNativeStorage();

    expect(
      await ctx.send(core, "login.openNotesRepo", {
        provider: "github",
        notesRepoId: UNUSED_ID,
        passphrase: PASSPHRASE,
      }),
    ).toMatchObject({ ok: false, error: { kind: "invalidParams" } });
  });

  it("rejects missing parameters", async () => {
    const core = startWithNativeStorage();

    expect(
      await ctx.send(core, "login.openNotesRepo", {
        provider: "native",
        passphrase: PASSPHRASE,
      }),
    ).toMatchObject({ ok: false, error: { kind: "invalidParams" } });
  });
});
