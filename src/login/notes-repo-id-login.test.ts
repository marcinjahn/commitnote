import { describe, expect, it, vi } from "vitest";
import { deriveAuthToken } from "../crypto/auth-token";
import { createRepoConfig, verifyKeyCheck } from "../crypto/keyring";
import { parseRepoConfig } from "../crypto/repo-config";
import { fastArgon2id } from "../crypto/testing/test-keyring";
import { StorageError, type StorageErrorKind } from "../forge/errors";
import {
  formatNotesRepoId,
  generateNotesRepoId,
  type NotesRepoId,
} from "../forge/native/notes-repo-id";
import type { StorageAdapterFactory } from "../forge/registry";
import type { StorageAdapter } from "../forge/storage-adapter";
import type {
  AccessTokenAndRepositoryLogin,
  NotesRepoIdLogin,
} from "../forge/storage-provider";
import type { Session } from "../session/session";
import { resumeSession, type LoginDependencies } from "./login";
import {
  checkKeyChange,
  createNotesRepo,
  keyChangeConfirmation,
  openNotesRepo,
  sessionAfterPassphraseChange,
} from "./notes-repo-id-login";

interface StoredNotesRepo {
  publicParameters: string;
  authToken: string;
  head: string;
}

const PASSPHRASE = "correct horse battery staple";

const ACCESS_TOKEN_LOGIN: AccessTokenAndRepositoryLogin = {
  kind: "access-token-and-repository",
  accessTokenCreationUrl: () => "https://forge.invalid/token",
  repositoryCreationUrl: () => "https://forge.invalid/new",
  listRepositories: async () => [],
};

const random = (length: number) =>
  Uint8Array.from({ length }, (_, index) => (index * 7 + 3) % 256);

/** The storage service as far as login sees it, in memory. */
function fakeStorageService() {
  const repos = new Map<string, StoredNotesRepo>();
  const reads: string[] = [];
  let failure: StorageError | null = null;

  const authorized = (id: string, token: string): StoredNotesRepo => {
    if (failure !== null) throw failure;
    const repo = repos.get(id);
    if (repo === undefined) throw new StorageError("NotFound");
    if (repo.authToken !== token) throw new StorageError("Unauthorized");
    return repo;
  };

  const loginMethod: NotesRepoIdLogin = {
    kind: "notes-repo-id",
    async readPublicParameters(notesRepoId) {
      reads.push(notesRepoId);
      if (failure !== null) throw failure;
      return repos.get(notesRepoId)?.publicParameters ?? null;
    },
  };

  const createAdapter: StorageAdapterFactory = (coordinates, options) => {
    if (coordinates.provider !== "native") {
      throw new Error("only Native storage is faked");
    }
    const { notesRepoId } = coordinates;
    const adapter: Partial<StorageAdapter> = {
      async initialize(configText) {
        if (failure !== null) throw failure;
        if (repos.has(notesRepoId)) return { kind: "stale" };
        repos.set(notesRepoId, {
          publicParameters: configText,
          authToken: options.accessToken,
          head: "head-1",
        });
        return { kind: "ok", head: "head-1" };
      },
      async getHead() {
        return authorized(notesRepoId, options.accessToken).head;
      },
      async inspect() {
        const repo = authorized(notesRepoId, options.accessToken);
        return {
          kind: "populated",
          canWrite: true,
          main: {
            head: repo.head,
            repoConfigText: repo.publicParameters,
            rootEntries: null,
          },
        };
      },
    };
    return adapter as StorageAdapter;
  };

  const deps: LoginDependencies = {
    createAdapter,
    loginMethodOf: (provider) =>
      provider === "native" ? loginMethod : undefined,
    argon2id: fastArgon2id,
    random,
  };

  return {
    repos,
    reads,
    deps,
    loginMethod,
    failWith(kind: StorageErrorKind, retryAfterMs?: number) {
      failure = new StorageError(kind, { retryAfterMs });
    },
    heal() {
      failure = null;
    },
  };
}

