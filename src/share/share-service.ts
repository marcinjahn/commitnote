import { notePathEquals, type NotePath } from "../changes/change";
import type { Argon2idFunction } from "../crypto/argon2";
import { secureRandom, type RandomSource } from "../crypto/random";
import type { ImagePayload } from "../crypto/image-cipher";
import { isStorageError } from "../forge/errors";
import type { SharingCapability } from "../forge/provider-capabilities";
import type { ShareHost } from "../forge/share-host";
import type { ImageId } from "../images/image-id";
import { parseImageReferences } from "../images/image-reference";
import type { ImagePipelineResult } from "../images/pipeline/image-pipeline";
import type { NoteHistory, NoteVersion } from "../history/note-history";
import type { Clock } from "../sync/clock";
import type { RateBudget } from "../sync/rate-budget";
import type {
  SyncEngine,
  SyncEngineState,
  SyncError,
} from "../sync/sync-engine";
import { findWorkingNode } from "../sync/working-tree";
import { findNode } from "../tree/note-tree";
import { SHARE_MAX_IMAGES, sealShare, ShareOpenError } from "./share-envelope";
import { formatShareLink } from "./share-link";
import { normalizeShareLabel } from "./share-label";
import {
  newShareId,
  sharesWithin,
  type ShareEntry,
} from "./share-index";

export type ShareError =
  | {
      readonly kind:
        | "permissionMissing"
        | "network"
        | "server"
        | "unauthorized"
        | "notSaved"
        | "tooLarge"
        | "tooManyImages"
        | "sharesUnavailable"
        | "shareMissing"
        | "labelTooLong"
        | "shareGone";
    }
  | {
      readonly kind: "rateLimited" | "serviceLimitReached";
      readonly retryAfterMs: number;
    };

export type CreateShareResult =
  | {
      readonly ok: true;
      readonly link: string;
      readonly password: string | null;
      readonly entry: ShareEntry;
    }
  | { readonly ok: false; readonly error: ShareError };

export type RevokeShareResult =
  { readonly ok: true } | { readonly ok: false; readonly error: ShareError };

export type RevokeSharesResult =
  | { readonly ok: true; readonly revoked: number }
  | {
      readonly ok: false;
      readonly error: ShareError;
      readonly revoked: number;
    };

export type UpdateShareResult =
  | {
      readonly ok: true;
      readonly entry: ShareEntry;
      readonly unchanged: boolean;
    }
  | { readonly ok: false; readonly error: ShareError };

export type SetShareLabelResult =
  { readonly ok: true } | { readonly ok: false; readonly error: ShareError };

export type SetShareAutoUpdateResult = SetShareLabelResult;

export interface ShareService {
  /** An empty `password` means no password; an empty `label` means no label. */
  createShare(input: {
    readonly path: NotePath;
    readonly password: string;
    readonly label?: string;
    readonly autoUpdate?: boolean;
  }): Promise<CreateShareResult>;
  setShareLabel(id: string, rawLabel: string): SetShareLabelResult;
  setShareAutoUpdate(id: string, autoUpdate: boolean): SetShareAutoUpdateResult;
  /** Saves the note first, then publishes its current version. */
  updateShare(id: string): Promise<UpdateShareResult>;
  /** Publishes the last saved version of the note, leaving unsaved edits alone. */
  publishSavedVersion(id: string): Promise<UpdateShareResult>;
  revokeShare(id: string): Promise<RevokeShareResult>;
  /**
   * Revokes every share of the notes at or within `path`, one by one,
   * stopping at the first failure. Shares revoked before a failure stay
   * revoked.
   */
  revokeShares(path: NotePath): Promise<RevokeSharesResult>;
}

export interface ShareImages {
  read(imageId: ImageId): Promise<ImagePayload | null>;
  reencode(payload: ImagePayload): Promise<ImagePipelineResult>;
}

export interface ShareServiceDeps {
  readonly images: ShareImages;
  readonly engine: SyncEngine;
  readonly shareHost: ShareHost;
  readonly sharing: SharingCapability;
  readonly noteHistory: NoteHistory;
  readonly rateBudget: RateBudget;
  readonly clock: Clock;
  readonly argon2id: Argon2idFunction;
  readonly linkBase: string;
  readonly random?: RandomSource;
}

const NOT_SAVED: ShareError = { kind: "notSaved" };

