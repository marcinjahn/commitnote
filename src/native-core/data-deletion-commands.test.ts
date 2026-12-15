import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_NATIVE_SAMPLE_NOTES_REPO_ID } from "../testing/fake-forge/fake-native-sample-id";
import { SAMPLE_NOTES_REPO_PASSPHRASE } from "../testing/sample-notes-repo/sample-source";
import {
  DATA_DELETED_NOTICE,
  DATA_DELETION_CONFIRM_LABEL,
  DATA_DELETION_RETRY_LABEL,
  DATA_DELETION_WRONG_PASSPHRASE_MESSAGE,
  notesRepoGoneLoginMessage,
} from "../ui/data-deletion/data-deletion-messages";
import { notesRepoGoneView } from "../ui/data-deletion/data-deletion-view";
import { providerWording } from "../ui/provider-wording";
import type { NativeCoreHandle } from "./api";
import {
  createCoreTestContext,
  type CoreTestContext,
} from "./testing/core-test-harness";
import { createFakeCommands } from "./testing/fake-commands";

const NOTES_REPO_ID = FAKE_NATIVE_SAMPLE_NOTES_REPO_ID;
const DISPLAY_ID = "7k3m-9q2x-5b8d-4f6h-1j0n-3p5r-7t9v";

let ctx: CoreTestContext;

beforeEach(async () => {
  ctx = await createCoreTestContext({ nativeStorage: true });
});

afterEach(() => {
  ctx.dispose();
});

function startCore(): NativeCoreHandle {
  return ctx.startCore(undefined, (app) =>
    createFakeCommands({
      getApp: () => app,
      controls: async () => ctx.controls,
      host: ctx.host,
    }),
  );
}

async function openNativeSample(core: NativeCoreHandle): Promise<void> {
  expect(
    await ctx.call(core, "login.openNotesRepo", {
      provider: "native",
      notesRepoId: NOTES_REPO_ID,
      passphrase: SAMPLE_NOTES_REPO_PASSPHRASE,
    }),
  ).toEqual({ kind: "loggedIn" });
}

async function shareWelcome(core: NativeCoreHandle): Promise<void> {
  const { outcome } = await ctx.call(core, "share.create", {
    path: ["Welcome"],
    password: "",
    label: "",
    autoUpdate: false,
  });
  expect(outcome.kind).toBe("created");
}

function nativeWording() {
  return providerWording(ctx.registry.native!);
}

describe("dataDeletion.form", () => {
  it("serves the message for a provider whose data the user deletes", async () => {
    const core = startCore();
    await ctx.logIn(core);

    const { form } = await ctx.call(core, "dataDeletion.form");

    expect(form.kind).toBe("byUser");
    expect(form.copy).toMatchObject({
      title: "Delete all data",
      closeLabel: "Close",
      logOutLabel: "Log out",
    });
    const body = form.copy.body.join("\n");
    expect(body).toContain("sample/notes");
    expect(body).toContain("secret gists");
    expect(body).toContain(
      "open its Settings and choose Delete this repository",
    );
  });

  it("serves the confirmation for Native storage", async () => {
    const core = startCore();
    await openNativeSample(core);

    const { form } = await ctx.call(core, "dataDeletion.form");

    expect(form.kind).toBe("byApp");
    expect(form.copy).toMatchObject({
      title: "Delete all data",
      confirmLabel: DATA_DELETION_CONFIRM_LABEL,
      passphraseLabel: "Passphrase",
    });
    expect(form.copy.body).toHaveLength(1);
  });

  it("is not ready without a session", async () => {
    expect(await ctx.send(startCore(), "dataDeletion.form")).toMatchObject({
      ok: false,
      error: { kind: "notReady" },
    });
  });
});