async function createdNotesRepo(service = fakeStorageService()) {
  const created = await createNotesRepo(
    { provider: "native", passphrase: PASSPHRASE },
    service.deps,
  );
  if (created.kind !== "loggedIn") {
    throw new Error(`expected loggedIn, got ${JSON.stringify(created)}`);
  }
  return { service, created };
}

async function rekey(
  service: ReturnType<typeof fakeStorageService>,
  notesRepoId: NotesRepoId,
  passphrase: string,
): Promise<void> {
  const { configText, keyring } = await createRepoConfig(passphrase, {
    argon2id: fastArgon2id,
    random: (length) => random(length).reverse(),
  });
  service.repos.set(notesRepoId, {
    publicParameters: configText,
    authToken: await deriveAuthToken(keyring.authKey!),
    head: "head-2",
  });
}

describe("createNotesRepo", () => {
  it("creates a notes repo under a generated ID and logs in", async () => {
    const { service, created } = await createdNotesRepo();

    const notesRepoId = generateNotesRepoId(random);
    expect(created.notesRepoId).toBe(notesRepoId);
    expect(created.head).toBe("head-1");
    expect(created.session.repoUrl).toBeNull();
    expect(created.session.coordinates).toEqual({
      provider: "native",
      notesRepoId,
    });
    expect(created.session.accessToken).toBe(
      await deriveAuthToken(created.session.keyring.authKey!),
    );
    expect(service.repos.get(notesRepoId)?.authToken).toBe(
      created.session.accessToken,
    );
  });

  it("reports its steps", async () => {
    const steps: string[] = [];

    await createNotesRepo(
      { provider: "native", passphrase: PASSPHRASE },
      fakeStorageService().deps,
      (step) => steps.push(step),
    );

    expect(steps).toEqual(["derivingKeys", "initializing"]);
  });

  it("fails without retrying when the generated ID is taken", async () => {
    const service = fakeStorageService();
    service.repos.set(generateNotesRepoId(random), {
      publicParameters: "{}",
      authToken: "other",
      head: "head-0",
    });

    const result = await createNotesRepo(
      { provider: "native", passphrase: PASSPHRASE },
      service.deps,
    );

    expect(result).toEqual({
      kind: "failed",
      error: { kind: "initializationRaced" },
    });
    expect(service.repos.size).toBe(1);
  });

  it("maps an unreachable service to a transient network error", async () => {
    const service = fakeStorageService();
    service.failWith("Network");

    const result = await createNotesRepo(
      { provider: "native", passphrase: PASSPHRASE },
      service.deps,
    );

    expect(result).toEqual({ kind: "failed", error: { kind: "network" } });
  });

  it("maps a reached service limit to serviceLimitReached", async () => {
    const service = fakeStorageService();
    service.failWith("ServiceLimitReached", 3_600_000);

    const result = await createNotesRepo(
      { provider: "native", passphrase: PASSPHRASE },
      service.deps,
    );

    expect(result).toEqual({
      kind: "failed",
      error: { kind: "serviceLimitReached", retryAfterMs: 3_600_000 },
    });
  });
});