export function shareErrorOf(
  error: unknown,
  operation: "create" | "update" | "delete",
): ShareError {
  if (!isStorageError(error)) {
    console.error(
      "Share failed",
      error instanceof Error ? error.name : typeof error,
    );
    return { kind: "server" };
  }
  switch (error.kind) {
    case "Forbidden":
      return { kind: "permissionMissing" };
    case "NotFound":
      if (operation === "create") return { kind: "permissionMissing" };
      return operation === "update"
        ? { kind: "shareMissing" }
        : { kind: "server" };
    case "RateLimited":
      return { kind: "rateLimited", retryAfterMs: error.retryAfterMs ?? 0 };
    case "ServiceLimitReached":
      return {
        kind: "serviceLimitReached",
        retryAfterMs: error.retryAfterMs ?? 0,
      };
    case "Network":
      return { kind: "network" };
    case "Unauthorized":
      return { kind: "unauthorized" };
    default:
      return { kind: "server" };
  }
}

function structureErrorOf(kind: string): ShareError {
  return kind === "sharesUnavailable" ? { kind } : NOT_SAVED;
}

export function createShareService(deps: ShareServiceDeps): ShareService {
  const {
    engine,
    shareHost,
    sharing,
    noteHistory,
    rateBudget,
    clock,
    argon2id,
  } = deps;
  const random = deps.random ?? secureRandom;
  const { images } = deps;

  async function collectImages(
    markdown: string,
    operation: "create" | "update",
  ): Promise<
    | {
        readonly ok: true;
        readonly images: { imageId: ImageId; payload: ImagePayload }[];
      }
    | { readonly ok: false; readonly error: ShareError }
  > {
    const tooMany = { ok: false, error: { kind: "tooManyImages" } } as const;
    const ids = [
      ...new Set(parseImageReferences(markdown).map((ref) => ref.imageId)),
    ];
    if (ids.length > Math.min(SHARE_MAX_IMAGES, sharing.maxImages)) {
      return tooMany;
    }
    const kept: { imageId: ImageId; payload: ImagePayload }[] = [];
    for (const imageId of ids) {
      let payload: ImagePayload | null;
      try {
        payload = await images.read(imageId);
      } catch (error) {
        return { ok: false, error: shareErrorOf(error, operation) };
      }
      if (payload === null) continue;
      let result: ImagePipelineResult;
      try {
        result = await images.reencode(payload);
      } catch (error) {
        console.error(
          "Share failed",
          error instanceof Error ? error.name : typeof error,
        );
        return { ok: false, error: { kind: "server" } };
      }
      if (result.ok) {
        kept.push({ imageId, payload: result.payload });
      } else if (
        result.rejection.kind !== "notImage" &&
        result.rejection.kind !== "unsupported"
      ) {
        return tooMany;
      }
    }
    return { ok: true, images: kept };
  }

  function rateLimitWait(): ShareError | null {
    const wait = rateBudget.availableAt(1) - clock.now();
    return wait > 0 ? { kind: "rateLimited", retryAfterMs: wait } : null;
  }

  function savedNoteOf(state: SyncEngineState, path: NotePath) {
    const { synced, workingTree } = state;
    if (synced === null || workingTree === null) return null;
    const working = findWorkingNode(workingTree, path);
    if (working?.kind !== "note" || working.syncedPath === null) return null;
    if (state.conflicts.some((c) => notePathEquals(c.path, path))) return null;
    return { synced, working };
  }

  function syncErrorOf(error: SyncError | null): ShareError {
    if (
      error?.kind === "rateLimited" ||
      error?.kind === "serviceLimitReached"
    ) {
      return { kind: error.kind, retryAfterMs: error.retryAfterMs };
    }
    if (error?.kind === "network" || error?.kind === "unauthorized") {
      return { kind: error.kind };
    }
    return { kind: "server" };
  }

  async function locateVersion(
    saved: NonNullable<ReturnType<typeof savedNoteOf>>,
    path: NotePath,
  ): Promise<
    | {
        readonly ok: true;
        readonly version: NoteVersion;
        readonly blobSha: string;
      }
    | { readonly ok: false; readonly error: ShareError }
  > {
    const { synced, working } = saved;
    const syncedPath = working.syncedPath ?? path;
    const node = findNode(synced.tree, syncedPath);
    if (node?.kind !== "note") return { ok: false, error: NOT_SAVED };

    const newest = await noteHistory.newestVersion(syncedPath, synced.head);
    if (newest.kind === "none") return { ok: false, error: NOT_SAVED };
    if (newest.kind === "failed") {
      return { ok: false, error: syncErrorOf(newest.error) };
    }
    return {
      ok: true,
      version: newest.version,
      blobSha: node.blobSha,
    };
  }

  async function readContent(
    version: NoteVersion,
  ): Promise<
    | { readonly ok: true; readonly content: string }
    | { readonly ok: false; readonly error: ShareError }
  > {
    const read = await noteHistory.readVersion(version);
    if (read.kind === "readable") return { ok: true, content: read.content };
    return {
      ok: false,
      error: syncErrorOf(read.kind === "failed" ? read.error : null),
    };
  }

  async function createShare(input: {
    readonly path: NotePath;
    readonly password: string;
    readonly label?: string;
    readonly autoUpdate?: boolean;
  }): Promise<CreateShareResult> {
    const { path, password } = input;
    const fail = (error: ShareError): CreateShareResult => ({
      ok: false,
      error,
    });

    const normalized = normalizeShareLabel(input.label ?? "");
    if (!normalized.ok) return fail({ kind: "labelTooLong" });
    const { label } = normalized;

    const initial = engine.getState();
    if (initial.synced !== null && !initial.synced.shares.writable) {
      return fail({ kind: "sharesUnavailable" });
    }
    if (savedNoteOf(initial, path) === null) return fail(NOT_SAVED);

    await engine.flush();

    const state = engine.getState();
    const saved = savedNoteOf(state, path);
    if (saved === null || state.syncStates.stateOf(path).kind !== "synced") {
      return fail(NOT_SAVED);
    }
    const { working } = saved;
    const located = await locateVersion(saved, path);
    if (!located.ok) return fail(located.error);
    const { version, blobSha } = located;
    const read = await readContent(version);
    if (!read.ok) return fail(read.error);
    const collected = await collectImages(read.content, "create");
    if (!collected.ok) return fail(collected.error);

    const sharedAt = new Date(clock.now()).toISOString();
    const sealed = await sealShare({
      name: working.name,
      markdown: read.content,
      sharedAt,
      updatedAt: null,
      password: password || undefined,
      images: collected.images,
      random,
      argon2id,
    });
    if (sealed.kind === "tooLarge") return fail({ kind: "tooLarge" });
    if (sealed.kind === "imageTooLarge") return fail({ kind: "tooManyImages" });

    const limited = rateLimitWait();
    if (limited !== null) return fail(limited);

    let locator;
    try {
      locator = await shareHost.create({
        envelope: sealed.envelope,
        images: sealed.images,
      });
    } catch (error) {
      return fail(shareErrorOf(error, "create"));
    }

    const entry: ShareEntry = {
      id: newShareId(random),
      locator,
      linkSecret: sealed.linkSecret,
      password: password || null,
      name: working.name,
      label,
      sharedAt,
      note: { state: "active", path },
      source: {
        commit: version.sha,
        storedPath: version.storedPath,
        blobSha,
      },
      updatedAt: null,
      autoUpdate: input.autoUpdate ?? false,
    };
    const added = engine.addShare(entry);
    if (!added.ok) {
      try {
        await shareHost.delete(locator);
      } catch {
        // The share stays hosted but unrecorded; nothing more can be done.
      }
      return fail(structureErrorOf(added.error.kind));
    }

    return {
      ok: true,
      link: formatShareLink(deps.linkBase, locator, sealed.linkSecret),
      password: entry.password,
      entry,
    };
  }

  function setShareLabel(id: string, rawLabel: string): SetShareLabelResult {
    const normalized = normalizeShareLabel(rawLabel);
    if (!normalized.ok) return { ok: false, error: { kind: "labelTooLong" } };

    const state = engine.getState();
    if (state.synced !== null && !state.synced.shares.writable) {
      return { ok: false, error: { kind: "sharesUnavailable" } };
    }
    if (!state.shares?.entries.has(id)) {
      return { ok: false, error: { kind: "shareGone" } };
    }
    const result = engine.setShareLabel(id, normalized.label);
    if (result.ok) return { ok: true };
    return {
      ok: false,
      error:
        result.error.kind === "sharesUnavailable"
          ? { kind: "sharesUnavailable" }
          : { kind: "shareGone" },
    };
  }

  function setShareAutoUpdate(
    id: string,
    autoUpdate: boolean,
  ): SetShareAutoUpdateResult {
    const state = engine.getState();
    if (state.synced !== null && !state.synced.shares.writable) {
      return { ok: false, error: { kind: "sharesUnavailable" } };
    }
    if (!state.shares?.entries.has(id)) {
      return { ok: false, error: { kind: "shareGone" } };
    }
    const result = engine.setShareAutoUpdate(id, autoUpdate);
    if (result.ok) return { ok: true };
    return {
      ok: false,
      error:
        result.error.kind === "sharesUnavailable"
          ? { kind: "sharesUnavailable" }
          : { kind: "shareGone" },
    };
  }

  function updateShare(id: string): Promise<UpdateShareResult> {
    return republish(id, "current");
  }

  function publishSavedVersion(id: string): Promise<UpdateShareResult> {
    return republish(id, "saved");
  }

  async function republish(
    id: string,
    version: "current" | "saved",
  ): Promise<UpdateShareResult> {
    const fail = (error: ShareError): UpdateShareResult => ({
      ok: false,
      error,
    });

    const initial = engine.getState();
    if (initial.synced !== null && !initial.synced.shares.writable) {
      return fail({ kind: "sharesUnavailable" });
    }
    const entry = initial.shares?.entries.get(id);
    if (entry === undefined || entry.note.state !== "active") {
      return fail(NOT_SAVED);
    }
    const path = entry.note.path;
    if (savedNoteOf(initial, path) === null) return fail(NOT_SAVED);

    if (version === "current") await engine.flush();

    const state = engine.getState();
    const saved = savedNoteOf(state, path);
    if (
      saved === null ||
      (version === "current" &&
        state.syncStates.stateOf(path).kind !== "synced")
    ) {
      return fail(NOT_SAVED);
    }
    const located = await locateVersion(saved, path);
    if (!located.ok) return fail(located.error);
    const { blobSha } = located;
    if (located.version.sha === entry.source?.commit) {
      return { ok: true, entry, unchanged: true };
    }
    const read = await readContent(located.version);
    if (!read.ok) return fail(read.error);
    const collected = await collectImages(read.content, "update");
    if (!collected.ok) return fail(collected.error);

    const name = saved.working.name;
    const updatedAt = new Date(clock.now()).toISOString();
    let sealed;
    try {
      sealed = await sealShare({
        name,
        markdown: read.content,
        sharedAt: entry.sharedAt,
        updatedAt,
        password: entry.password ?? undefined,
        images: collected.images,
        linkSecret: entry.linkSecret,
        random,
        argon2id,
      });
    } catch (error) {
      if (error instanceof ShareOpenError) return fail({ kind: "server" });
      throw error;
    }
    if (sealed.kind === "tooLarge") return fail({ kind: "tooLarge" });
    if (sealed.kind === "imageTooLarge") return fail({ kind: "tooManyImages" });

    const limited = rateLimitWait();
    if (limited !== null) return fail(limited);

    try {
      await shareHost.update(entry.locator, {
        envelope: sealed.envelope,
        images: sealed.images,
      });
    } catch (error) {
      return fail(shareErrorOf(error, "update"));
    }

    const current = engine.getState().shares?.entries.get(id);
    if (current === undefined) return fail({ kind: "shareGone" });
    const updated: ShareEntry = {
      ...current,
      name,
      updatedAt,
      source: {
        commit: located.version.sha,
        storedPath: located.version.storedPath,
        blobSha,
      },
    };
    const changed = engine.updateShare(updated);
    if (!changed.ok) return fail(NOT_SAVED);
    return { ok: true, entry: updated, unchanged: false };
  }

  async function revokeShare(id: string): Promise<RevokeShareResult> {
    const state = engine.getState();
    const entry = state.shares?.entries.get(id);
    if (entry === undefined) return { ok: true };
    if (state.synced !== null && !state.synced.shares.writable) {
      return { ok: false, error: { kind: "sharesUnavailable" } };
    }
    const limited = rateLimitWait();
    if (limited !== null) return { ok: false, error: limited };

    try {
      await shareHost.delete(entry.locator);
    } catch (error) {
      return { ok: false, error: shareErrorOf(error, "delete") };
    }
    const removed = engine.removeShare(id);
    if (!removed.ok) {
      return { ok: false, error: structureErrorOf(removed.error.kind) };
    }
    return { ok: true };
  }

  async function revokeShares(path: NotePath): Promise<RevokeSharesResult> {
    const attempted = new Set<string>();
    let revoked = 0;
    for (;;) {
      const { shares } = engine.getState();
      const next = shares === null ? undefined : sharesWithin(shares, path)[0];
      if (next === undefined) return { ok: true, revoked };
      if (attempted.has(next.id)) {
        return { ok: false, error: { kind: "server" }, revoked };
      }
      attempted.add(next.id);
      const result = await revokeShare(next.id);
      if (!result.ok) return { ok: false, error: result.error, revoked };
      revoked += 1;
    }
  }

  return {
    createShare,
    setShareLabel,
    setShareAutoUpdate,
    updateShare,
    publishSavedVersion,
    revokeShare,
    revokeShares,
  };
}