describe("dataDeletion.start", () => {
  it("keeps everything on a wrong passphrase", async () => {
    const core = startCore();
    await openNativeSample(core);

    const { outcome } = await ctx.call(core, "dataDeletion.start", {
      passphrase: "not the passphrase",
    });

    expect(outcome).toEqual({
      kind: "failed",
      message: DATA_DELETION_WRONG_PASSPHRASE_MESSAGE,
      clearPassphrase: true,
    });
    expect(ctx.events("sessionEnded")).toEqual([]);
    expect(await ctx.host.rememberedSession.load()).not.toBeNull();
  });

  it("deletes the shares and the notes repo, then ends the session", async () => {
    const core = startCore();
    await openNativeSample(core);
    await shareWelcome(core);

    const { outcome } = await ctx.call(core, "dataDeletion.start", {
      passphrase: SAMPLE_NOTES_REPO_PASSPHRASE,
    });

    expect(outcome).toEqual({ kind: "deleted" });
    expect(ctx.events("sessionEnded")).toEqual([
      { reason: "dataDeleted", notice: DATA_DELETED_NOTICE },
    ]);
    expect(await ctx.host.rememberedSession.load()).toBeNull();
    expect(await ctx.host.blobCache.listRepos()).toEqual([]);
    expect(
      await ctx.send(core, "login.openNotesRepo", {
        provider: "native",
        notesRepoId: NOTES_REPO_ID,
        passphrase: SAMPLE_NOTES_REPO_PASSPHRASE,
      }),
    ).toMatchObject({ ok: false, error: { kind: "unknownNotesRepo" } });
  });

  it("offers to try again when a share could not be deleted, and continues", async () => {
    const core = startCore();
    await openNativeSample(core);
    await shareWelcome(core);
    ctx.controls.failNext(NOTES_REPO_ID, "deleteShare", "Network");

    const first = await ctx.call(core, "dataDeletion.start", {
      passphrase: SAMPLE_NOTES_REPO_PASSPHRASE,
    });

    expect(first.outcome).toMatchObject({
      kind: "retry",
      retryLabel: DATA_DELETION_RETRY_LABEL,
    });
    expect(ctx.events("sessionEnded")).toEqual([]);

    const second = await ctx.call(core, "dataDeletion.continue");

    expect(second.outcome).toEqual({ kind: "deleted" });
    expect(ctx.events("sessionEnded")).toEqual([
      { reason: "dataDeleted", notice: DATA_DELETED_NOTICE },
    ]);
  });

  it("has nothing to continue after cancel", async () => {
    const core = startCore();
    await openNativeSample(core);
    await shareWelcome(core);
    ctx.controls.failNext(NOTES_REPO_ID, "deleteShare", "Network");
    await ctx.call(core, "dataDeletion.start", {
      passphrase: SAMPLE_NOTES_REPO_PASSPHRASE,
    });

    expect(await ctx.call(core, "dataDeletion.cancel")).toEqual({});

    expect(await ctx.send(core, "dataDeletion.continue")).toMatchObject({
      ok: false,
      error: { kind: "notReady" },
    });
  });

  it("is refused for a provider whose data the user deletes", async () => {
    const core = startCore();
    await ctx.logIn(core);

    expect(
      await ctx.send(core, "dataDeletion.start", {
        passphrase: SAMPLE_NOTES_REPO_PASSPHRASE,
      }),
    ).toMatchObject({ ok: false, error: { kind: "invalidParams" } });
  });
});

describe("a notes repo deleted elsewhere", () => {
  it("reports notesRepoGone once when a refresh finds it gone", async () => {
    const core = startCore();
    await openNativeSample(core);

    await ctx.call(core, "fake.deleteNotesRepo", { notesRepoId: DISPLAY_ID });
    expect(await ctx.send(core, "sync.refresh")).toMatchObject({
      ok: false,
      error: { kind: "notesRepoGone" },
    });

    expect(ctx.events("notesRepoGone")).toEqual([
      notesRepoGoneView(nativeWording()),
    ]);
    await ctx.send(core, "sync.refresh");
    expect(ctx.events("notesRepoGone")).toHaveLength(1);
  });

  it("rejects an unknown notes repo ID", async () => {
    expect(
      await ctx.send(startCore(), "fake.deleteNotesRepo", {
        notesRepoId: "0123 4567 89ab cdef ghjk mnpq rstv",
      }),
    ).toMatchObject({ ok: false, error: { kind: "invalidParams" } });
  });

  it("ends the session on login when resuming finds it gone", async () => {
    await openNativeSample(startCore());
    ctx.cores[0]!.stop();
    ctx.controls.deleteNotesRepo(NOTES_REPO_ID);

    expect(await ctx.call(startCore(), "session.resume")).toEqual({
      kind: "failed",
      error: {
        kind: "notesRepoGone",
        message: notesRepoGoneLoginMessage(nativeWording()),
        transient: false,
      },
      canRetry: false,
    });
    expect(await ctx.host.rememberedSession.load()).toBeNull();
  });
});

describe("session.removeLocalData", () => {
  it("removes the local data and ends the session", async () => {
    const core = startCore();
    await openNativeSample(core);

    expect(await ctx.call(core, "session.removeLocalData")).toEqual({});

    expect(ctx.events("sessionEnded")).toEqual([
      { reason: "removedFromDevice", notice: null },
    ]);
    expect(await ctx.host.rememberedSession.load()).toBeNull();
    expect(await ctx.host.blobCache.listRepos()).toEqual([]);
    expect(await ctx.call(core, "session.resume")).toEqual({ kind: "none" });
  });

  it("is not ready without a session", async () => {
    expect(
      await ctx.send(startCore(), "session.removeLocalData"),
    ).toMatchObject({ ok: false, error: { kind: "notReady" } });
  });
});