describe("openNotesRepo", () => {
  it("opens a created notes repo with its passphrase, in any display form", async () => {
    const { service, created } = await createdNotesRepo();

    const result = await openNotesRepo(
      {
        provider: "native",
        notesRepoId: formatNotesRepoId(created.notesRepoId).toUpperCase(),
        passphrase: PASSPHRASE,
      },
      service.deps,
    );

    expect(result).toMatchObject({
      kind: "loggedIn",
      head: created.head,
      session: {
        repoUrl: null,
        coordinates: created.session.coordinates,
        accessToken: created.session.accessToken,
      },
    });
  });

  it("publishes the config the created keyring verifies against", async () => {
    const { service, created } = await createdNotesRepo();

    const publicParameters = await service.loginMethod.readPublicParameters(
      created.notesRepoId,
    );

    const parsed = parseRepoConfig(publicParameters!);
    if (parsed.kind !== "valid") throw new Error("expected a valid config");
    expect(await verifyKeyCheck(created.session.keyring, parsed.config)).toBe(
      true,
    );
  });

  it("fails with wrongPassphrase for another passphrase", async () => {
    const { service, created } = await createdNotesRepo();

    const result = await openNotesRepo(
      {
        provider: "native",
        notesRepoId: created.notesRepoId,
        passphrase: "another passphrase",
      },
      service.deps,
    );

    expect(result).toEqual({
      kind: "failed",
      error: { kind: "wrongPassphrase" },
    });
  });

  it("fails with unknownNotesRepo for a malformed ID without a request", async () => {
    const service = fakeStorageService();

    const result = await openNotesRepo(
      { provider: "native", notesRepoId: "not an id", passphrase: PASSPHRASE },
      service.deps,
    );

    expect(result).toEqual({
      kind: "failed",
      error: { kind: "unknownNotesRepo" },
    });
    expect(service.reads).toEqual([]);
  });

  it("fails with unknownNotesRepo for an ID no notes repo has", async () => {
    const service = fakeStorageService();

    const result = await openNotesRepo(
      {
        provider: "native",
        notesRepoId: generateNotesRepoId(random),
        passphrase: PASSPHRASE,
      },
      service.deps,
    );

    expect(result).toEqual({
      kind: "failed",
      error: { kind: "unknownNotesRepo" },
    });
  });

  it("fails with foreign for public parameters that are not a repo config", async () => {
    const service = fakeStorageService();
    const notesRepoId = generateNotesRepoId(random);
    service.repos.set(notesRepoId, {
      publicParameters: "not json",
      authToken: "token",
      head: "head-1",
    });

    const result = await openNotesRepo(
      { provider: "native", notesRepoId, passphrase: PASSPHRASE },
      service.deps,
    );

    expect(result).toEqual({ kind: "failed", error: { kind: "foreign" } });
  });

  it("fails with wrongPassphrase when the credentials change between the two reads", async () => {
    const { service, created } = await createdNotesRepo();
    const original = service.repos.get(created.notesRepoId)!;
    service.repos.set(created.notesRepoId, {
      ...original,
      authToken: "changed meanwhile",
    });

    const result = await openNotesRepo(
      {
        provider: "native",
        notesRepoId: created.notesRepoId,
        passphrase: PASSPHRASE,
      },
      service.deps,
    );

    expect(result).toEqual({
      kind: "failed",
      error: { kind: "wrongPassphrase" },
    });
  });

  it("maps an unreachable service to a transient network error", async () => {
    const { service, created } = await createdNotesRepo();
    service.failWith("Network");

    const result = await openNotesRepo(
      {
        provider: "native",
        notesRepoId: created.notesRepoId,
        passphrase: PASSPHRASE,
      },
      service.deps,
    );

    expect(result).toEqual({ kind: "failed", error: { kind: "network" } });
  });

  it("maps a reached service limit to serviceLimitReached", async () => {
    const { service, created } = await createdNotesRepo();
    service.failWith("ServiceLimitReached");

    const result = await openNotesRepo(
      {
        provider: "native",
        notesRepoId: created.notesRepoId,
        passphrase: PASSPHRASE,
      },
      service.deps,
    );

    expect(result).toEqual({
      kind: "failed",
      error: { kind: "serviceLimitReached", retryAfterMs: 60_000 },
    });
  });
});

