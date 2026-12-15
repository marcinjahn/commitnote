import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Keyring } from "../crypto/keyring";
import { encryptName } from "../crypto/name-cipher";
import { decryptNote, encryptNote } from "../crypto/note-cipher";
import { parseNotesRepoId } from "../forge/native/notes-repo-id";
import type { Session } from "../session/session";
import { createHostSessionStore } from "./host-session-store";
import type { HostServices } from "./host-services";
import { createCryptoShim } from "./runtime/crypto-shim";
import {
  createNodeHostServices,
  type NodeHostServices,
} from "./testing/node-host-services";

const PASSPHRASE = "correct horse battery staple";

let host: NodeHostServices;

beforeEach(() => {
  host = createNodeHostServices();
  const shim = createCryptoShim(() => host);
  vi.stubGlobal("crypto", shim.crypto);
  vi.stubGlobal("CryptoKey", shim.CryptoKey);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function bytes(seed: number): Uint8Array<ArrayBuffer> {
  return Uint8Array.from({ length: 32 }, (_, index) => (seed + index) & 0xff);
}

async function makeSession(): Promise<Session> {
  const aes = (seed: number) =>
    crypto.subtle.importKey("raw", bytes(seed), "AES-GCM", false, [
      "encrypt",
      "decrypt",
    ]);
  const hmac = (seed: number) =>
    crypto.subtle.importKey(
      "raw",
      bytes(seed),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"],
    );
  const keyring: Keyring = {
    contentKey: await aes(1),
    nameKey: await aes(40),
    nameIvKey: await hmac(80),
    keyCheckKey: await hmac(120),
    authKey: await hmac(160),
  };
  return {
    repoUrl: "https://github.com/alice/notes",
    coordinates: { provider: "github", owner: "alice", repo: "notes" },
    accessToken: "token-123",
    keyring,
  };
}

describe("host session store", () => {
  it("restores a keyring that decrypts what the original encrypted", async () => {
    const session = await makeSession();
    const store = createHostSessionStore(host);
    expect(await store.start(session, { rememberMe: true })).toEqual({
      remembered: true,
    });

    const restored = await createHostSessionStore(host).loadRememberedSession();
    expect(restored).not.toBeNull();
    expect(restored).toMatchObject({
      repoUrl: session.repoUrl,
      coordinates: session.coordinates,
      accessToken: session.accessToken,
    });
    expect(restored!.keyring.contentKey).toBeInstanceOf(CryptoKey);

    const sealed = await encryptNote(session.keyring, "# secret");
    expect(await decryptNote(restored!.keyring, sealed)).toBe("# secret");
    expect(await encryptName(restored!.keyring, "Projects")).toBe(
      await encryptName(session.keyring, "Projects"),
    );
  });

  it("round-trips a Native storage session, which has no repo URL", async () => {
    const session: Session = {
      ...(await makeSession()),
      repoUrl: null,
      coordinates: {
        provider: "native",
        notesRepoId: parseNotesRepoId("0123456789abcdefghjkmnpqrstv")!,
      },
    };
    const save = vi.spyOn(host.rememberedSession, "save");
    await createHostSessionStore(host).start(session, { rememberMe: true });

    expect(save.mock.calls[0][0]).toMatchObject({
      repoUrl: null,
      coordinates: {
        provider: "native",
        notesRepoId: "0123456789abcdefghjkmnpqrstv",
      },
    });
    const restored = await createHostSessionStore(host).loadRememberedSession();
    expect(restored).toMatchObject({
      repoUrl: null,
      coordinates: session.coordinates,
    });
    expect(host.deviceSettings.getItem("commitnote.repoUrl")).toBeNull();
  });

  it("discards a Native storage record with a malformed notes repo ID", async () => {
    const session = await makeSession();
    await createHostSessionStore(host).start(session, { rememberMe: true });
    const record = (await host.rememberedSession.load())!;
    await host.rememberedSession.save({
      ...record,
      repoUrl: null,
      coordinates: { provider: "native", notesRepoId: "not-an-id" },
    });

    expect(
      await createHostSessionStore(host).loadRememberedSession(),
    ).toBeNull();
    expect(await host.rememberedSession.load()).toBeNull();
  });

  it("saves the auth key as a fifth handle and restores it", async () => {
    const session = await makeSession();
    const save = vi.spyOn(host.rememberedSession, "save");
    await createHostSessionStore(host).start(session, { rememberMe: true });

    expect(Object.keys(save.mock.calls[0][0].keys).sort()).toEqual([
      "authKey",
      "contentKey",
      "keyCheckKey",
      "nameIvKey",
      "nameKey",
    ]);

    const restored = await createHostSessionStore(host).loadRememberedSession();
    const message = bytes(9);
    const sign = async (key: CryptoKey) =>
      new Uint8Array(await crypto.subtle.sign("HMAC", key, message));
    expect(restored!.keyring.authKey).toBeInstanceOf(CryptoKey);
    expect(await sign(restored!.keyring.authKey!)).toEqual(
      await sign(session.keyring.authKey!),
    );
  });

  it("loads a host record without an auth key as a keyring with authKey null", async () => {
    const session = await makeSession();
    await createHostSessionStore(host).start(session, { rememberMe: true });
    const record = (await host.rememberedSession.load())!;
    delete record.keys.authKey;
    await host.rememberedSession.save(record);

    const restored = await createHostSessionStore(host).loadRememberedSession();

    expect(restored).not.toBeNull();
    expect(restored!.keyring.authKey).toBeNull();
    const sealed = await encryptNote(session.keyring, "# secret");
    expect(await decryptNote(restored!.keyring, sealed)).toBe("# secret");
  });

  it("never hands the host a passphrase", async () => {
    const session = await makeSession();
    const save = vi.spyOn(host.rememberedSession, "save");
    await createHostSessionStore(host).start(session, { rememberMe: true });

    expect(save).toHaveBeenCalledTimes(1);
    const record = save.mock.calls[0][0];
    expect(JSON.stringify(record)).not.toContain(PASSPHRASE);
    expect(Object.keys(record).sort()).toEqual([
      "accessToken",
      "coordinates",
      "keys",
      "repoUrl",
    ]);
    for (const handle of Object.values(record.keys)) {
      expect(typeof handle).toBe("string");
    }
  });

  it("saves nothing and clears an older record when rememberMe is false", async () => {
    const session = await makeSession();
    const store = createHostSessionStore(host);
    await store.start(session, { rememberMe: true });

    const save = vi.spyOn(host.rememberedSession, "save");
    expect(await store.start(session, { rememberMe: false })).toEqual({
      remembered: false,
    });
    expect(save).not.toHaveBeenCalled();
    expect(await store.loadRememberedSession()).toBeNull();
  });

  it("persists the last-repository hints even without rememberMe", async () => {
    const session = await makeSession();
    await createHostSessionStore(host).start(session, { rememberMe: false });

    const next = createHostSessionStore(host);
    expect(next.lastRepoUrl()).toBe(session.repoUrl);
    expect(next.lastProviderId()).toBe("github");
    expect(host.deviceSettings.getItem("commitnote.repoUrl")).toBe(
      session.repoUrl,
    );
    expect(host.deviceSettings.getItem("commitnote.provider")).toBe("github");
  });

  it("reads the last provider from the legacy key when the new one is absent", () => {
    host.deviceSettings.setItem("commitnote.forge", "gitlab");
    expect(createHostSessionStore(host).lastProviderId()).toBe("gitlab");

    host.deviceSettings.setItem("commitnote.provider", "github");
    expect(createHostSessionStore(host).lastProviderId()).toBe("github");
  });

  it("clear forgets the session but keeps the hints", async () => {
    const session = await makeSession();
    const store = createHostSessionStore(host);
    await store.start(session, { rememberMe: true });
    await store.clear();

    expect(await store.loadRememberedSession()).toBeNull();
    expect(store.lastRepoUrl()).toBe(session.repoUrl);
  });

  it("discards a malformed host record", async () => {
    const clear = vi.fn(async () => {});
    const broken = {
      ...host,
      rememberedSession: {
        save: async () => {},
        load: async () =>
          ({
            repoUrl: "x",
            accessToken: "t",
            coordinates: { provider: "bitbucket", owner: "a", repo: "b" },
            keys: {},
          }) as never,
        clear,
      },
    } satisfies HostServices;

    expect(
      await createHostSessionStore(broken).loadRememberedSession(),
    ).toBeNull();
    expect(clear).toHaveBeenCalled();
  });

  it("discards a host record whose auth key handle is not a string", async () => {
    const session = await makeSession();
    await createHostSessionStore(host).start(session, { rememberMe: true });
    const record = (await host.rememberedSession.load())!;
    const clear = vi.fn(async () => {});
    const broken = {
      ...host,
      rememberedSession: {
        save: async () => {},
        load: async () =>
          ({ ...record, keys: { ...record.keys, authKey: 7 } }) as never,
        clear,
      },
    } satisfies HostServices;

    expect(
      await createHostSessionStore(broken).loadRememberedSession(),
    ).toBeNull();
    expect(clear).toHaveBeenCalled();
  });

  it("reports remembered false when the host cannot save", async () => {
    const session = await makeSession();
    vi.spyOn(host.rememberedSession, "save").mockRejectedValue(
      new Error("keychain"),
    );
    expect(
      await createHostSessionStore(host).start(session, { rememberMe: true }),
    ).toEqual({ remembered: false });
  });

  it("returns null when nothing is remembered", async () => {
    expect(
      await createHostSessionStore(host).loadRememberedSession(),
    ).toBeNull();
  });
});
