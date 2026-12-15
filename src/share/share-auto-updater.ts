import type { Clock } from "../sync/clock";
import type { SyncEngine, SyncEngineState } from "../sync/sync-engine";
import { findWorkingNode } from "../sync/working-tree";
import { notePathEquals } from "../changes/change";
import { findNode } from "../tree/note-tree";
import type { ShareEntry } from "./share-index";
import type { ShareError, ShareService } from "./share-service";

/** The shortest time between two automatic updates of one share. */
export const AUTO_UPDATE_MIN_INTERVAL_MS = 15_000;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 600_000;

export interface ShareAutoUpdateFailure {
  readonly error: ShareError;
  /** False when nothing more is tried until the note changes again. */
  readonly retrying: boolean;
}

export interface ShareAutoUpdaterState {
  readonly updatingId: string | null;
  /** The shares that lag behind their note because the last update failed. */
  readonly failures: ReadonlyMap<string, ShareAutoUpdateFailure>;
}

export interface ShareAutoUpdater {
  getState(): ShareAutoUpdaterState;
  subscribe(run: (state: ShareAutoUpdaterState) => void): () => void;
  dispose(): void;
}

export interface ShareAutoUpdaterDeps {
  readonly engine: Pick<SyncEngine, "getState" | "subscribe">;
  readonly shareService: Pick<ShareService, "publishSavedVersion">;
  readonly clock: Clock;
}

interface Attempt {
  /** The saved version that was tried, see `unpublishedVersionOf`. */
  readonly version: string;
  /** Null when the same version isn't tried again. */
  readonly retryAt: number | null;
  readonly failures: number;
}

function isTransient(error: ShareError): boolean {
  switch (error.kind) {
    case "network":
    case "server":
    case "rateLimited":
    case "serviceLimitReached":
    case "notSaved":
      return true;
    default:
      return false;
  }
}

/**
 * Identifies the saved version of the share's note when the share doesn't
 * show it yet; null when the share is up to date or can't be updated now.
 */
function unpublishedVersionOf(
  state: SyncEngineState,
  entry: ShareEntry,
): string | null {
  const { synced, workingTree } = state;
  if (
    !entry.autoUpdate ||
    entry.note.state !== "active" ||
    synced === null ||
    workingTree === null
  ) {
    return null;
  }
  const { path } = entry.note;
  const working = findWorkingNode(workingTree, path);
  if (working?.kind !== "note" || working.syncedPath === null) return null;
  if (state.conflicts.some((c) => notePathEquals(c.path, path))) return null;
  const saved = findNode(synced.tree, working.syncedPath);
  if (saved?.kind !== "note" || saved.blobSha === entry.source?.blobSha) {
    return null;
  }
  return saved.blobSha;
}

/**
 * Republishes every share with automatic updates on whenever a newer version
 * of its note is saved, by this device or another one.
 */
export function createShareAutoUpdater(
  deps: ShareAutoUpdaterDeps,
): ShareAutoUpdater {
  const { engine, shareService, clock } = deps;
  const listeners = new Set<(state: ShareAutoUpdaterState) => void>();
  const attempts = new Map<string, Attempt>();
  const finishedAt = new Map<string, number>();
  let state: ShareAutoUpdaterState = { updatingId: null, failures: new Map() };
  let running = false;
  let disposed = false;
  let timer: unknown = null;

  function setState(next: ShareAutoUpdaterState): void {
    state = next;
    for (const listener of [...listeners]) listener(state);
  }

  function setFailure(
    id: string,
    failure: ShareAutoUpdateFailure | null,
  ): void {
    if (failure === null && !state.failures.has(id)) return;
    const failures = new Map(state.failures);
    if (failure === null) failures.delete(id);
    else failures.set(id, failure);
    setState({ ...state, failures });
  }

  function forget(id: string): void {
    attempts.delete(id);
    setFailure(id, null);
  }

  /** The next share to update, or when to look again. */
  function next():
    | { readonly kind: "ready"; readonly id: string; readonly version: string }
    | { readonly kind: "wait"; readonly until: number | null } {
    const engineState = engine.getState();
    const { shares, synced } = engineState;
    const idle =
      shares === null ||
      synced === null ||
      !synced.shares.writable ||
      engineState.stopped !== null ||
      engineState.suspended;
    const now = clock.now();
    let until: number | null = null;
    const later = (at: number): void => {
      until = until === null ? at : Math.min(until, at);
    };
    let ready: { id: string; version: string } | null = null;
    const pending = new Set<string>();

    if (!idle) {
      for (const entry of shares.entries.values()) {
        const version = unpublishedVersionOf(engineState, entry);
        if (version === null) continue;
        pending.add(entry.id);
        if (ready !== null || !engineState.online) continue;
        const attempt = attempts.get(entry.id);
        if (attempt?.version === version) {
          if (attempt.retryAt === null) continue;
          if (now < attempt.retryAt) {
            later(attempt.retryAt);
            continue;
          }
        }
        const finished = finishedAt.get(entry.id);
        if (
          finished !== undefined &&
          now < finished + AUTO_UPDATE_MIN_INTERVAL_MS
        ) {
          later(finished + AUTO_UPDATE_MIN_INTERVAL_MS);
          continue;
        }
        ready = { id: entry.id, version };
      }
      for (const id of [...attempts.keys()]) {
        if (!pending.has(id)) forget(id);
      }
    }
    return ready === null
      ? { kind: "wait", until }
      : { kind: "ready", ...ready };
  }

  function record(
    id: string,
    version: string,
    result: Awaited<ReturnType<ShareService["publishSavedVersion"]>>,
  ): void {
    const now = clock.now();
    finishedAt.set(id, now);
    if (result.ok) {
      attempts.set(id, { version, retryAt: null, failures: 0 });
      setFailure(id, null);
      return;
    }
    const { error } = result;
    const previous = attempts.get(id);
    const failures =
      (previous?.version === version ? previous.failures : 0) + 1;
    const retrying = isTransient(error);
    const backoff = Math.min(RETRY_BASE_MS * 2 ** (failures - 1), RETRY_MAX_MS);
    const delay =
      error.kind === "rateLimited" || error.kind === "serviceLimitReached"
        ? Math.max(error.retryAfterMs, RETRY_BASE_MS)
        : backoff;
    attempts.set(id, {
      version,
      retryAt: retrying ? now + delay : null,
      failures,
    });
    setFailure(id, error.kind === "notSaved" ? null : { error, retrying });
  }

  function wakeAt(until: number | null): void {
    if (timer !== null) clock.clearTimeout(timer);
    timer = null;
    if (until === null) return;
    timer = clock.setTimeout(
      () => {
        timer = null;
        void run();
      },
      Math.max(0, until - clock.now()),
    );
  }

  async function run(): Promise<void> {
    if (running || disposed) return;
    running = true;
    try {
      for (;;) {
        const step = next();
        if (step.kind === "wait") {
          wakeAt(step.until);
          return;
        }
        setState({ ...state, updatingId: step.id });
        const result = await shareService.publishSavedVersion(step.id);
        if (disposed) return;
        setState({ ...state, updatingId: null });
        record(step.id, step.version, result);
      }
    } finally {
      running = false;
    }
  }

  const unsubscribe = engine.subscribe(() => void run());
  void run();

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      disposed = true;
      unsubscribe();
      if (timer !== null) clock.clearTimeout(timer);
      timer = null;
      listeners.clear();
    },
  };
}