describe("checkKeyChange", () => {
  it("is unchanged while the public parameters match the keyring", async () => {
    const { service, created } = await createdNotesRepo();

    expect(
      await checkKeyChange(
        service.loginMethod,
        { provider: "native", notesRepoId: created.notesRepoId },
        created.session.keyring,
      ),
    ).toBe("unchanged");
  });

  it("is changed once the public parameters belong to another passphrase", async () => {
    const { service, created } = await createdNotesRepo();
    await rekey(service, created.notesRepoId, "a new passphrase");

    expect(
      await checkKeyChange(
        service.loginMethod,
        { provider: "native", notesRepoId: created.notesRepoId },
        created.session.keyring,
      ),
    ).toBe("changed");
  });

  it("is unchanged when the public parameters cannot be read or understood", async () => {
    const { service, created } = await createdNotesRepo();
    const coordinates = {
      provider: "native",
      notesRepoId: created.notesRepoId,
    } as const;
    const check = () =>
      checkKeyChange(service.loginMethod, coordinates, created.session.keyring);

    service.failWith("Network");
    expect(await check()).toBe("unchanged");
    service.heal();
    service.repos.get(created.notesRepoId)!.publicParameters = "not json";
    expect(await check()).toBe("unchanged");
    service.repos.delete(created.notesRepoId);
    expect(await check()).toBe("unchanged");
  });
});

describe("keyChangeConfirmation", () => {
  it("confirms a key change of a notes repo ID session", async () => {
    const { service, created } = await createdNotesRepo();
    const confirm = keyChangeConfirmation(created.session, service.loginMethod);

    expect(await confirm?.()).toBe(false);
    await rekey(service, created.notesRepoId, "a new passphrase");
    expect(await confirm?.()).toBe(true);
  });

  it("is absent for an access token login", async () => {
    const { created } = await createdNotesRepo();

    expect(
      keyChangeConfirmation(created.session, ACCESS_TOKEN_LOGIN),
    ).toBeUndefined();
  });
});

describe("sessionAfterPassphraseChange", () => {
  it("switches a notes repo ID session to the new keyring's auth token", async () => {
    const { service, created } = await createdNotesRepo();
    const { keyring } = await createRepoConfig("a new passphrase", {
      argon2id: fastArgon2id,
    });

    const session = await sessionAfterPassphraseChange(
      created.session,
      keyring,
      service.loginMethod,
    );

    expect(session).toEqual({
      ...created.session,
      keyring,
      accessToken: await deriveAuthToken(keyring.authKey!),
    });
  });

  it("keeps the access token of an access token login", async () => {
    const { created } = await createdNotesRepo();
    const forgeSession: Session = {
      repoUrl: "https://github.com/someone/notes",
      coordinates: { provider: "github", owner: "someone", repo: "notes" },
      accessToken: "forge token",
      keyring: created.session.keyring,
    };
    const { keyring } = await createRepoConfig("a new passphrase", {
      argon2id: fastArgon2id,
    });

    const session = await sessionAfterPassphraseChange(
      forgeSession,
      keyring,
      ACCESS_TOKEN_LOGIN,
    );

    expect(session).toEqual({ ...forgeSession, keyring });
  });
});

describe("resumeSession of a notes repo ID session", () => {
  it("logs in again while nothing changed", async () => {
    const { service, created } = await createdNotesRepo();

    const result = await resumeSession(created.session, service.deps);

    expect(result).toMatchObject({
      kind: "loggedIn",
      session: created.session,
      head: created.head,
    });
  });

  it("fails with wrongPassphrase when the public parameters changed", async () => {
    const { service, created } = await createdNotesRepo();
    await rekey(service, created.notesRepoId, "a new passphrase");

    const result = await resumeSession(created.session, service.deps);

    expect(result).toEqual({
      kind: "failed",
      error: { kind: "wrongPassphrase" },
    });
  });

  it("fails with unauthorized when the public parameters did not change", async () => {
    const { service, created } = await createdNotesRepo();
    service.repos.get(created.notesRepoId)!.authToken = "rotated";

    const result = await resumeSession(created.session, service.deps);

    expect(result).toEqual({ kind: "failed", error: { kind: "unauthorized" } });
  });

  it("keeps unauthorized when the public parameters cannot be re-read", async () => {
    const { service, created } = await createdNotesRepo();
    service.repos.get(created.notesRepoId)!.authToken = "rotated";
    vi.spyOn(service.loginMethod, "readPublicParameters").mockRejectedValue(
      new StorageError("Network"),
    );

    const result = await resumeSession(created.session, service.deps);

    expect(result).toEqual({ kind: "failed", error: { kind: "unauthorized" } });
  });
});
