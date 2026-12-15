import {
  encodeChangePassphraseMessage,
  type DeviceStamp,
} from "../changes/encode-change-set";
import type { Argon2idFunction } from "../crypto/argon2";
import { deriveAuthToken } from "../crypto/auth-token";
import {
  createRepoConfig,
  deriveKeyring,
  verifyKeyCheck,
  type Keyring,
} from "../crypto/keyring";
import type { RandomSource } from "../crypto/random";
import {
  findConfigEntry,
  parseRepoConfig,
  serializeRepoConfig,
} from "../crypto/repo-config";
import { isStorageError } from "../forge/errors";
import type {
  AtomicCommitSupport,
  CommitFileChange,
  CommitRequest,
  CommitResult,
  StorageAdapter,
} from "../forge/storage-adapter";
import { REPLACE_HISTORY_COST } from "../forge/storage-adapter";
import { gitBlobShaOfBytes } from "../forge/git-blob-sha";
import { IMAGES_DIR } from "../format/v1";
import type { Clock } from "../sync/clock";
import type { RateBudget } from "../sync/rate-budget";
import {
  mapStorageError,
  type SyncEngine,
  type SyncError,
} from "../sync/sync-engine";
import { planRekey, RekeyPlanError, type RekeySummary } from "./plan-rekey";
import { expectedTree, sameTree } from "./expected-tree";
import { readBlobBytes, readBlobs } from "./read-blobs";
import { verifyRekey } from "./verify-rekey";

/** Longer rate-budget waits fail the change instead of stalling it. */
export const MAX_BUDGET_WAIT_MS = 120_000;

export interface PassphraseChangeDeps {
  readonly adapter: StorageAdapter;
  readonly engine: Pick<
    SyncEngine,
    "flush" | "getState" | "suspend" | "resume" | "refresh"
  >;
  readonly rateBudget: RateBudget;
  readonly clock: Clock;
  readonly argon2id?: Argon2idFunction;
  readonly random?: RandomSource;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly deviceName?: () => string;
}

export type PassphraseChangeStep =
  | { readonly kind: "saving" }
  | { readonly kind: "checkingPassphrase" }
  | { readonly kind: "derivingKeys" }
  | { readonly kind: "reading"; readonly done: number; readonly total: number }
  | {
      readonly kind: "encrypting";
      readonly done: number;
      readonly total: number;
    }
  | { readonly kind: "verifying" }
  | { readonly kind: "waitingForBudget"; readonly until: number }
  | { readonly kind: "uploading" }
  | { readonly kind: "confirming" }
  | { readonly kind: "removingHistory" };

export type PassphraseChangeFailure =
  | {
      readonly kind:
        | "emptyPassphrase"
        | "samePassphrase"
        | "unavailable"
        | "conflicts"
        | "wrongPassphrase"
        /** The notes changed on another device; nothing was changed. */
        | "changedElsewhere"
        | "undecryptableNote"
        | "invalidName"
        | "verificationFailed"
        /** The commit may still have landed; the key guard covers both cases. */
        | "outcomeUnknown";
    }
  | { readonly kind: "unsaved"; readonly count: number }
  | { readonly kind: "needsSetup"; readonly canConfigure: boolean }
  | { readonly kind: "rateBudget"; readonly retryAt: number }
  | { readonly kind: "storage"; readonly error: SyncError };

export interface PreparedPassphraseChange {
  readonly summary: RekeySummary;
  readonly parent: string;
  readonly changes: readonly CommitFileChange[];
  readonly keyring: Keyring;
  /** The new public parameters, also among `changes`. */
  readonly newConfigText: string;
  /** Blob SHA of every file main must hold once the change landed. */
  readonly expected: ReadonlyMap<string, string>;
  /** Replace main's history with the change's commit once it landed. */
  readonly removeHistory: boolean;
}

export interface PassphraseChangeInput {
  readonly currentPassphrase: string;
  readonly newPassphrase: string;
  readonly removeHistory?: boolean;
}

export type PrepareResult =
  | { readonly ok: true; readonly prepared: PreparedPassphraseChange }
  | { readonly ok: false; readonly failure: PassphraseChangeFailure };

/**
 * `mismatch`: the commit landed, so the repo is on the new key, but main does
 * not hold exactly the verified files. `unchecked`: main could not be read
 * back to compare.
 */
export type LandedCheck = "matched" | "mismatch" | "unchecked";

