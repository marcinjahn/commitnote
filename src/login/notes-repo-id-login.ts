import { deriveAuthToken } from "../crypto/auth-token";
import {
  createRepoConfig,
  deriveKeyring,
  verifyKeyCheck,
  type Keyring,
} from "../crypto/keyring";
import { secureRandom } from "../crypto/random";
import { isStorageError } from "../forge/errors";
import {
  generateNotesRepoId,
  parseNotesRepoId,
  type NotesRepoId,
} from "../forge/native/notes-repo-id";
import type { RepoCoordinatesOf } from "../forge/repo-coordinates";
import type { CommitResult } from "../forge/storage-adapter";
import type {
  LoginMethod,
  NotesRepoIdLogin,
} from "../forge/storage-provider";
import type { Session } from "../session/session";
import type {
  LoginDependencies,
  LoginError,
  LoginResult,
  LoginStep,
} from "./login";
import {
  initializeMessageFor,
  mapInspectError,
  readRepoConfig,
} from "./login-support";

export type CreateNotesRepoResult =
  | (Extract<LoginResult, { kind: "loggedIn" }> & {
      readonly head: string;
      readonly notesRepoId: NotesRepoId;
    })
  | { readonly kind: "failed"; readonly error: LoginError };

function failed(error: LoginError): { kind: "failed"; error: LoginError } {
  return { kind: "failed", error };
}

function notesRepoIdLoginOf(deps: LoginDependencies): NotesRepoIdLogin {
  const method = deps.loginMethodOf("native");
  if (method?.kind !== "notes-repo-id") {
    throw new Error("Native storage has no notes repo ID login");
  }
  return method;
}

async function authTokenOf(keyring: Keyring): Promise<string> {
  if (keyring.authKey === null) {
    throw new Error("A freshly derived keyring always has an auth key");
  }
  return deriveAuthToken(keyring.authKey);
}

export async function createNotesRepo(
  input: { readonly provider: "native"; readonly passphrase: string },
  deps: LoginDependencies,
  onStep?: (step: LoginStep) => void,
): Promise<CreateNotesRepoResult> {
  const notesRepoId = generateNotesRepoId(deps.random ?? secureRandom);
  const coordinates: RepoCoordinatesOf<"native"> = {
    provider: input.provider,
    notesRepoId,
  };

  onStep?.("derivingKeys");
  const { configText, keyring } = await createRepoConfig(input.passphrase, {
    argon2id: deps.argon2id,
    random: deps.random,
    now: deps.now,
  });
  const accessToken = await authTokenOf(keyring);
  const adapter = deps.createAdapter(coordinates, { accessToken });

  onStep?.("initializing");
  const message = await initializeMessageFor(keyring, deps);
  let result: CommitResult;
  try {
    result = await adapter.initialize(configText, message);
  } catch (error) {
    return failed(mapInspectError(error));
  }
  if (result.kind === "stale") return failed({ kind: "initializationRaced" });

  return {
    kind: "loggedIn",
    session: { repoUrl: null, coordinates, accessToken, keyring },
    adapter,
    head: result.head,
    notesRepoId,
  };
}

export async function openNotesRepo(
  input: {
    readonly provider: "native";
    readonly notesRepoId: string;
    readonly passphrase: string;
  },
  deps: LoginDependencies,
  onStep?: (step: LoginStep) => void,
): Promise<LoginResult> {
  const notesRepoId = parseNotesRepoId(input.notesRepoId);
  if (notesRepoId === null) return failed({ kind: "unknownNotesRepo" });

  onStep?.("checkingRepository");
  let publicParameters: string | null;
  try {
    publicParameters =
      await notesRepoIdLoginOf(deps).readPublicParameters(notesRepoId);
  } catch (error) {
    return failed(mapInspectError(error));
  }
  if (publicParameters === null) return failed({ kind: "unknownNotesRepo" });

  const reading = readRepoConfig(publicParameters);
  if (reading.kind === "error") return failed(reading.error);

  onStep?.("derivingKeys");
  const keyring = await deriveKeyring(
    input.passphrase,
    reading.config.kdf,
    deps.argon2id,
  );
  if (!(await verifyKeyCheck(keyring, reading.config))) {
    return failed({ kind: "wrongPassphrase" });
  }

  const coordinates: RepoCoordinatesOf<"native"> = {
    provider: input.provider,
    notesRepoId,
  };
  const accessToken = await authTokenOf(keyring);
  const adapter = deps.createAdapter(coordinates, { accessToken });
  let head: string;
  try {
    head = await adapter.getHead();
  } catch (error) {
    if (isStorageError(error, "Unauthorized")) {
      return failed({ kind: "wrongPassphrase" });
    }
    if (isStorageError(error, "NotFound")) {
      return failed({ kind: "unknownNotesRepo" });
    }
    return failed(mapInspectError(error));
  }

  return {
    kind: "loggedIn",
    session: { repoUrl: null, coordinates, accessToken, keyring },
    adapter,
    head,
  };
}

/**
 * Whether the notes repo's public parameters no longer match the keyring, as
 * after a passphrase change on another device. Anything that is not a clear
 * mismatch counts as unchanged, leaving the caller's own error handling.
 */
export async function checkKeyChange(
  login: NotesRepoIdLogin,
  coordinates: RepoCoordinatesOf<"native">,
  keyring: Keyring,
): Promise<"changed" | "unchanged"> {
  let publicParameters: string | null;
  try {
    publicParameters = await login.readPublicParameters(
      coordinates.notesRepoId,
    );
  } catch {
    return "unchanged";
  }
  if (publicParameters === null) return "unchanged";
  const reading = readRepoConfig(publicParameters);
  if (reading.kind === "error") return "unchanged";
  return (await verifyKeyCheck(keyring, reading.config))
    ? "unchanged"
    : "changed";
}

/**
 * How a running session confirms that an `Unauthorized` failure means the
 * passphrase was changed elsewhere. Undefined unless the session's
 * credentials derive from the passphrase.
 */
export function keyChangeConfirmation(
  session: Session,
  loginMethod: LoginMethod | undefined,
): (() => Promise<boolean>) | undefined {
  const { coordinates, keyring } = session;
  if (
    coordinates.provider !== "native" ||
    loginMethod?.kind !== "notes-repo-id"
  ) {
    return undefined;
  }
  return async () =>
    (await checkKeyChange(loginMethod, coordinates, keyring)) === "changed";
}

/**
 * The session to continue with after this device changed the passphrase:
 * the new keyring, and for credentials derived from the passphrase the new
 * auth token.
 */
export async function sessionAfterPassphraseChange(
  session: Session,
  keyring: Keyring,
  loginMethod: LoginMethod | undefined,
): Promise<Session> {
  if (loginMethod?.kind !== "notes-repo-id") return { ...session, keyring };
  return { ...session, keyring, accessToken: await authTokenOf(keyring) };
}