/** `kept`: removing the history was not asked for. */
export type HistoryOutcome = "kept" | "removed" | "notRemoved";

export type CommitPassphraseChangeResult =
  | {
      readonly ok: true;
      readonly keyring: Keyring;
      readonly check: LandedCheck;
      readonly history: HistoryOutcome;
    }
  | {
      readonly ok: false;
      readonly failure: PassphraseChangeFailure;
      /**
       * The engine stays suspended: the change may still land, so nothing
       * may be written with the old key until `settle` tells.
       */
      readonly unsettled?: boolean;
    };

class ChangeFailed extends Error {
  constructor(readonly failure: PassphraseChangeFailure) {
    super(`Passphrase change failed: ${failure.kind}`);
  }
}

function fail(failure: PassphraseChangeFailure): never {
  throw new ChangeFailed(failure);
}

function toFailure(error: unknown): PassphraseChangeFailure {
  if (error instanceof ChangeFailed) return error.failure;
  if (error instanceof RekeyPlanError) {
    return {
      kind: error.kind === "invalidName" ? "invalidName" : "undecryptableNote",
    };
  }
  if (isStorageError(error)) {
    return { kind: "storage", error: mapStorageError(error) };
  }
  console.error(
    "Passphrase change failed",
    error instanceof Error ? error.name : typeof error,
  );
  return { kind: "storage", error: { kind: "server" } };
}

function sleepFor(deps: PassphraseChangeDeps): (ms: number) => Promise<void> {
  return (
    deps.sleep ??
    ((ms) => new Promise((resolve) => deps.clock.setTimeout(resolve, ms)))
  );
}

function abort(deps: PassphraseChangeDeps): void {
  deps.engine.resume();
  void deps.engine.refresh().catch(() => {});
}

/** Leaves the engine running again after a prepared change is not committed. */
function cancelPassphraseChange(deps: PassphraseChangeDeps): void {
  abort(deps);
}

async function suspendEngine(deps: PassphraseChangeDeps): Promise<void> {
  const { engine } = deps;
  const initial = engine.getState();
  if (initial.stopped !== null || initial.synced === null) {
    fail({ kind: "unavailable" });
  }
  if (initial.conflicts.length > 0) fail({ kind: "conflicts" });
  const flushed = await engine.flush();
  if (flushed.kind === "unsaved") {
    fail({ kind: "unsaved", count: flushed.count });
  }
  if (engine.suspend()) return;
  const state = engine.getState();
  if (state.conflicts.length > 0) fail({ kind: "conflicts" });
  if (state.syncStates.unsavedCount > 0) {
    fail({ kind: "unsaved", count: state.syncStates.unsavedCount });
  }
  fail({ kind: "unavailable" });
}

/**
 * Saves everything, suspends the engine and builds the re-encrypted tree in
 * memory. On success the engine stays suspended until the change is
 * committed or cancelled; on failure it is running again.
 */
export async function preparePassphraseChange(
  deps: PassphraseChangeDeps,
  input: PassphraseChangeInput,
  onStep: (step: PassphraseChangeStep) => void = () => {},
): Promise<PrepareResult> {
  if (input.newPassphrase.trim() === "") {
    return { ok: false, failure: { kind: "emptyPassphrase" } };
  }
  if (
    input.newPassphrase.normalize("NFC") ===
    input.currentPassphrase.normalize("NFC")
  ) {
    return { ok: false, failure: { kind: "samePassphrase" } };
  }

  onStep({ kind: "saving" });
  try {
    await suspendEngine(deps);
  } catch (error) {
    return { ok: false, failure: toFailure(error) };
  }

  try {
    return { ok: true, prepared: await buildChange(deps, input, onStep) };
  } catch (error) {
    abort(deps);
    return { ok: false, failure: toFailure(error) };
  }
}

async function buildChange(
  deps: PassphraseChangeDeps,
  input: PassphraseChangeInput,
  onStep: (step: PassphraseChangeStep) => void,
): Promise<PreparedPassphraseChange> {
  const { adapter, engine } = deps;

  const { atomicCommits } = adapter.capabilities;
  if (atomicCommits.kind === "afterSetup") {
    const support = await atomicCommits.support();
    if (support.kind === "needsSetup") {
      fail({ kind: "needsSetup", canConfigure: support.canConfigure });
    }
  }

  const head = await adapter.getHead();
  if (head !== engine.getState().synced?.head)
    fail({ kind: "changedElsewhere" });
  const listing = await adapter.listTree(head);
  const configEntry = findConfigEntry(listing);
  if (configEntry === undefined) fail({ kind: "unavailable" });
  const current = parseRepoConfig(await adapter.readBlob(configEntry.sha));
  if (current.kind !== "valid") fail({ kind: "unavailable" });

  onStep({ kind: "checkingPassphrase" });
  const oldKeyring = await deriveKeyring(
    input.currentPassphrase,
    current.config.kdf,
    deps.argon2id,
  );
  if (!(await verifyKeyCheck(oldKeyring, current.config))) {
    fail({ kind: "wrongPassphrase" });
  }

  onStep({ kind: "derivingKeys" });
  const created = await createRepoConfig(input.newPassphrase, {
    argon2id: deps.argon2id,
    random: deps.random,
  });
  const newConfigText = serializeRepoConfig({
    ...created.config,
    createdAt: current.config.createdAt,
    ...(current.config.settings !== undefined
      ? { settings: current.config.settings }
      : {}),
  });
  const newKeyring = created.keyring;

  const blobs = listing.filter((entry) => entry.type === "blob");
  const isImageFile = (path: string) => path.startsWith(`${IMAGES_DIR}/`);
  const textShas = new Set(
    blobs.filter((entry) => !isImageFile(entry.path)).map((entry) => entry.sha),
  );
  const imageShas = new Set(
    blobs.filter((entry) => isImageFile(entry.path)).map((entry) => entry.sha),
  );
  const readTotal = textShas.size + imageShas.size;
  const contents = await readBlobs(adapter, textShas, {
    sleep: sleepFor(deps),
    onProgress: (done) => onStep({ kind: "reading", done, total: readTotal }),
  });
  const imageContents = await readBlobBytes(adapter, imageShas, {
    sleep: sleepFor(deps),
    onProgress: (done) =>
      onStep({ kind: "reading", done: textShas.size + done, total: readTotal }),
  });

  const plan = await planRekey({
    listing,
    contents,
    imageContents,
    oldKeyring,
    newKeyring,
    newConfigText,
    random: deps.random,
    onProgress: (done, total) => onStep({ kind: "encrypting", done, total }),
  });

  onStep({ kind: "verifying" });
  const verification = await verifyRekey({
    listing,
    contents,
    imageContents,
    changes: plan.changes,
    oldKeyring,
    newKeyring,
    newConfigText,
  });
  if (!verification.ok) {
    console.error("Passphrase change check failed", verification.failure);
    fail({ kind: "verificationFailed" });
  }

  return {
    summary: plan.summary,
    parent: head,
    changes: plan.changes,
    keyring: newKeyring,
    newConfigText,
    expected: await expectedTree(listing, plan.changes),
    removeHistory:
      input.removeHistory === true &&
      adapter.capabilities.historyRemoval.supported,
  };
}

async function waitForBudget(
  deps: PassphraseChangeDeps,
  cost: number,
  onStep: (step: PassphraseChangeStep) => void,
): Promise<void> {
  const availableAt = deps.rateBudget.availableAt(cost);
  const wait = availableAt - deps.clock.now();
  if (wait <= 0) return;
  if (wait > MAX_BUDGET_WAIT_MS)
    fail({ kind: "rateBudget", retryAt: availableAt });
  onStep({ kind: "waitingForBudget", until: availableAt });
  await sleepFor(deps)(wait);
  const retryAt = deps.rateBudget.availableAt(cost);
  if (retryAt > deps.clock.now()) fail({ kind: "rateBudget", retryAt });
}

type Outcome =
  | { readonly kind: "landed"; readonly head: string }
  | { readonly kind: "notLanded" }
  | { readonly kind: "unchanged" }
  | { readonly kind: "unknown" };

// The change landed exactly when main now holds a config that the new
// keyring verifies.
async function readOutcome(
  deps: PassphraseChangeDeps,
  prepared: PreparedPassphraseChange,
): Promise<Outcome> {
  try {
    const head = await deps.adapter.getHead();
    if (head === prepared.parent) return { kind: "unchanged" };
    const listing = await deps.adapter.listTree(head);
    const entry = findConfigEntry(listing);
    if (entry === undefined) return { kind: "notLanded" };
    const parsed = parseRepoConfig(await deps.adapter.readBlob(entry.sha));
    return parsed.kind === "valid" &&
      (await verifyKeyCheck(prepared.keyring, parsed.config))
      ? { kind: "landed", head }
      : { kind: "notLanded" };
  } catch {
    return { kind: "unknown" };
  }
}

async function checkLanded(
  deps: PassphraseChangeDeps,
  prepared: PreparedPassphraseChange,
  head: string,
): Promise<LandedCheck> {
  let listing;
  try {
    listing = await deps.adapter.listTree(head);
  } catch {
    return "unchecked";
  }
  if (sameTree(prepared.expected, listing)) return "matched";
  console.error("Passphrase change landed with unexpected files");
  return "mismatch";
}

// Runs only once the change landed, so a failure here leaves the passphrase
// changed with the old history in place.
function deviceStamp(
  deps: PassphraseChangeDeps,
  prepared: PreparedPassphraseChange,
): DeviceStamp | null {
  return deps.deviceName === undefined
    ? null
    : {
        name: deps.deviceName(),
        contentKey: prepared.keyring.contentKey,
        random: deps.random,
      };
}

async function replaceHistory(
  deps: PassphraseChangeDeps,
  prepared: PreparedPassphraseChange,
  head: string,
  onStep: (step: PassphraseChangeStep) => void,
): Promise<{ readonly history: HistoryOutcome; readonly head: string }> {
  const { historyRemoval } = deps.adapter.capabilities;
  try {
    if (!historyRemoval.supported) fail({ kind: "unavailable" });
    await waitForBudget(deps, REPLACE_HISTORY_COST, onStep);
    onStep({ kind: "removingHistory" });
    const result = await historyRemoval.replaceHistory({
      head,
      message: await encodeChangePassphraseMessage(deviceStamp(deps, prepared)),
    });
    if (result.kind === "ok") return { history: "removed", head: result.head };
    console.error("Removing the old history failed: main moved on");
  } catch (error) {
    console.error("Removing the old history failed", toFailure(error).kind);
  }
  return { history: "notRemoved", head };
}

async function landed(
  deps: PassphraseChangeDeps,
  prepared: PreparedPassphraseChange,
  head: string,
  onStep: (step: PassphraseChangeStep) => void,
): Promise<CommitPassphraseChangeResult> {
  const final = prepared.removeHistory
    ? await replaceHistory(deps, prepared, head, onStep)
    : { history: "kept" as const, head };
  return {
    ok: true,
    keyring: prepared.keyring,
    check: await checkLanded(deps, prepared, final.head),
    history: final.history,
  };
}

async function credentialsOf(
  prepared: PreparedPassphraseChange,
): Promise<NonNullable<CommitRequest["credentials"]>> {
  const { authKey } = prepared.keyring;
  if (authKey === null) {
    throw new Error("A freshly derived keyring always has an auth key");
  }
  return {
    publicParameters: prepared.newConfigText,
    authToken: await deriveAuthToken(authKey),
  };
}

const UNSETTLED: CommitPassphraseChangeResult = {
  ok: false,
  failure: { kind: "outcomeUnknown" },
  unsettled: true,
};

// Uploads each image file as its own paced request, so the commit itself
// only refers to blobs and never bursts past the write budget.
async function uploadBlobs(
  deps: PassphraseChangeDeps,
  changes: readonly CommitFileChange[],
  onStep: (step: PassphraseChangeStep) => void,
): Promise<readonly CommitFileChange[]> {
  const { blobPreUpload } = deps.adapter.capabilities;
  if (!blobPreUpload.supported) return changes;
  onStep({ kind: "uploading" });
  const uploaded: CommitFileChange[] = [];
  for (const change of changes) {
    if (change.kind !== "upsert-bytes") {
      uploaded.push(change);
      continue;
    }
    await waitForBudget(deps, 1, onStep);
    const sha = await blobPreUpload.createBlob(change.bytes);
    if (sha !== (await gitBlobShaOfBytes(change.bytes))) {
      fail({ kind: "verificationFailed" });
    }
    uploaded.push({ kind: "upsert-blob", path: change.path, blobSha: sha });
  }
  return uploaded;
}

/**
 * Commits a prepared change as one atomic commit. On success the old
 * engine must not be used again; on a failure that left main as it was it
 * is running again, and on an unsettled outcome it stays suspended.
 */
export async function commitPassphraseChange(
  deps: PassphraseChangeDeps,
  prepared: PreparedPassphraseChange,
  onStep: (step: PassphraseChangeStep) => void = () => {},
): Promise<CommitPassphraseChangeResult> {
  const { adapter } = deps;
  let changes = prepared.changes;
  try {
    changes = await uploadBlobs(deps, prepared.changes, onStep);
    await waitForBudget(
      deps,
      adapter.commitCost(changes, { atomic: true }),
      onStep,
    );
  } catch (error) {
    abort(deps);
    return { ok: false, failure: toFailure(error) };
  }

  onStep({ kind: "uploading" });
  let result: CommitResult | null = null;
  let error: unknown = null;
  try {
    result = await adapter.commit({
      parent: prepared.parent,
      changes,
      message: await encodeChangePassphraseMessage(deviceStamp(deps, prepared)),
      atomic: true,
      credentials: await credentialsOf(prepared),
    });
  } catch (caught) {
    error = caught;
  }
  if (result?.kind === "ok") {
    return landed(deps, prepared, result.head, onStep);
  }

  const untouched = isStorageError(error) && error.mainUnchanged;
  if (!untouched) {
    // Some failures still mean the commit landed, e.g. a GitLab merge that
    // went through with an extra commit, or a lost response.
    onStep({ kind: "confirming" });
    const outcome = await readOutcome(deps, prepared);
    if (outcome.kind === "landed") {
      return landed(deps, prepared, outcome.head, onStep);
    }
    if (
      outcome.kind !== "notLanded" &&
      (isStorageError(error, "Network") || !isStorageError(error)) &&
      result === null
    ) {
      return UNSETTLED;
    }
  }

  abort(deps);
  if (result?.kind === "stale") {
    return { ok: false, failure: { kind: "changedElsewhere" } };
  }
  if (isStorageError(error, "Forbidden")) {
    const { atomicCommits } = adapter.capabilities;
    const support =
      atomicCommits.kind === "afterSetup"
        ? await atomicCommits.support().catch(() => null)
        : null;
    if (support?.kind === "needsSetup") {
      return {
        ok: false,
        failure: { kind: "needsSetup", canConfigure: support.canConfigure },
      };
    }
  }
  return { ok: false, failure: toFailure(error) };
}

/**
 * Looks again whether an unsettled change landed. Resumes the engine once
 * it is known not to have.
 */
export async function settlePassphraseChange(
  deps: PassphraseChangeDeps,
  prepared: PreparedPassphraseChange,
  onStep: (step: PassphraseChangeStep) => void = () => {},
): Promise<CommitPassphraseChangeResult> {
  const outcome = await readOutcome(deps, prepared);
  if (outcome.kind === "landed") {
    return landed(deps, prepared, outcome.head, onStep);
  }
  if (outcome.kind === "notLanded") {
    abort(deps);
    return { ok: false, failure: { kind: "changedElsewhere" } };
  }
  return UNSETTLED;
}

export interface PassphraseChange {
  /** Whether the forge can replace main's history after the change. */
  readonly canRemoveHistory: boolean;
  prepare(
    input: PassphraseChangeInput,
    onStep: (step: PassphraseChangeStep) => void,
  ): Promise<PrepareResult>;
  commit(
    prepared: PreparedPassphraseChange,
    onStep: (step: PassphraseChangeStep) => void,
  ): Promise<CommitPassphraseChangeResult>;
  settle(prepared: PreparedPassphraseChange): Promise<CommitPassphraseChangeResult>;
  cancel(): void;
  enableAtomicCommits(): Promise<AtomicCommitSupport>;
}

export function createPassphraseChange(
  deps: PassphraseChangeDeps,
): PassphraseChange {
  return {
    canRemoveHistory: deps.adapter.capabilities.historyRemoval.supported,
    prepare: (input, onStep) => preparePassphraseChange(deps, input, onStep),
    commit: (prepared, onStep) =>
      commitPassphraseChange(deps, prepared, onStep),
    settle: (prepared) => settlePassphraseChange(deps, prepared),
    cancel: () => cancelPassphraseChange(deps),
    enableAtomicCommits: async () => {
      const { atomicCommits } = deps.adapter.capabilities;
      return atomicCommits.kind === "afterSetup"
        ? await atomicCommits.enable()
        : { kind: "available" };
    },
  };
}
