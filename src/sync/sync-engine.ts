import type { Change, ChangeSet, NotePath } from "../changes/change";
import { isAtOrWithin, notePathEquals, parentPath } from "../changes/change";
import { readDeviceTrailer } from "../changes/device-trailer";
import { encodeChangeSet } from "../changes/encode-change-set";
import type { CachedTree } from "../blob-cache/cached-tree";
import { verifyKeyCheck, type Keyring } from "../crypto/keyring";
import { decryptNote, NoteDecryptionError } from "../crypto/note-cipher";
import {
  findConfigEntry,
  parseRepoConfig,
  type RepoConfig,
} from "../crypto/repo-config";
import { FOLDER_MARKER, IMAGES_DIR } from "../format/v1";
import {
  applySettingsEdits,
  rawSettingsOf,
  resolveSettings,
  SETTINGS_SCHEMA,
  type RawSettings,
  type Settings,
  type SettingsEdits,
} from "../settings/settings";
import { isStorageError, type StorageError } from "../forge/errors";
import type {
  AtomicCommitSupport,
  StorageAdapter,
  KeyBoundFile,
  TreeEntry,
} from "../forge/storage-adapter";
import {
  mergeChangeSet,
  type MergeNotice,
  type NoteConflict,
} from "../merge/merge-change-set";
import {
  type ConflictMarkerLabels,
  conflictSideLabel,
} from "../merge/conflict-labels";
import { mergeText } from "../merge/merge-text";
import {
  decryptOrderIndex,
  EMPTY_ORDER,
  findOrderEntry,
  folderKey,
  type OrderIndex,
} from "../order/order-index";
import {
  decryptTagIndex,
  EMPTY_TAGS,
  findTagEntry,
  type TagIndex,
} from "../tags/tag-index";
import {
  decryptShareIndex,
  EMPTY_SHARES,
  findSharesFile,
  type ShareEntry,
  type ShareIndex,
} from "../share/share-index";
import type { ColorTag } from "../tags/color-tag";
import type { ImageId } from "../images/image-id";
import {
  decryptImageIndex,
  EMPTY_IMAGES,
  findImageIndexEntry,
  planImageSweep,
  serializeImageIndex,
  type AvailableImage,
  type ImageIndex,
} from "../images/image-index";
import {
  cloneImage as clonePendingImage,
  type PendingImage,
} from "../images/pending-image";
import {
  referencedImageIds,
  rewriteImageReferences,
} from "../images/image-reference";
import { insertionIndex, placementPositions } from "../order/placement";
import { isExpired, selectExpired, type PurgeCaps } from "../trash/expiry";
import { createTrashEntryId } from "../trash/trash-entry-id";
import { buildTrashIndex, type TrashEntry } from "../trash/trash-index";
import { validateName, type NameError } from "../tree/note-names";
import {
  buildNoteTree,
  countUndecryptableFiles,
  findNode,
  type FolderNode,
  type NoteNode,
  type NoteTree,
} from "../tree/note-tree";
import { createAutosave } from "./autosave";
import { locateRemoteRelocation } from "./remote-relocation";
import { retryDelayMs } from "./backoff";
import type { Clock } from "./clock";
import { createRateBudget, type RateBudget } from "./rate-budget";
import {
  createNoteContentCache,
  type NoteContentCache,
} from "./note-content-cache";
import type { SearchSource } from "./search-source";
import {
  computeSyncStates,
  hasConflictMarkers,
  removeConflictMarkerLines,
  type SyncStates,
} from "./sync-state";
import {
  AUTOSAVE_DEBOUNCE_MS,
  AUTOSAVE_MAX_WAIT_MS,
  IMAGE_SWEEP_HEADROOM,
  MAX_IMAGE_SWEEP_FILES_PER_COMMIT,
  MAX_IMMEDIATE_STALE_RETRIES,
  TRASH_PURGE_HEADROOM,
} from "./tuning";
import {
  findTrashItem,
  findWorkingTrashEntry,
  findWorkingTrashedLocation,
  visibleTrashEntries,
  type ReadableWorkingTrashEntry,
  type WorkingTrashEntry,
} from "./working-trash";
import {
  appendChange,
  buildWorkingState,
  buildWorkingTree,
  findWorkingFolder,
  findWorkingNode,
  localContentAt,
  rebaseChanges,
  type WorkingFolder,
  type WorkingNode,
  type WorkingTree,
} from "./working-tree";

export type SyncError =
  | {
      readonly kind:
        | "unauthorized"
        | "forbidden"
        | "notFound"
        | "network"
        | "server"
        | "treeTruncated"
        | "storageFull"
        | "tooLarge"
        | "undecryptable"
        | "keyChanged"
        | "notesRepoGone";
    }
  | { readonly kind: "rateLimited"; readonly retryAfterMs: number }
  | { readonly kind: "serviceLimitReached"; readonly retryAfterMs: number };

interface SyncedState {
  readonly head: string;
  readonly listing: readonly TreeEntry[];
  readonly tree: NoteTree;
  readonly trash: readonly TrashEntry[];
  readonly order: OrderIndex;
  readonly tags: TagIndex;
  readonly shares: ShareIndex;
  readonly images: ImageIndex;
  readonly config: RepoConfig;
  readonly settings: Settings;
  /** Files left out of `tree` because their names don't decrypt. */
  readonly undecryptableFiles: number;
}

export type OpenNoteState =
  | { readonly kind: "loading"; readonly path: NotePath }
  | {
      readonly kind: "loaded";
      readonly path: NotePath;
      readonly blobSha: string | null;
      readonly content: string;
    }
  | { readonly kind: "missing"; readonly path: NotePath }
  | {
      readonly kind: "trashed";
      readonly path: NotePath;
      readonly entryId: string;
      readonly entryKind: "note" | "folder";
    }
  | {
      readonly kind: "failed";
      readonly path: NotePath;
      readonly error: SyncError;
    };

interface RefreshState {
  readonly inFlight: boolean;
  readonly lastError: SyncError | null;
  readonly lastCompletedAt: number | null;
}

type SaveStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "saving" }
  | {
      readonly kind: "waiting";
      readonly reason: "failed" | "rateBudget" | "offline";
      readonly retryAt: number | null;
      readonly error: SyncError | null;
    };

export interface HeldConflict {
  readonly path: NotePath;
  readonly base: string;
  readonly mine: string;
  readonly theirs: string;
  readonly theirsBlobSha: string;
  readonly theirsDevice: string | null;
  readonly merged: string;
  readonly editing: string | null;
}

interface Relocation {
  readonly from: NotePath;
  readonly to: NotePath;
}

type NoticeBody =
  | { readonly kind: "merge"; readonly notice: MergeNotice }
  | { readonly kind: "conflict"; readonly path: NotePath }
  | { readonly kind: "edited-merge-restored"; readonly path: NotePath }
  | {
      readonly kind: "kept-other-version";
      readonly path: NotePath;
      readonly device: string | null;
    }
  | { readonly kind: "dropped"; readonly change: Change }
  | { readonly kind: "remote-updated"; readonly path: NotePath }
  | {
      readonly kind: "remote-relocated";
      readonly from: NotePath;
      readonly to: NotePath;
    }
  | {
      readonly kind: "remote-trashed";
      readonly path: NotePath;
      readonly entryId: string;
    };

export type EngineNotice = NoticeBody & { readonly id: number };

export type RemoteChangeNotice = Extract<
  EngineNotice,
  { kind: "remote-updated" | "remote-relocated" | "remote-trashed" }
>;

export function isRemoteChangeNotice(
  notice: EngineNotice,
): notice is RemoteChangeNotice {
  switch (notice.kind) {
    case "remote-updated":
    case "remote-relocated":
    case "remote-trashed":
      return true;
    default:
      return false;
  }
}

export interface SyncEngineState {
  readonly synced: SyncedState | null;
  readonly refresh: RefreshState;
  readonly openNote: OpenNoteState | null;
  readonly workingTree: WorkingTree | null;
  /** Every stored entry, including expired and undecryptable ones. */
  readonly trash: readonly WorkingTrashEntry[] | null;
  /** What the user sees: readable entries not yet past retention. */
  readonly visibleTrash: readonly ReadableWorkingTrashEntry[] | null;
  /** The share index with every unsaved share change applied. */
  readonly shares: ShareIndex | null;
  readonly pending: ChangeSet;
  readonly inFlight: ChangeSet;
  /** Stored settings with every unsaved settings edit applied. */
  readonly rawSettings: RawSettings;
  readonly settings: Settings;
  readonly save: SaveStatus;
  readonly conflicts: readonly HeldConflict[];
  readonly notices: readonly EngineNotice[];
  readonly syncStates: SyncStates;
  /** Set once syncing stopped for good; nothing is written after that. */
  readonly stopped: SyncError | null;
  /** Imported changes are queued or being committed. */
  readonly importing: boolean;
  /**
   * Set when the import commit was refused because the forge needs a
   * setting change for atomic commits; saving waits until that is resolved.
   */
  readonly atomicBlocked: { readonly canConfigure: boolean } | null;
  /** Saving, refreshing and every change are paused until `resume()`. */
  readonly suspended: boolean;
  readonly online: boolean;
}

export type StructureError =
  | { readonly kind: "invalidName"; readonly error: NameError }
  | { readonly kind: "notFound" }
  | { readonly kind: "conflicted" }
  | { readonly kind: "invalidTarget" }
  /** The stored order couldn't be read, so positions can't be changed. */
  | { readonly kind: "orderUnavailable" }
  /** The stored tags couldn't be read, so color tags can't be changed. */
  | { readonly kind: "tagsUnavailable" }
  /** The stored share index couldn't be read, so shares can't be changed. */
  | { readonly kind: "sharesUnavailable" };

type StructureResult =
  | {
      readonly ok: true;
      readonly path: NotePath;
      /** Set by `delete` when the item went to the trash. */
      readonly trashEntryId?: string;
    }
  | { readonly ok: false; readonly error: StructureError };

export type ShareChangeResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: StructureError };

type ConflictResolution = "keepMine" | "keepTheirs" | "editMerged";

export type FlushResult =
  | { readonly kind: "saved" }
  | { readonly kind: "unsaved"; readonly count: number };

export type ImportResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      /**
       * `unsaved`: earlier changes could not be saved first. `outdated`: the
       * changes no longer apply to the working tree.
       */
      readonly reason: "unavailable" | "unsaved" | "outdated";
    };

export interface NotesSnapshot {
  readonly tree: WorkingTree;
  /**
   * Null when this device does not hold the note, which only happens after
   * the notes repo is gone: it is then never read from the notes repo.
   */
  readNote(path: NotePath): Promise<string | null>;
}

export interface SyncEngine {
  getState(): SyncEngineState;
  subscribe(run: (state: SyncEngineState) => void): () => void;
  refresh(options?: { knownHead?: string }): Promise<void>;
  /**
   * Shows a previously loaded tree using only cached blobs, before the first
   * refresh. Resolves false, changing nothing, when any needed blob is missing.
   */
  restoreCached(cached: CachedTree): Promise<boolean>;
  openNote(path: NotePath | null): Promise<void>;
  editNote(path: NotePath, content: string): void;
  createNote(parent: NotePath, name: string): StructureResult;
  createFolder(parent: NotePath, name: string): StructureResult;
  rename(path: NotePath, newName: string): StructureResult;
  move(path: NotePath, newParent: NotePath): StructureResult;
  /**
   * Puts the item into `parent` right before its child `before`, or last
   * when `before` is null, moving it there first if it is elsewhere.
   */
  place(
    path: NotePath,
    target: { readonly parent: NotePath; readonly before: string | null },
  ): StructureResult;
  delete(path: NotePath): StructureResult;
  /** Sets the note's color tag, or clears it with null. Saved by autosave. */
  setColorTag(path: NotePath, color: ColorTag | null): StructureResult;
  /** Records a published share of an active note. Saved immediately. */
  addShare(entry: ShareEntry): ShareChangeResult;
  /** Forgets a revoked share. Saved immediately. */
  removeShare(id: string): ShareChangeResult;
  setShareLabel(id: string, label: string | null): ShareChangeResult;
  setShareAutoUpdate(id: string, autoUpdate: boolean): ShareChangeResult;
  updateShare(entry: ShareEntry): ShareChangeResult;
  moveFromTrash(
    entryId: string,
    subPath: NotePath,
    newParent: NotePath,
  ): StructureResult;
  undoTrash(entryId: string): StructureResult;
  deleteFromTrash(entryIds: readonly string[]): void;
  emptyTrash(): void;
  purgeExpiredTrash(): void;
  /** Best effort, once per engine: deletes image files nothing accounts for. */
  sweepOrphanImages(): void;
  flush(): Promise<FlushResult>;
  retryNow(): void;
  hasLocalWork(): boolean;
  /** While offline nothing is saved; going online saves at once. */
  setOnline(online: boolean): void;
  resolveConflict(path: NotePath, resolution: ConflictResolution): void;
  /** Records settings edits and saves them like any other change. */
  changeSettings(edits: SettingsEdits): void;
  dismissNotice(id: number): void;
  /**
   * Holds an encrypted image until a saved note change references it. Does
   * not save by itself.
   */
  addPendingImage(image: PendingImage): void;
  getPendingImage(imageId: ImageId): PendingImage | undefined;
  /** Image blobs reachable in history that note changes may revive. */
  addRestoredImages(shas: ReadonlyMap<ImageId, string>): void;
  getRestoredImageSha(imageId: ImageId): string | undefined;
  /**
   * Registers a pending copy of an image under a new id. Null when the source
   * is unknown or cannot be read or decrypted.
   */
  cloneImage(sourceId: ImageId): Promise<ImageId | null>;
  snapshotNotes(): NotesSnapshot | null;
  /** One source per live note in sidebar order. Reads current state only. */
  searchSources(): readonly SearchSource[];
  /** Reads and decrypts a note blob without touching engine state. */
  readNoteText(blobSha: string): Promise<string>;
  /** Decrypts a note blob only if it is available without a network read. */
  readCachedNoteText(blobSha: string): Promise<string | null>;
  /** Every blob SHA of the synced listing, or null before the first sync. */
  referencedBlobShas(): ReadonlySet<string> | null;
  /**
   * Saves earlier changes first, then queues `changes` to be committed on
   * their own as one atomic commit.
   */
  importChanges(changes: ChangeSet): Promise<ImportResult>;
  atomicCommitSupport(): Promise<AtomicCommitSupport>;
  /** Changes forge settings so atomic commits work, then resumes saving. */
  enableAtomicCommits(): Promise<AtomicCommitSupport>;
  /** Resumes a blocked import, committing it without the atomic guarantee. */
  saveImportWithoutAtomic(): void;
  /**
   * Pauses saving, refreshing and every change, so the synced head stays
   * the last thing this engine wrote. Refused (false) unless everything is
   * saved and no conflict is held.
   */
  suspend(): boolean;
  resume(): void;
  dispose(): void;
}

export function mapStorageError(error: StorageError): SyncError {
  switch (error.kind) {
    case "Unauthorized":
      return { kind: "unauthorized" };
    case "Forbidden":
      return { kind: "forbidden" };
    case "NotFound":
      return { kind: "notFound" };
    case "RateLimited":
      return { kind: "rateLimited", retryAfterMs: error.retryAfterMs ?? 0 };
    case "ServiceLimitReached":
      return {
        kind: "serviceLimitReached",
        retryAfterMs: error.retryAfterMs ?? 0,
      };
    case "StorageFull":
      return { kind: "storageFull" };
    case "TooLarge":
      return { kind: "tooLarge" };
    case "Network":
      return { kind: "network" };
    case "Server":
      return { kind: "server" };
    case "TreeTruncated":
      return { kind: "treeTruncated" };
  }
}

function appendAll(changes: ChangeSet, more: ChangeSet): ChangeSet {
  let result = changes;
  for (const change of more) {
    result = appendChange(result, change);
  }
  return result;
}

function assertNever(value: never): never {
  throw new Error(`Unhandled change kind: ${(value as Change).kind}`);
}

function failure(error: StructureError): StructureResult {
  return { ok: false, error };
}

function childNames(folder: WorkingFolder, exclude?: string): string[] {
  return folder.children
    .map((child) => child.name)
    .filter((name) => name !== exclude);
}

function validateIn(
  folder: WorkingFolder,
  name: string,
  exclude?: string,
):
  | { readonly ok: true; readonly name: string }
  | { readonly ok: false; readonly error: StructureError } {
  const validation = validateName(name, childNames(folder, exclude));
  if (validation.ok) return validation;
  return { ok: false, error: { kind: "invalidName", error: validation.error } };
}

const OFFLINE_WAIT: SaveStatus = {
  kind: "waiting",
  reason: "offline",
  retryAt: null,
  error: null,
};

function isFailedSave(save: SaveStatus): boolean {
  return save.kind === "waiting" && save.reason === "failed";
}

function syncedNoteAt(
  synced: SyncedState,
  workingTree: WorkingTree,
  path: NotePath,
): NoteNode | undefined {
  const working = findWorkingNode(workingTree, path);
  if (working?.kind !== "note" || working.syncedPath === null) return undefined;
  const node = findNode(synced.tree, working.syncedPath);
  return node?.kind === "note" ? node : undefined;
}

const MAX_KEY_BOUND_FILES = 8;

// Folder markers first: an adapter can guard with one without reading it.
function keyBoundFilesOf(synced: SyncedState): KeyBoundFile[] {
  const folders = new Set<string>();
  const notes: KeyBoundFile[] = [];
  function walk(folder: FolderNode): void {
    for (const child of folder.children) {
      if (child.kind === "folder") {
        folders.add(child.storedPath);
        walk(child);
      } else if (notes.length < MAX_KEY_BOUND_FILES) {
        notes.push({ path: child.storedPath, blobSha: child.blobSha });
      }
    }
  }
  walk(synced.tree.root);
  const markers: KeyBoundFile[] = [];
  const suffix = `/${FOLDER_MARKER}`;
  for (const entry of synced.listing) {
    if (markers.length >= MAX_KEY_BOUND_FILES) break;
    if (
      entry.type === "blob" &&
      entry.path.endsWith(suffix) &&
      folders.has(entry.path.slice(0, -suffix.length))
    ) {
      markers.push({ path: entry.path, blobSha: entry.sha });
    }
  }
  return [...markers, ...notes].slice(0, MAX_KEY_BOUND_FILES);
}

const EMPTY_CHANGES: ChangeSet = [];

function workingRawSettings(
  synced: SyncedState | null,
  inFlight: ChangeSet,
  pending: ChangeSet,
): RawSettings {
  if (synced === null) return {};
  let raw = rawSettingsOf(synced.config.settings);
  for (const change of [...inFlight, ...pending]) {
    if (change.kind === "set-settings") {
      raw = applySettingsEdits(raw, change.values);
    }
  }
  return raw;
}
const EMPTY_CONFLICTS: readonly HeldConflict[] = [];

const INITIAL_STATE: SyncEngineState = {
  synced: null,
  refresh: { inFlight: false, lastError: null, lastCompletedAt: null },
  openNote: null,
  workingTree: null,
  trash: null,
  visibleTrash: null,
  shares: null,
  pending: EMPTY_CHANGES,
  inFlight: EMPTY_CHANGES,
  rawSettings: {},
  settings: resolveSettings(SETTINGS_SCHEMA, undefined),
  save: { kind: "idle" },
  conflicts: EMPTY_CONFLICTS,
  notices: [],
  syncStates: computeSyncStates({
    pending: EMPTY_CHANGES,
    inFlight: EMPTY_CHANGES,
    failed: false,
    conflicts: [],
  }),
  stopped: null,
  importing: false,
  atomicBlocked: null,
  suspended: false,
  online: true,
};

const KEY_CHANGED: SyncError = { kind: "keyChanged" };
const NOTES_REPO_GONE: SyncError = { kind: "notesRepoGone" };

class KeyChangedError extends Error {
  constructor() {
    super("The repo key no longer matches this session");
  }
}

class CachedBlobMissingError extends Error {
  constructor() {
    super("A blob of the cached tree is no longer cached");
  }
}

type BlobReader = (blobSha: string) => Promise<string>;

export interface CachedBlobReader {
  read(blobSha: string): Promise<string | null>;
}

export function createSyncEngine(options: {
  readonly adapter: StorageAdapter;
  readonly keyring: Keyring;
  readonly clock: Clock;
  readonly rateBudget?: RateBudget;
  readonly purgeCaps?: PurgeCaps;
  readonly blobCache?: CachedBlobReader;
  readonly noteContentCache?: NoteContentCache;
  readonly isOnline?: () => boolean;
  readonly deviceName?: () => string;
  /**
   * Asked after an `Unauthorized` failure whether it is because the
   * passphrase was changed elsewhere; `true` stops the engine as on a
   * key-check mismatch.
   */
  readonly confirmKeyChange?: () => Promise<boolean>;
  /**
   * Asked after a `NotFound` failure whether the notes repo no longer
   * exists; `true` stops the engine for good.
   */
  readonly confirmNotesRepoGone?: () => Promise<boolean>;
}): SyncEngine {
  const { keyring, clock } = options;
  const isOnline = options.isOnline ?? (() => true);
  const adapter = options.adapter;
  const rateBudget =
    options.rateBudget ?? createRateBudget(clock, adapter.limits);
  const noteContentCache = options.noteContentCache ?? createNoteContentCache();

  let state: SyncEngineState = { ...INITIAL_STATE, online: isOnline() };
  const subscribers = new Set<(state: SyncEngineState) => void>();
  let disposed = false;
  let stopped = false;
  let suspended = false;
  // The config blob last verified against `keyring`; every loaded head is
  // checked against it so no commit is ever based on a re-keyed tree.
  let verifiedConfig: {
    readonly sha: string;
    readonly config: RepoConfig;
  } | null = null;
  let refreshInFlight: Promise<void> | null = null;
  // Bumped on every openNote() call (and whenever the open note is replaced
  // synchronously) so a result from an earlier load can be told apart from
  // the latest request and discarded if it is stale.
  let openNoteEpoch = 0;
  let nextNoticeId = 1;

  let saveLoop: Promise<void> | null = null;
  let saveAgain = false;
  // A head whose commit already holds `inFlight` but whose tree could not be
  // loaded yet; the next save loads it instead of committing again.
  let committedHead: string | null = null;
  const pendingImages = new Map<ImageId, PendingImage>();
  const restoredImages = new Map<ImageId, string>();
  let consecutiveFailures = 0;
  let retryTimer: unknown = undefined;
  let purgeAttempted = false;
  // Entries purged by the startup purge; changes purging only these are
  // best-effort and dropped instead of retried.
  const autoPurgedIds = new Set<string>();
  let imageSweepAttempted = false;
  // The orphan image sweep rides along with the next commit attempt but is
  // never part of `pending`, so it never counts as unsaved work.
  let imageSweepRequested = false;
  let imageSweepInFlight = false;
  // Whether imported changes are in `pending` / `inFlight`; a commit holding
  // them is requested as atomic.
  let importPending = false;
  let importInFlight = false;
  let importNonAtomic = false;

  const autosave = createAutosave({
    clock,
    debounceMs: AUTOSAVE_DEBOUNCE_MS,
    maxWaitMs: AUTOSAVE_MAX_WAIT_MS,
    save: () => {
      void triggerSave(isNonRetryingWait(state.save));
    },
  });

  function derive(
    previous: SyncEngineState,
    next: SyncEngineState,
  ): SyncEngineState {
    let result = next;
    if (
      next.synced !== previous.synced ||
      next.pending !== previous.pending ||
      next.inFlight !== previous.inFlight
    ) {
      const working =
        next.synced === null
          ? null
          : buildWorkingState(
              next.synced.tree,
              [...next.inFlight, ...next.pending],
              next.synced.trash,
              next.synced.order,
              next.synced.tags,
              next.synced.shares,
            );
      const rawSettings = workingRawSettings(
        next.synced,
        next.inFlight,
        next.pending,
      );
      result = {
        ...result,
        rawSettings,
        settings: resolveSettings(SETTINGS_SCHEMA, rawSettings),
        workingTree: working?.tree ?? null,
        trash: working?.trash ?? null,
        visibleTrash:
          working === null
            ? null
            : visibleTrashEntries(working.trash, clock.now()),
        shares: working?.shares ?? null,
      };
    }
    if (
      next.pending !== previous.pending ||
      next.inFlight !== previous.inFlight ||
      next.save !== previous.save ||
      next.conflicts !== previous.conflicts
    ) {
      result = {
        ...result,
        syncStates: computeSyncStates({
          pending: next.pending,
          inFlight: next.inFlight,
          failed: isFailedSave(next.save),
          conflicts: next.conflicts.map((conflict) => conflict.path),
        }),
      };
    }
    return result;
  }

  function update(
    updater: (current: SyncEngineState) => SyncEngineState,
  ): void {
    if (disposed) return;
    const previous = state;
    let next = updater(previous);
    const importing = importPending || importInFlight;
    if (next.importing !== importing) next = { ...next, importing };
    state = derive(previous, next);
    for (const run of subscribers) {
      run(state);
    }
  }

  function notices(
    current: readonly EngineNotice[],
    bodies: readonly NoticeBody[],
  ): readonly EngineNotice[] {
    if (bodies.length === 0) return current;
    return [
      ...current,
      ...bodies.map((body) => ({ ...body, id: nextNoticeId++ })),
    ];
  }

  function toSyncError(error: unknown): SyncError {
    if (error instanceof NoteDecryptionError) {
      return { kind: "undecryptable" };
    }
    if (isStorageError(error)) {
      return mapStorageError(error);
    }
    throw error;
  }

  function conflictAt(path: NotePath): HeldConflict | undefined {
    return state.conflicts.find((conflict) =>
      notePathEquals(conflict.path, path),
    );
  }

  async function readNoteText(tree: NoteTree, path: NotePath): Promise<string> {
    const node = findNode(tree, path);
    if (node?.kind !== "note") {
      throw new Error("No note at the requested path");
    }
    return readNoteBlob(node.blobSha);
  }

  async function readNoteBlob(blobSha: string): Promise<string> {
    const cached = noteContentCache.get(blobSha);
    if (cached !== undefined) return cached;
    return decryptNote(keyring, await adapter.readBlob(blobSha));
  }

  async function readHeldNoteBlob(blobSha: string): Promise<string | null> {
    return noteContentCache.get(blobSha) ?? readCachedNoteText(blobSha);
  }

  async function readCachedNoteText(blobSha: string): Promise<string | null> {
    if (options.blobCache === undefined) return null;
    const text = await options.blobCache.read(blobSha);
    return text === null ? null : decryptNote(keyring, text);
  }

  function referencedBlobShas(): ReadonlySet<string> | null {
    const synced = state.synced;
    if (synced === null) return null;
    const shas = new Set<string>();
    for (const entry of synced.listing) {
      if (entry.type === "blob") shas.add(entry.sha);
    }
    return shas;
  }

  async function verifyConfig(
    listing: readonly TreeEntry[],
    readBlob: BlobReader,
  ): Promise<RepoConfig> {
    const entry = findConfigEntry(listing);
    if (entry === undefined) throw new KeyChangedError();
    if (verifiedConfig?.sha === entry.sha) return verifiedConfig.config;
    const parsed = parseRepoConfig(await readBlob(entry.sha));
    if (
      parsed.kind !== "valid" ||
      !(await verifyKeyCheck(keyring, parsed.config))
    ) {
      throw new KeyChangedError();
    }
    verifiedConfig = { sha: entry.sha, config: parsed.config };
    return parsed.config;
  }

  const readStorageBlob: BlobReader = (blobSha) => adapter.readBlob(blobSha);

  async function loadSynced(head: string): Promise<SyncedState> {
    return buildSynced(head, await adapter.listTree(head), readStorageBlob);
  }

  async function buildSynced(
    head: string,
    listing: readonly TreeEntry[],
    readBlob: BlobReader,
  ): Promise<SyncedState> {
    const config = await verifyConfig(listing, readBlob);
    const tree = await buildNoteTree(listing, keyring);
    const trash = await buildTrashIndex(listing, keyring);
    const order = await loadOrder(listing, readBlob);
    const tags = await loadTags(listing, readBlob);
    const shares = await loadShares(listing, readBlob);
    const images = await loadImages(listing, readBlob);
    const undecryptableFiles = await countUndecryptableFiles(listing, keyring);
    return {
      head,
      listing,
      tree,
      trash,
      order,
      tags,
      shares,
      images,
      config,
      settings: resolveSettings(SETTINGS_SCHEMA, config.settings),
      undecryptableFiles,
    };
  }

  async function restoreCached(cached: CachedTree): Promise<boolean> {
    const cache = options.blobCache;
    if (cache === undefined || disposed || stopped || state.synced !== null) {
      return false;
    }
    const readCachedBlob: BlobReader = async (blobSha) => {
      const text = await cache.read(blobSha);
      if (text === null) throw new CachedBlobMissingError();
      return text;
    };
    let synced: SyncedState;
    try {
      synced = await buildSynced(cached.head, cached.listing, readCachedBlob);
    } catch (error) {
      if (
        !(error instanceof CachedBlobMissingError) &&
        !(error instanceof KeyChangedError)
      ) {
        console.error("Restoring the cached tree failed", error);
      }
      return false;
    }
    if (disposed || stopped || state.synced !== null) return false;
    update((current) => ({ ...current, synced }));
    return true;
  }

  let loadedOrder: { readonly sha: string; readonly order: OrderIndex } | null =
    null;

  async function loadOrder(
    listing: readonly TreeEntry[],
    readBlob: BlobReader,
  ): Promise<OrderIndex> {
    const entry = findOrderEntry(listing);
    if (entry === undefined) return EMPTY_ORDER;
    if (loadedOrder?.sha === entry.sha) return loadedOrder.order;
    const order = await decryptOrderIndex(keyring, await readBlob(entry.sha));
    loadedOrder = { sha: entry.sha, order };
    return order;
  }

  let loadedTags: { readonly sha: string; readonly tags: TagIndex } | null =
    null;

  async function loadTags(
    listing: readonly TreeEntry[],
    readBlob: BlobReader,
  ): Promise<TagIndex> {
    const entry = findTagEntry(listing);
    if (entry === undefined) return EMPTY_TAGS;
    if (loadedTags?.sha === entry.sha) return loadedTags.tags;
    const tags = await decryptTagIndex(keyring, await readBlob(entry.sha));
    loadedTags = { sha: entry.sha, tags };
    return tags;
  }

  let loadedShares: {
    readonly sha: string;
    readonly shares: ShareIndex;
  } | null = null;

  async function loadShares(
    listing: readonly TreeEntry[],
    readBlob: BlobReader,
  ): Promise<ShareIndex> {
    const entry = findSharesFile(listing);
    if (entry === undefined) return EMPTY_SHARES;
    if (loadedShares?.sha === entry.sha) return loadedShares.shares;
    const shares = await decryptShareIndex(keyring, await readBlob(entry.sha));
    loadedShares = { sha: entry.sha, shares };
    return shares;
  }

  let loadedImages: {
    readonly sha: string;
    readonly images: ImageIndex;
  } | null = null;

  async function loadImages(
    listing: readonly TreeEntry[],
    readBlob: BlobReader,
  ): Promise<ImageIndex> {
    const entry = findImageIndexEntry(listing);
    if (entry === undefined) return EMPTY_IMAGES;
    if (loadedImages?.sha === entry.sha) return loadedImages.images;
    const images = await decryptImageIndex(keyring, await readBlob(entry.sha));
    loadedImages = { sha: entry.sha, images };
    return images;
  }

  function availableImages(): ReadonlyMap<ImageId, AvailableImage> {
    const available = new Map<ImageId, AvailableImage>();
    for (const image of pendingImages.values()) {
      available.set(image.imageId, {
        kind: "envelope",
        envelope: image.envelope,
        blobSha: image.blobSha,
      });
    }
    for (const [imageId, blobSha] of restoredImages) {
      if (!available.has(imageId)) {
        available.set(imageId, { kind: "sha", blobSha });
      }
    }
    return available;
  }

  function addPendingImage(image: PendingImage): void {
    pendingImages.set(image.imageId, image);
  }

  function addRestoredImages(shas: ReadonlyMap<ImageId, string>): void {
    for (const [imageId, blobSha] of shas) restoredImages.set(imageId, blobSha);
  }

  async function cloneImageFrom(
    sourceId: ImageId,
    index: ImageIndex,
  ): Promise<ImageId | null> {
    try {
      let envelope = pendingImages.get(sourceId)?.envelope;
      if (envelope === undefined) {
        const record = index.images.get(sourceId);
        if (record === undefined) return null;
        envelope = await adapter.readBlobBytes(record.blobSha);
      }
      const clone = await clonePendingImage(keyring, {
        imageId: sourceId,
        envelope,
      });
      addPendingImage(clone);
      return clone.imageId;
    } catch {
      return null;
    }
  }

  async function cloneImage(sourceId: ImageId): Promise<ImageId | null> {
    return cloneImageFrom(sourceId, state.synced?.images ?? EMPTY_IMAGES);
  }

  async function cloneRelocatedCopyImages(
    changeSet: ChangeSet,
    notices: readonly MergeNotice[],
    index: ImageIndex,
  ): Promise<ChangeSet> {
    let result = changeSet;
    for (const notice of notices) {
      if (notice.kind !== "relocated" || notice.target !== "note") continue;
      const at = result.findIndex(
        (change) =>
          change.kind === "create-note" && notePathEquals(change.path, notice.to),
      );
      const change = result[at];
      if (change?.kind !== "create-note") continue;
      const replacements = new Map<ImageId, ImageId>();
      for (const imageId of referencedImageIds(change.content)) {
        if (!index.images.has(imageId)) continue;
        const cloneId = await cloneImageFrom(imageId, index);
        if (cloneId !== null) replacements.set(imageId, cloneId);
      }
      if (replacements.size === 0) continue;
      result = result.with(at, {
        ...change,
        content: rewriteImageReferences(change.content, replacements),
      });
    }
    return result;
  }

  type NoteResolution =
    | { readonly kind: "local"; readonly content: string }
    | { readonly kind: "blob"; readonly blobSha: string }
    | {
        readonly kind: "trashed";
        readonly entryId: string;
        readonly entryKind: "note" | "folder";
      }
    | { readonly kind: "missing" };

  function resolveWorkingNote(path: NotePath): NoteResolution {
    const { synced, workingTree } = state;
    if (synced === null || workingTree === null) return { kind: "missing" };
    const node = findWorkingNode(workingTree, path);
    if (node?.kind !== "note") {
      const trashed = findWorkingTrashedLocation(
        visibleTrashEntries(state.trash ?? [], clock.now()),
        path,
      );
      return trashed === null
        ? { kind: "missing" }
        : { kind: "trashed", ...trashed };
    }

    const conflict = conflictAt(path);
    if (conflict !== undefined && conflict.editing !== null) {
      return { kind: "local", content: conflict.editing };
    }
    if (conflict === undefined) {
      const local = localContentAt([...state.inFlight, ...state.pending], path);
      if (local !== undefined) return { kind: "local", content: local };
    }

    const syncedNode = syncedNoteAt(synced, workingTree, path);
    if (syncedNode !== undefined) {
      return { kind: "blob", blobSha: syncedNode.blobSha };
    }
    if (node.trashBlobSha !== undefined) {
      return { kind: "blob", blobSha: node.trashBlobSha };
    }
    return { kind: "missing" };
  }

  function openNoteFor(
    path: NotePath,
    resolution: NoteResolution,
  ): OpenNoteState {
    switch (resolution.kind) {
      case "missing":
        return { kind: "missing", path };
      case "trashed":
        return {
          kind: "trashed",
          path,
          entryId: resolution.entryId,
          entryKind: resolution.entryKind,
        };
      case "local":
        return {
          kind: "loaded",
          path,
          blobSha: null,
          content: resolution.content,
        };
      case "blob":
        return { kind: "loading", path };
    }
  }

  function applyOpenNoteResult(epoch: number, next: OpenNoteState): void {
    if (epoch !== openNoteEpoch) return;
    update((current) => ({ ...current, openNote: next }));
  }

  function replaceOpenNote(next: OpenNoteState | null): void {
    openNoteEpoch++;
    update((current) => ({ ...current, openNote: next }));
  }

  function showLocalContent(path: NotePath, content: string): void {
    const current = state.openNote;
    if (current === null || !notePathEquals(current.path, path)) return;
    if (
      current.kind === "loaded" &&
      current.blobSha === null &&
      current.content === content
    ) {
      return;
    }
    replaceOpenNote({
      kind: "loaded",
      path: current.path,
      blobSha: null,
      content,
    });
  }

  async function fetchAndApplyNote(
    path: NotePath,
    blobSha: string,
    epoch: number,
  ): Promise<void> {
    try {
      const content = await readNoteBlob(blobSha);
      noteContentCache.set(blobSha, content);
      applyOpenNoteResult(epoch, { kind: "loaded", path, blobSha, content });
    } catch (error) {
      const stoppedWith = await stoppedForGood(error);
      applyOpenNoteResult(epoch, {
        kind: "failed",
        path,
        error: stoppedWith ?? toSyncError(error),
      });
    }
  }

  async function reresolveOpenNote(): Promise<void> {
    const current = state.openNote;
    if (current === null) return;
    const path = current.path;
    const epoch = openNoteEpoch;
    const resolution = resolveWorkingNote(path);

    switch (resolution.kind) {
      case "missing":
        if (current.kind !== "missing") {
          applyOpenNoteResult(epoch, openNoteFor(path, resolution));
        }
        return;
      case "trashed":
        if (
          current.kind !== "trashed" ||
          current.entryId !== resolution.entryId ||
          current.entryKind !== resolution.entryKind
        ) {
          applyOpenNoteResult(epoch, openNoteFor(path, resolution));
        }
        return;
      case "local":
        if (
          current.kind === "loaded" &&
          current.blobSha === null &&
          current.content === resolution.content
        ) {
          return;
        }
        applyOpenNoteResult(epoch, openNoteFor(path, resolution));
        return;
      case "blob":
        if (
          current.kind === "loaded" &&
          current.blobSha === resolution.blobSha
        ) {
          return;
        }
        // Keep showing the previously loaded content while the new blob
        // loads; any other prior state switches to loading.
        {
          const cached = noteContentCache.get(resolution.blobSha);
          if (cached !== undefined) {
            applyOpenNoteResult(epoch, {
              kind: "loaded",
              path,
              blobSha: resolution.blobSha,
              content: cached,
            });
            return;
          }
        }
        if (current.kind !== "loaded") {
          applyOpenNoteResult(epoch, openNoteFor(path, resolution));
        }
        await fetchAndApplyNote(path, resolution.blobSha, epoch);
        return;
    }
  }

  function openNote(path: NotePath | null): Promise<void> {
    if (disposed) return Promise.resolve();

    const previous = state.openNote;
    const switching =
      previous !== null &&
      (path === null || !notePathEquals(previous.path, path));

    const epoch = ++openNoteEpoch;
    let loading: Promise<void> = Promise.resolve();

    if (path === null) {
      update((current) => ({ ...current, openNote: null }));
    } else {
      const resolution = resolveWorkingNote(path);
      const cached =
        resolution.kind === "blob"
          ? noteContentCache.get(resolution.blobSha)
          : undefined;
      const next: OpenNoteState =
        resolution.kind === "blob" && cached !== undefined
          ? {
              kind: "loaded",
              path,
              blobSha: resolution.blobSha,
              content: cached,
            }
          : openNoteFor(path, resolution);
      update((current) => ({ ...current, openNote: next }));
      if (resolution.kind === "blob" && cached === undefined) {
        loading = fetchAndApplyNote(path, resolution.blobSha, epoch);
      }
    }

    if (switching && state.pending.length > 0) {
      autosave.saveNow();
    }
    return loading;
  }

  function followRelocation(from: NotePath, to: NotePath): void {
    const current = state.openNote;
    if (current === null || !isAtOrWithin(current.path, from)) return;
    const path = [...to, ...current.path.slice(from.length)];
    replaceOpenNote({ ...current, path });
    if (current.kind === "loading") void reresolveOpenNote();
  }

  function followDelete(deleted: NotePath): void {
    const current = state.openNote;
    if (current === null || !isAtOrWithin(current.path, deleted)) return;
    const resolution = resolveWorkingNote(current.path);
    replaceOpenNote(
      openNoteFor(
        current.path,
        resolution.kind === "trashed" ? resolution : { kind: "missing" },
      ),
    );
  }

  function appendRebased(change: Change): void {
    update((current) => {
      if (current.synced === null) return current;
      const rebased = rebaseChanges(
        current.synced.tree,
        [...current.inFlight, ...current.pending],
        [change],
        current.synced.trash,
      );
      return {
        ...current,
        pending: appendAll(current.pending, rebased.changes),
        notices: notices(
          current.notices,
          rebased.dropped.map((dropped) => ({
            kind: "dropped" as const,
            change: dropped,
          })),
        ),
      };
    });
  }

  // Re-merges every held conflict whose remote version changed since it was
  // taken, after `synced` has advanced.
  async function recheckConflicts(): Promise<void> {
    const { synced, workingTree } = state;
    if (synced === null || workingTree === null) return;

    const reads: {
      path: NotePath;
      seenBlobSha: string;
      theirs: { blobSha: string; storedPath: string; text: string } | null;
    }[] = [];
    for (const conflict of state.conflicts) {
      const node = syncedNoteAt(synced, workingTree, conflict.path);
      if (node === undefined) {
        reads.push({
          path: conflict.path,
          seenBlobSha: conflict.theirsBlobSha,
          theirs: null,
        });
      } else if (node.blobSha !== conflict.theirsBlobSha) {
        const text = await readNoteBlob(node.blobSha);
        reads.push({
          path: conflict.path,
          seenBlobSha: conflict.theirsBlobSha,
          theirs: { blobSha: node.blobSha, storedPath: node.storedPath, text },
        });
      }
    }
    if (reads.length === 0) return;

    let needsSave = false;
    const paths = new Set<string>();
    const remerged: { conflict: HeldConflict; storedPath: string }[] = [];
    for (const { path, seenBlobSha, theirs } of reads) {
      // The conflict may have been resolved or re-taken while the new version loaded.
      const conflict = conflictAt(path);
      if (conflict === undefined || conflict.theirsBlobSha !== seenBlobSha) {
        continue;
      }
      const without = state.conflicts.filter((held) => held !== conflict);

      if (theirs === null) {
        const restored =
          conflict.editing === null
            ? conflict.mine
            : removeConflictMarkerLines(conflict.editing);
        const notice: NoticeBody =
          conflict.editing === null
            ? {
                kind: "merge",
                notice: { kind: "edit-restored", path: conflict.path },
              }
            : { kind: "edited-merge-restored", path: conflict.path };
        update((current) => ({
          ...current,
          conflicts: without,
          notices: notices(current.notices, [notice]),
        }));
        appendRebased({
          kind: "update-note",
          path: conflict.path,
          content: restored,
        });
        needsSave = true;
      } else if (conflict.editing !== null) {
        const labels = conflictLabels(null);
        const rebased = mergeText(
          conflict.theirs,
          conflict.editing,
          theirs.text,
          labels,
        );
        const fresh = mergeText(
          conflict.base,
          conflict.mine,
          theirs.text,
          labels,
        );
        const replaced: HeldConflict = {
          ...conflict,
          theirs: theirs.text,
          theirsBlobSha: theirs.blobSha,
          theirsDevice: null,
          merged: fresh.text,
          editing: rebased.text,
        };
        remerged.push({ conflict: replaced, storedPath: theirs.storedPath });
        update((current) => ({
          ...current,
          conflicts: current.conflicts.map((held) =>
            held === conflict ? replaced : held,
          ),
          notices: notices(current.notices, [
            { kind: "conflict", path: conflict.path },
          ]),
        }));
      } else {
        const result = mergeText(
          conflict.base,
          conflict.mine,
          theirs.text,
          conflictLabels(null),
        );
        if (result.kind === "clean" && !hasConflictMarkers(result.text)) {
          update((current) => ({
            ...current,
            conflicts: without,
            pending: appendChange(current.pending, {
              kind: "update-note",
              path: conflict.path,
              content: result.text,
            }),
          }));
          needsSave = true;
        } else {
          const replaced: HeldConflict = {
            ...conflict,
            theirs: theirs.text,
            theirsBlobSha: theirs.blobSha,
            theirsDevice: null,
            merged: result.text,
          };
          remerged.push({ conflict: replaced, storedPath: theirs.storedPath });
          update((current) => ({
            ...current,
            conflicts: current.conflicts.map((held) =>
              held === conflict ? replaced : held,
            ),
            notices: notices(current.notices, [
              { kind: "conflict", path: conflict.path },
            ]),
          }));
        }
      }
      paths.add(JSON.stringify(conflict.path));
    }

    for (const { conflict, storedPath } of remerged) {
      lookUpConflictSource(conflict, synced.head, storedPath);
    }

    const open = state.openNote;
    if (open !== null && paths.has(JSON.stringify(open.path))) {
      void reresolveOpenNote();
    }
    if (needsSave) autosave.saveNow();
  }

  function cancelRetry(): void {
    if (retryTimer !== undefined) {
      clock.clearTimeout(retryTimer);
      retryTimer = undefined;
    }
  }

  function scheduleRetry(at: number): void {
    cancelRetry();
    retryTimer = clock.setTimeout(
      () => {
        retryTimer = undefined;
        void triggerSave(true);
      },
      Math.max(0, at - clock.now()),
    );
  }

  function saveSucceeded(): void {
    consecutiveFailures = 0;
    update((current) => ({
      ...current,
      save: { kind: "idle" },
      atomicBlocked: null,
    }));
  }

  async function atomicCommitSupport(): Promise<AtomicCommitSupport> {
    const { atomicCommits } = adapter.capabilities;
    return atomicCommits.kind === "afterSetup"
      ? await atomicCommits.support()
      : { kind: "available" };
  }

  // Retrying would only be refused again, so the changes stay pending, with
  // no retry scheduled, until the setting is changed or the user opts out.
  async function blockIfAtomicNeedsSetup(): Promise<boolean> {
    let support: AtomicCommitSupport;
    try {
      support = await atomicCommitSupport();
    } catch {
      return false;
    }
    if (support.kind !== "needsSetup") return false;
    cancelRetry();
    returnUncommitted();
    update((current) => ({
      ...current,
      save: {
        kind: "waiting",
        reason: "failed",
        retryAt: null,
        error: { kind: "forbidden" },
      },
      atomicBlocked: { canConfigure: support.canConfigure },
    }));
    return true;
  }

  function resumeBlockedImport(): void {
    if (state.atomicBlocked === null) return;
    update((current) => ({ ...current, atomicBlocked: null }));
    void triggerSave(true);
  }

  async function enableAtomicCommits(): Promise<AtomicCommitSupport> {
    const { atomicCommits } = adapter.capabilities;
    const support: AtomicCommitSupport =
      atomicCommits.kind === "afterSetup"
        ? await atomicCommits.enable()
        : { kind: "available" };
    if (support.kind === "available" && !disposed && !stopped) {
      resumeBlockedImport();
    }
    return support;
  }

  function saveImportWithoutAtomic(): void {
    if (disposed || stopped || state.atomicBlocked === null) return;
    importNonAtomic = true;
    resumeBlockedImport();
  }

  // Waits (back-off or rate budget) are only ended by their own timer,
  // retryNow() or flush(); other triggers are ignored.
  function triggerSave(endWait = false): Promise<void> {
    if (disposed || stopped || suspended) return Promise.resolve();
    if (saveLoop !== null) {
      saveAgain = true;
      return saveLoop;
    }
    if (state.synced === null) {
      return Promise.resolve();
    }
    if (isOffline()) {
      waitOffline();
      return Promise.resolve();
    }
    if (state.save.kind === "waiting" && !endWait) {
      return Promise.resolve();
    }
    cancelRetry();
    if (
      state.pending.length === 0 &&
      committedHead === null &&
      !imageSweepRequested
    ) {
      if (state.save.kind === "waiting") {
        update((current) => ({ ...current, save: { kind: "idle" } }));
      }
      return Promise.resolve();
    }
    const loop = runSaves().finally(() => {
      if (saveLoop === loop) saveLoop = null;
    });
    saveLoop = loop;
    return loop;
  }

  async function runSaves(): Promise<void> {
    for (;;) {
      saveAgain = false;
      await runOneSave();
      if (disposed || !saveAgain || state.save.kind !== "idle") return;
      if (state.pending.length === 0 && !imageSweepRequested) return;
    }
  }

  function fillCacheFromCommit(synced: SyncedState, inFlight: ChangeSet): void {
    for (const change of inFlight) {
      if (change.kind !== "create-note" && change.kind !== "update-note") {
        continue;
      }
      const content = localContentAt(inFlight, change.path);
      if (content === undefined) continue;
      const node = findNode(synced.tree, change.path);
      if (node?.kind !== "note") continue;
      const previous = state.synced && findNode(state.synced.tree, change.path);
      if (previous?.kind === "note" && previous.blobSha !== node.blobSha) {
        noteContentCache.delete(previous.blobSha);
      }
      noteContentCache.set(node.blobSha, content);
    }
  }

  async function adoptCommittedHead(head: string): Promise<void> {
    const synced = await loadSynced(head);
    committedHead = null;
    fillCacheFromCommit(synced, state.inFlight);
    update((current) => ({ ...current, synced, inFlight: EMPTY_CHANGES }));
    await recheckConflicts();
    await reresolveOpenNote();
  }

  function endImportAttempt(): void {
    if (importInFlight) importNonAtomic = false;
    importInFlight = false;
  }

  async function runOneSave(): Promise<void> {
    update((current) => ({ ...current, save: { kind: "saving" } }));
    let atomicAttempt = false;

    try {
      if (committedHead !== null) {
        await adoptCommittedHead(committedHead);
      }
      if (state.pending.length === 0 && !imageSweepRequested) {
        saveSucceeded();
        return;
      }

      imageSweepInFlight = imageSweepRequested;
      imageSweepRequested = false;
      importInFlight = importPending;
      importPending = false;
      update((current) => ({
        ...current,
        inFlight: current.pending,
        pending: EMPTY_CHANGES,
      }));

      let staleCount = 0;
      for (;;) {
        const attemptSynced = state.synced!;
        const encoded = await encodeChangeSet({
          listing: attemptSynced.listing,
          changeSet: state.inFlight,
          order: attemptSynced.order,
          tags: attemptSynced.tags,
          shares: attemptSynced.shares,
          config: attemptSynced.config,
          images: attemptSynced.images,
          available: availableImages(),
          now: clock.now(),
          keyring,
          device: options.deviceName?.() ?? null,
          ...(imageSweepInFlight
            ? { imageSweep: { maxFiles: MAX_IMAGE_SWEEP_FILES_PER_COMMIT } }
            : {}),
        });
        // A sweep requested while this attempt was encoding joins its commit.
        if (imageSweepRequested) {
          imageSweepInFlight = true;
          imageSweepRequested = false;
          continue;
        }
        if (encoded.changes.length === 0) {
          endImportAttempt();
          update((current) => ({ ...current, inFlight: EMPTY_CHANGES }));
          saveSucceeded();
          return;
        }
        atomicAttempt = importInFlight && !importNonAtomic;
        const availableAt = rateBudget.availableAt(
          atomicAttempt
            ? adapter.commitCost(encoded.changes, { atomic: true })
            : adapter.commitCost(encoded.changes),
        );
        if (availableAt > clock.now()) {
          waitForBudget(availableAt);
          return;
        }
        const result = await adapter.commit({
          parent: attemptSynced.head,
          changes: encoded.changes,
          message: encoded.message,
          keyBoundFiles: keyBoundFilesOf(attemptSynced),
          ...(atomicAttempt ? { atomic: true } : {}),
        });

        if (result.kind === "ok") {
          committedHead = result.head;
          for (const imageId of encoded.consumedImages) {
            pendingImages.delete(imageId);
            restoredImages.delete(imageId);
          }
          endImportAttempt();
          await adoptCommittedHead(result.head);
          saveSucceeded();
          return;
        }

        staleCount++;
        if (staleCount >= MAX_IMMEDIATE_STALE_RETRIES) {
          failAttempt({ kind: "server" });
          return;
        }

        const committed = await mergeWithRemote(attemptSynced);
        if (!committed && imageSweepInFlight) continue;
        if (!committed) {
          clearImageSweep();
          endImportAttempt();
          update((current) => ({ ...current, inFlight: EMPTY_CHANGES }));
          saveSucceeded();
          return;
        }
      }
    } catch (error) {
      if (error instanceof KeyChangedError) {
        stopForGood(KEY_CHANGED);
        return;
      }
      if (isStorageError(error)) {
        if (
          error.kind === "Forbidden" &&
          atomicAttempt &&
          (await blockIfAtomicNeedsSetup())
        ) {
          return;
        }
        if ((await stoppedForGood(error)) !== null) return;
        failAttempt(mapStorageError(error));
        return;
      }
      console.error("Save failed", error);
      failAttempt({ kind: "server" });
    } finally {
      imageSweepInFlight = false;
    }
  }

  function clearImageSweep(): void {
    imageSweepRequested = false;
    imageSweepInFlight = false;
  }

  // A sweep with no changes alongside it is dropped like the startup purge.
  function dropSweepOnly(): boolean {
    if (
      state.inFlight.length > 0 ||
      state.pending.length > 0 ||
      committedHead !== null
    ) {
      return false;
    }
    consecutiveFailures = 0;
    update((current) => ({ ...current, save: { kind: "idle" } }));
    return true;
  }

  // Changes already committed stay in flight so a retry only loads their
  // tree and never commits them twice.
  function returnUncommitted(): void {
    if (committedHead !== null) return;
    importPending ||= importInFlight;
    importInFlight = false;
    update((current) => ({
      ...current,
      pending: appendAll(current.inFlight, current.pending),
      inFlight: EMPTY_CHANGES,
    }));
  }

  function isAutoPurgeOnly(changes: ChangeSet): boolean {
    return (
      changes.length > 0 &&
      changes.every(
        (change) =>
          change.kind === "purge-trash" &&
          change.entryIds.every((id) => autoPurgedIds.has(id)),
      )
    );
  }

  function dropAutoPurge(error: SyncError | null): boolean {
    if (!isAutoPurgeOnly([...state.inFlight, ...state.pending])) return false;
    if (error !== null) console.error("Trash purge failed", error.kind);
    committedHead = null;
    consecutiveFailures = 0;
    update((current) => ({
      ...current,
      inFlight: EMPTY_CHANGES,
      pending: EMPTY_CHANGES,
      save: { kind: "idle" },
    }));
    return true;
  }

  function failAttempt(error: SyncError): void {
    clearImageSweep();
    if (dropAutoPurge(error)) return;
    if (dropSweepOnly()) return;
    if (isOffline()) {
      returnUncommitted();
      update((current) => ({ ...current, save: OFFLINE_WAIT }));
      return;
    }
    if (error.kind === "storageFull" || error.kind === "tooLarge") {
      cancelRetry();
      returnUncommitted();
      update((current) => ({
        ...current,
        save: { kind: "waiting", reason: "failed", retryAt: null, error },
      }));
      return;
    }
    consecutiveFailures++;
    const retryAt = clock.now() + retryDelayMs(error, consecutiveFailures);
    returnUncommitted();
    update((current) => ({
      ...current,
      save: {
        kind: "waiting",
        reason: "failed",
        retryAt,
        error,
      },
    }));
    if (state.save.kind === "waiting") scheduleRetry(retryAt);
  }

  /**
   * Stops the engine for good when an `Unauthorized` failure turns out to be
   * a passphrase change, or a `NotFound` failure a notes repo that no longer
   * exists; resolves the error it stopped with, or null.
   */
  async function stoppedForGood(error: unknown): Promise<SyncError | null> {
    const check = isStorageError(error, "Unauthorized")
      ? { confirm: options.confirmKeyChange, stopWith: KEY_CHANGED }
      : isStorageError(error, "NotFound")
        ? { confirm: options.confirmNotesRepoGone, stopWith: NOTES_REPO_GONE }
        : null;
    if (check?.confirm === undefined) return null;
    let confirmed: boolean;
    try {
      confirmed = await check.confirm();
    } catch {
      confirmed = false;
    }
    if (!confirmed) return null;
    stopForGood(check.stopWith);
    return check.stopWith;
  }

  function stopForGood(error: SyncError): void {
    stopped = true;
    // After the notes repo is gone, these notes may be all this device holds.
    if (error.kind !== "notesRepoGone") noteContentCache.clear();
    autosave.cancel();
    cancelRetry();
    returnUncommitted();
    update((current) => ({
      ...current,
      stopped: error,
      save: {
        kind: "waiting",
        reason: "failed",
        retryAt: null,
        error,
      },
    }));
  }

  function waitForBudget(retryAt: number): void {
    clearImageSweep();
    if (dropAutoPurge(null)) return;
    if (dropSweepOnly()) return;
    returnUncommitted();
    update((current) => ({
      ...current,
      save: {
        kind: "waiting",
        reason: "rateBudget",
        retryAt,
        error: null,
      },
    }));
    if (state.save.kind === "waiting") scheduleRetry(retryAt);
  }

  function touchesPath(change: Change, path: NotePath): boolean {
    switch (change.kind) {
      case "create-note":
      case "update-note":
      case "set-color-tag":
        return notePathEquals(change.path, path);
      case "create-folder":
        return false;
      case "delete-note":
      case "delete-folder":
      case "trash-note":
      case "trash-folder":
        return isAtOrWithin(path, change.path);
      case "rename-note":
      case "rename-folder":
        return isAtOrWithin(path, change.from) || isAtOrWithin(path, change.to);
      case "restore-trash":
        return isAtOrWithin(path, change.to);
      case "purge-trash":
      case "set-order":
      case "set-settings":
      case "add-share":
      case "update-share":
      case "remove-share":
      case "set-share-label":
      case "set-share-auto-update":
        return false;
    }
  }

  // Merges the in-flight change set with the remote head after a stale
  // commit. Returns whether the merged change set still needs committing.
  async function mergeWithRemote(base: SyncedState): Promise<boolean> {
    const head = await adapter.getHead();
    const remote = await loadSynced(head);

    importInFlight ||= importPending;
    importPending = false;
    update((current) => ({
      ...current,
      inFlight: appendAll(current.inFlight, current.pending),
      pending: EMPTY_CHANGES,
    }));

    const mergeResult = await mergeChangeSet({
      base: base.tree,
      remote: remote.tree,
      changeSet: state.inFlight,
      baseTrash: base.trash,
      remoteTrash: remote.trash,
      remoteShares: remote.shares,
      readBaseContent: (path) => readNoteText(base.tree, path),
      readRemoteContent: (path) => readNoteText(remote.tree, path),
    });
    const merged = {
      ...mergeResult,
      changeSet: await cloneRelocatedCopyImages(
        mergeResult.changeSet,
        mergeResult.notices,
        remote.images,
      ),
    };

    const mergedTree = buildWorkingTree(
      remote.tree,
      merged.changeSet,
      remote.trash,
      remote.order,
      remote.tags,
      remote.shares,
    );
    const newConflicts = merged.conflicts.map((conflict) =>
      toHeldConflict(conflict, remote, mergedTree),
    );
    const editedMeanwhile = await readSidesOfPendingEdits(
      base,
      remote,
      merged.changeSet,
    );

    let heldConflicts: readonly HeldConflict[] = [];
    update((current) => {
      const bodies: NoticeBody[] = merged.notices.map((notice) => ({
        kind: "merge",
        notice,
      }));

      // Changes made while the merge ran must not bypass a new conflict:
      // edits of a conflicted note become its local version, structure
      // changes around it are dropped.
      const conflicts = newConflicts.slice();
      const extraPending: Change[] = [];
      const toRebase: Change[] = [];
      for (const change of current.pending) {
        const index = conflicts.findIndex((conflict) =>
          touchesPath(change, conflict.path),
        );
        if (index === -1) {
          const sides =
            change.kind === "update-note"
              ? editedMeanwhile.get(JSON.stringify(change.path))
              : undefined;
          if (change.kind !== "update-note" || sides === undefined) {
            toRebase.push(change);
            continue;
          }
          const result = mergeText(
            sides.base,
            change.content,
            sides.theirs,
            conflictLabels(null),
          );
          if (result.kind === "clean") {
            toRebase.push({ ...change, content: result.text });
          } else {
            conflicts.push(
              toHeldConflict(
                {
                  path: change.path,
                  base: sides.base,
                  mine: change.content,
                  theirs: sides.theirs,
                },
                remote,
                mergedTree,
              ),
            );
          }
        } else if (
          change.kind === "update-note" ||
          change.kind === "create-note"
        ) {
          const conflict = conflicts[index];
          const result = mergeText(
            conflict.base,
            change.content,
            conflict.theirs,
            conflictLabels(conflict.theirsDevice),
          );
          if (result.kind === "clean") {
            conflicts.splice(index, 1);
            extraPending.push({
              kind: "update-note",
              path: conflict.path,
              content: result.text,
            });
          } else {
            conflicts[index] = {
              ...conflict,
              mine: change.content,
              merged: result.text,
            };
          }
        } else {
          bodies.push({ kind: "dropped", change });
        }
      }

      const rebased = rebaseChanges(
        remote.tree,
        merged.changeSet,
        toRebase,
        remote.trash,
        base.tree,
      );
      for (const dropped of rebased.dropped) {
        bodies.push({ kind: "dropped", change: dropped });
      }
      for (const conflict of conflicts) {
        bodies.push({ kind: "conflict", path: conflict.path });
      }
      heldConflicts = conflicts;

      return {
        ...current,
        synced: remote,
        inFlight: merged.changeSet,
        pending: appendAll(rebased.changes, extraPending),
        conflicts:
          conflicts.length === 0
            ? current.conflicts
            : [...current.conflicts, ...conflicts],
        notices: notices(current.notices, bodies),
      };
    });

    for (const conflict of heldConflicts) {
      const node = syncedNoteAt(remote, mergedTree, conflict.path);
      if (node !== undefined) {
        lookUpConflictSource(conflict, remote.head, node.storedPath);
      }
    }

    await recheckConflicts();
    await reresolveOpenNote();

    return state.inFlight.length > 0;
  }

  function noteChangedBetween(
    before: NoteTree,
    after: NoteTree,
    path: NotePath,
  ): boolean {
    const was = findNode(before, path);
    const is = findNode(after, path);
    return (
      was?.kind === "note" && is?.kind === "note" && was.blobSha !== is.blobSha
    );
  }

  // Edits typed while a stale save merged were made on top of the in-flight
  // version, so a note the remote also changed needs its own three-way merge
  // against what the merge is about to commit. Reads both sides of every such
  // note, again until no edit typed during the reads lacks them.
  async function readSidesOfPendingEdits(
    base: SyncedState,
    remote: SyncedState,
    mergedChanges: readonly Change[],
  ): Promise<ReadonlyMap<string, { base: string; theirs: string }>> {
    const sides = new Map<string, { base: string; theirs: string }>();
    for (;;) {
      const missing = state.pending.filter(
        (change): change is Extract<Change, { kind: "update-note" }> =>
          change.kind === "update-note" &&
          !sides.has(JSON.stringify(change.path)) &&
          noteChangedBetween(base.tree, remote.tree, change.path),
      );
      if (missing.length === 0) return sides;
      for (const { path } of missing) {
        sides.set(JSON.stringify(path), {
          base:
            lastContentOf(state.inFlight, path) ??
            (await readNoteText(base.tree, path)),
          theirs:
            lastContentOf(mergedChanges, path) ??
            (await readNoteText(remote.tree, path)),
        });
      }
    }
  }

  function lastContentOf(
    changes: readonly Change[],
    path: NotePath,
  ): string | undefined {
    let content: string | undefined;
    for (const change of changes) {
      if (
        (change.kind === "update-note" || change.kind === "create-note") &&
        notePathEquals(change.path, path)
      ) {
        content = change.content;
      }
    }
    return content;
  }

  function toHeldConflict(
    conflict: Pick<NoteConflict, "path" | "base" | "mine" | "theirs">,
    remote: SyncedState,
    mergedTree: WorkingTree,
  ): HeldConflict {
    const node = syncedNoteAt(remote, mergedTree, conflict.path);
    return {
      path: conflict.path,
      base: conflict.base,
      mine: conflict.mine,
      theirs: conflict.theirs,
      theirsBlobSha: node?.blobSha ?? "",
      theirsDevice: null,
      merged: mergeText(
        conflict.base,
        conflict.mine,
        conflict.theirs,
        conflictLabels(null),
      ).text,
      editing: null,
    };
  }

  function conflictLabels(theirsDevice: string | null): ConflictMarkerLabels {
    return {
      mine: conflictSideLabel("mine", options.deviceName?.() ?? null),
      theirs: conflictSideLabel("theirs", theirsDevice),
    };
  }

  function lookUpConflictSource(
    conflict: HeldConflict,
    head: string,
    storedPath: string,
  ): void {
    void (async () => {
      let device: string | null;
      try {
        const commits = await adapter.listCommits({
          from: head,
          path: storedPath,
          limit: 1,
        });
        if (commits.length === 0) return;
        device = await readDeviceTrailer(
          commits[0].message,
          keyring.contentKey,
        );
      } catch {
        return;
      }
      if (device === null || disposed) return;
      // The conflict may have been resolved or re-merged while the lookup ran.
      const current = conflictAt(conflict.path);
      if (
        current === undefined ||
        current.theirsBlobSha !== conflict.theirsBlobSha
      ) {
        return;
      }
      const updated: HeldConflict = {
        ...current,
        theirsDevice: device,
        merged:
          current.editing === null
            ? mergeText(
                current.base,
                current.mine,
                current.theirs,
                conflictLabels(device),
              ).text
            : current.merged,
      };
      update((latest) => ({
        ...latest,
        conflicts: latest.conflicts.map((held) =>
          held === current ? updated : held,
        ),
      }));
    })();
  }

  function hasLocalWork(): boolean {
    return (
      state.pending.length > 0 ||
      state.inFlight.length > 0 ||
      committedHead !== null
    );
  }

  async function locateOpenNoteRelocation(
    synced: SyncedState,
  ): Promise<Relocation | null> {
    const previous = state.synced;
    const open = state.openNote;
    if (
      previous === null ||
      open?.kind !== "loaded" ||
      conflictAt(open.path) !== undefined ||
      findNode(synced.tree, open.path)?.kind === "note"
    ) {
      return null;
    }
    const to = await locateRemoteRelocation({
      previousTree: previous.tree,
      newTree: synced.tree,
      newHead: synced.head,
      newTrash: synced.trash,
      path: open.path,
      listCommits: (request) => adapter.listCommits(request),
    });
    const stillApplies =
      !disposed &&
      !stopped &&
      !suspended &&
      saveLoop === null &&
      !hasLocalWork() &&
      state.synced === previous &&
      state.openNote !== null &&
      notePathEquals(state.openNote.path, open.path) &&
      conflictAt(open.path) === undefined;
    return to !== null && stillApplies ? { from: open.path, to } : null;
  }

  async function doRefresh(knownHead?: string): Promise<void> {
    update((current) => ({
      ...current,
      refresh: { ...current.refresh, inFlight: true },
    }));

    try {
      const head = knownHead ?? (await adapter.getHead());
      let appliedFrom: OpenNoteState | null | undefined;
      let relocated: Relocation | null = null;

      if (saveLoop === null) {
        if (hasLocalWork()) {
          if (head !== state.synced?.head) void triggerSave();
        } else if (state.synced === null || state.synced.head !== head) {
          const synced = await loadSynced(head);
          const relocation =
            saveLoop === null && !hasLocalWork()
              ? await locateOpenNoteRelocation(synced)
              : null;
          // A save or local change started while the tree loaded is merged
          // by the save instead.
          if (saveLoop === null && !hasLocalWork()) {
            appliedFrom = state.openNote;
            update((current) => ({ ...current, synced }));
            if (relocation !== null) {
              followRelocation(relocation.from, relocation.to);
              relocated = relocation;
            }
            await recheckConflicts();
          } else if (saveLoop === null) {
            void triggerSave();
          }
        }
        await reresolveOpenNote();
        const after = state.openNote;
        if (relocated !== null) {
          const { from, to } = relocated;
          update((current) => ({
            ...current,
            notices: notices(current.notices, [
              { kind: "remote-relocated", from, to },
            ]),
          }));
        } else if (
          appliedFrom?.kind === "loaded" &&
          after?.kind === "loaded" &&
          notePathEquals(appliedFrom.path, after.path) &&
          appliedFrom.content !== after.content &&
          !hasLocalWork()
        ) {
          update((current) => ({
            ...current,
            notices: notices(current.notices, [
              { kind: "remote-updated", path: after.path },
            ]),
          }));
        } else if (
          appliedFrom?.kind === "loaded" &&
          after?.kind === "trashed" &&
          notePathEquals(appliedFrom.path, after.path)
        ) {
          update((current) => ({
            ...current,
            notices: notices(current.notices, [
              {
                kind: "remote-trashed",
                path: after.path,
                entryId: after.entryId,
              },
            ]),
          }));
        }
      }

      update((current) => ({
        ...current,
        refresh: {
          inFlight: false,
          lastError: null,
          lastCompletedAt: clock.now(),
        },
      }));
    } catch (error) {
      if (error instanceof KeyChangedError) stopForGood(KEY_CHANGED);
      const mapped =
        error instanceof KeyChangedError
          ? KEY_CHANGED
          : ((await stoppedForGood(error)) ??
            (isStorageError(error) ? mapStorageError(error) : null));
      if (mapped !== null) {
        update((current) => ({
          ...current,
          refresh: {
            inFlight: false,
            lastError: mapped,
            lastCompletedAt: current.refresh.lastCompletedAt,
          },
        }));
        return;
      }
      update((current) => ({
        ...current,
        refresh: { ...current.refresh, inFlight: false },
      }));
      throw error;
    }
  }

  function refresh(options?: { knownHead?: string }): Promise<void> {
    if (disposed || stopped || suspended) return Promise.resolve();
    if (refreshInFlight !== null) return refreshInFlight;

    const promise = doRefresh(options?.knownHead).finally(() => {
      if (refreshInFlight === promise) {
        refreshInFlight = null;
      }
    });
    refreshInFlight = promise;
    return promise;
  }

  function snapshotNotes(): NotesSnapshot | null {
    const tree = state.workingTree;
    if (disposed || tree === null) return null;

    const resolutions = new Map<string, NoteResolution>();
    function collect(folder: WorkingFolder): void {
      for (const child of folder.children) {
        if (child.kind === "folder") {
          collect(child);
          continue;
        }
        const conflict = conflictAt(child.path);
        resolutions.set(
          JSON.stringify(child.path),
          conflict === undefined
            ? resolveWorkingNote(child.path)
            : { kind: "local", content: conflict.editing ?? conflict.merged },
        );
      }
    }
    collect(tree.root);
    const notesRepoGone = state.stopped?.kind === "notesRepoGone";

    return {
      tree,
      async readNote(path) {
        const resolution = resolutions.get(JSON.stringify(path));
        switch (resolution?.kind) {
          case "local":
            return resolution.content;
          case "blob":
            return notesRepoGone
              ? readHeldNoteBlob(resolution.blobSha)
              : readNoteBlob(resolution.blobSha);
          default:
            throw new Error("No note at the requested path");
        }
      },
    };
  }

  function searchSources(): readonly SearchSource[] {
    const tree = state.workingTree;
    if (tree === null) return [];

    const sources: SearchSource[] = [];
    function collect(folder: WorkingFolder): void {
      for (const child of folder.children) {
        if (child.kind === "folder") {
          collect(child);
          continue;
        }
        const resolution = resolveWorkingNote(child.path);
        if (resolution.kind === "missing" || resolution.kind === "trashed") {
          continue;
        }
        sources.push({
          path: child.path,
          name: child.name,
          colorTag: child.colorTag,
          content:
            resolution.kind === "local"
              ? { kind: "local", text: resolution.content }
              : { kind: "blob", blobSha: resolution.blobSha },
        });
      }
    }
    collect(tree.root);
    return sources;
  }

  function editNote(path: NotePath, content: string): void {
    if (disposed || suspended || state.workingTree === null) return;
    const node = findWorkingNode(state.workingTree, path);
    if (node?.kind !== "note") return;

    const conflict = conflictAt(path);
    if (conflict !== undefined) {
      if (conflict.editing === null) return;
      if (hasConflictMarkers(content)) {
        update((current) => ({
          ...current,
          conflicts: current.conflicts.map((held) =>
            held === conflict ? { ...held, editing: content } : held,
          ),
        }));
        showLocalContent(path, content);
        return;
      }
      update((current) => ({
        ...current,
        conflicts: current.conflicts.filter((held) => held !== conflict),
      }));
    }

    update((current) => ({
      ...current,
      pending: appendChange(current.pending, {
        kind: "update-note",
        path,
        content,
      }),
    }));
    showLocalContent(path, content);
    autosave.noteEdited();
  }

  function applyStructureChange(...changes: Change[]): void {
    update((current) => ({
      ...current,
      pending: appendAll(current.pending, changes),
    }));
    for (const change of changes) {
      switch (change.kind) {
        case "rename-note":
        case "rename-folder":
          followRelocation(change.from, change.to);
          break;
        case "delete-note":
        case "delete-folder":
        case "trash-note":
        case "trash-folder":
          followDelete(change.path);
          break;
        case "create-note":
        case "update-note":
        case "create-folder":
        case "restore-trash":
        case "purge-trash":
        case "set-order":
        case "set-settings":
        case "set-color-tag":
        case "add-share":
        case "update-share":
        case "remove-share":
        case "set-share-label":
        case "set-share-auto-update":
          break;
        default:
          assertNever(change);
      }
    }
    autosave.saveNow();
  }

  function changeSettings(edits: SettingsEdits): void {
    if (disposed || suspended || Object.keys(edits).length === 0) return;
    update((current) => ({
      ...current,
      pending: appendChange(current.pending, {
        kind: "set-settings",
        values: edits,
      }),
    }));
    autosave.saveNow();
  }

  function isConflictedWithin(path: NotePath): boolean {
    return state.conflicts.some((conflict) =>
      isAtOrWithin(conflict.path, path),
    );
  }

  function workingFolderAt(path: NotePath): WorkingFolder | undefined {
    if (state.workingTree === null) return undefined;
    return findWorkingFolder(state.workingTree, path);
  }

  function create(
    kind: "create-note" | "create-folder",
    parent: NotePath,
    name: string,
  ): StructureResult {
    if (disposed || suspended) return failure({ kind: "notFound" });
    const folder = workingFolderAt(parent);
    if (folder === undefined) return failure({ kind: "notFound" });
    const validation = validateIn(folder, name);
    if (!validation.ok) return validation;
    const path = [...parent, validation.name];
    const change: Change =
      kind === "create-note"
        ? { kind, path, content: "" }
        : { kind: "create-folder", path };
    const siblings = childNames(folder);
    const placement =
      kind === "create-note"
        ? state.settings.newNotePlacement
        : state.settings.newFolderPlacement;
    const positioned = positionChange(
      parent,
      siblings,
      validation.name,
      insertionIndex(folder.children, placement),
    );
    applyStructureChange(
      ...(positioned === null ? [change] : [change, positioned]),
    );
    return { ok: true, path };
  }

  // Null when the stored order can't be read, so positions can't be kept.
  function positionChange(
    parent: NotePath,
    siblings: readonly string[],
    name: string,
    index: number,
  ): Extract<Change, { kind: "set-order" }> | null {
    const synced = state.synced;
    if (synced === null || !synced.order.writable) return null;
    const order = buildWorkingState(
      synced.tree,
      [...state.inFlight, ...state.pending],
      synced.trash,
      synced.order,
      synced.tags,
      synced.shares,
    ).order;
    return {
      kind: "set-order",
      parent,
      positions: placementPositions(
        order.folders.get(folderKey(parent)),
        siblings,
        name,
        index,
      ),
    };
  }

  function commandTarget(path: NotePath): WorkingNode | undefined {
    if (
      disposed ||
      suspended ||
      state.workingTree === null ||
      path.length === 0
    ) {
      return undefined;
    }
    return findWorkingNode(state.workingTree, path);
  }

  function rename(path: NotePath, newName: string): StructureResult {
    const node = commandTarget(path);
    if (node === undefined) return failure({ kind: "notFound" });
    if (isConflictedWithin(path)) return failure({ kind: "conflicted" });

    const parent = parentPath(path);
    const folder = workingFolderAt(parent)!;
    const validation = validateIn(folder, newName, node.name);
    if (!validation.ok) return validation;
    const to = [...parent, validation.name];
    if (validation.name === node.name) return { ok: true, path: to };

    applyStructureChange({
      kind: node.kind === "note" ? "rename-note" : "rename-folder",
      from: path,
      to,
    });
    return { ok: true, path: to };
  }

  function move(path: NotePath, newParent: NotePath): StructureResult {
    const node = commandTarget(path);
    if (node === undefined) return failure({ kind: "notFound" });
    const planned = planMove(path, node, newParent);
    if (!planned.ok) return planned;
    applyStructureChange(planned.change);
    return { ok: true, path: planned.change.to };
  }

  function planMove(
    path: NotePath,
    node: WorkingNode,
    newParent: NotePath,
  ):
    | {
        readonly ok: true;
        readonly change: Extract<
          Change,
          { kind: "rename-note" | "rename-folder" }
        >;
      }
    | { readonly ok: false; readonly error: StructureError } {
    if (isConflictedWithin(path))
      return { ok: false, error: { kind: "conflicted" } };
    if (
      notePathEquals(newParent, parentPath(path)) ||
      (node.kind === "folder" && isAtOrWithin(newParent, path))
    ) {
      return { ok: false, error: { kind: "invalidTarget" } };
    }
    const target = workingFolderAt(newParent);
    if (target === undefined) {
      return { ok: false, error: { kind: "notFound" } };
    }
    const validation = validateIn(target, node.name);
    if (!validation.ok) return validation;
    return {
      ok: true,
      change: {
        kind: node.kind === "note" ? "rename-note" : "rename-folder",
        from: path,
        to: [...newParent, node.name],
      },
    };
  }

  function place(
    path: NotePath,
    target: { readonly parent: NotePath; readonly before: string | null },
  ): StructureResult {
    const { synced, workingTree } = state;
    if (
      disposed ||
      suspended ||
      synced === null ||
      workingTree === null ||
      path.length === 0
    ) {
      return failure({ kind: "notFound" });
    }
    const node = findWorkingNode(workingTree, path);
    if (node === undefined) return failure({ kind: "notFound" });
    if (!synced.order.writable) return failure({ kind: "orderUnavailable" });
    const folder = workingFolderAt(target.parent);
    if (folder === undefined) return failure({ kind: "notFound" });

    const sameParent = notePathEquals(target.parent, parentPath(path));
    const changes: Change[] = [];
    if (!sameParent) {
      const planned = planMove(path, node, target.parent);
      if (!planned.ok) return planned;
      changes.push(planned.change);
    }
    const placed = [...target.parent, node.name];

    const currentIndex = sameParent
      ? folder.children.findIndex((child) => child.name === node.name)
      : -1;
    const siblings = childNames(folder, sameParent ? node.name : undefined);
    const index =
      target.before === null
        ? siblings.length
        : sameParent && target.before === node.name
          ? currentIndex
          : siblings.indexOf(target.before);
    if (index === -1) return failure({ kind: "notFound" });
    if (sameParent && index === currentIndex) return { ok: true, path: placed };

    changes.push({
      ...positionChange(target.parent, siblings, node.name, index)!,
      moved: node.name,
    });
    applyStructureChange(...changes);
    return { ok: true, path: placed };
  }

  function setColorTag(
    path: NotePath,
    color: ColorTag | null,
  ): StructureResult {
    const { synced, workingTree } = state;
    if (
      disposed ||
      suspended ||
      synced === null ||
      workingTree === null ||
      path.length === 0
    ) {
      return failure({ kind: "notFound" });
    }
    const node = findWorkingNode(workingTree, path);
    if (node?.kind !== "note") return failure({ kind: "notFound" });
    if (!synced.tags.writable) return failure({ kind: "tagsUnavailable" });
    if (node.colorTag === color) return { ok: true, path };

    update((current) => {
      const next = appendChange(current.pending, {
        kind: "set-color-tag",
        path,
        color,
      });
      const withoutLast = next.slice(0, -1);
      const before = buildWorkingState(
        synced.tree,
        [...current.inFlight, ...withoutLast],
        synced.trash,
        synced.order,
        synced.tags,
        synced.shares,
      ).tree;
      const previous = findWorkingNode(before, path);
      const returnsToSaved =
        previous?.kind === "note" && previous.colorTag === color;
      return { ...current, pending: returnsToSaved ? withoutLast : next };
    });
    autosave.noteEdited();
    return { ok: true, path };
  }

  function addShare(entry: ShareEntry): ShareChangeResult {
    const { synced, workingTree } = state;
    if (
      disposed ||
      suspended ||
      synced === null ||
      workingTree === null ||
      entry.note.state !== "active" ||
      findWorkingNode(workingTree, entry.note.path)?.kind !== "note"
    ) {
      return { ok: false, error: { kind: "notFound" } };
    }
    if (!synced.shares.writable) {
      return { ok: false, error: { kind: "sharesUnavailable" } };
    }
    applyStructureChange({ kind: "add-share", entry });
    return { ok: true };
  }

  function removeShare(id: string): ShareChangeResult {
    const { synced, workingTree, shares } = state;
    if (
      disposed ||
      suspended ||
      synced === null ||
      workingTree === null ||
      shares === null
    ) {
      return { ok: false, error: { kind: "notFound" } };
    }
    if (!synced.shares.writable) {
      return { ok: false, error: { kind: "sharesUnavailable" } };
    }
    if (!shares.entries.has(id)) return { ok: true };
    applyStructureChange({ kind: "remove-share", id });
    return { ok: true };
  }

  function setShareLabel(id: string, label: string | null): ShareChangeResult {
    const { synced, workingTree, shares } = state;
    if (
      disposed ||
      suspended ||
      synced === null ||
      workingTree === null ||
      shares === null
    ) {
      return { ok: false, error: { kind: "notFound" } };
    }
    if (!synced.shares.writable) {
      return { ok: false, error: { kind: "sharesUnavailable" } };
    }
    const entry = shares.entries.get(id);
    if (entry === undefined) return { ok: false, error: { kind: "notFound" } };
    if (entry.label === label) return { ok: true };
    applyStructureChange({ kind: "set-share-label", id, label });
    return { ok: true };
  }

  function setShareAutoUpdate(
    id: string,
    autoUpdate: boolean,
  ): ShareChangeResult {
    const { synced, workingTree, shares } = state;
    if (
      disposed ||
      suspended ||
      synced === null ||
      workingTree === null ||
      shares === null
    ) {
      return { ok: false, error: { kind: "notFound" } };
    }
    if (!synced.shares.writable) {
      return { ok: false, error: { kind: "sharesUnavailable" } };
    }
    const entry = shares.entries.get(id);
    if (entry === undefined) return { ok: false, error: { kind: "notFound" } };
    if (entry.autoUpdate === autoUpdate) return { ok: true };
    applyStructureChange({ kind: "set-share-auto-update", id, autoUpdate });
    return { ok: true };
  }

  function updateShare(entry: ShareEntry): ShareChangeResult {
    const { synced, workingTree, shares } = state;
    if (
      disposed ||
      suspended ||
      synced === null ||
      workingTree === null ||
      shares === null
    ) {
      return { ok: false, error: { kind: "notFound" } };
    }
    if (!synced.shares.writable) {
      return { ok: false, error: { kind: "sharesUnavailable" } };
    }
    if (
      !shares.entries.has(entry.id) ||
      entry.note.state !== "active" ||
      findWorkingNode(workingTree, entry.note.path)?.kind !== "note"
    ) {
      return { ok: false, error: { kind: "notFound" } };
    }
    applyStructureChange({ kind: "update-share", entry });
    return { ok: true };
  }

  function deleteItem(path: NotePath): StructureResult {
    const node = commandTarget(path);
    if (node === undefined) return failure({ kind: "notFound" });
    if (isConflictedWithin(path)) return failure({ kind: "conflicted" });
    if (node.kind === "folder" && node.children.length === 0) {
      applyStructureChange({ kind: "delete-folder", path });
      return { ok: true, path };
    }
    const entryId = createTrashEntryId(clock.now(), path.length);
    applyStructureChange(
      node.kind === "note"
        ? { kind: "trash-note", path, entryId }
        : { kind: "trash-folder", path, entryId },
    );
    return { ok: true, path, trashEntryId: entryId };
  }

  function readableTrashEntry(
    entryId: string,
  ): ReadableWorkingTrashEntry | undefined {
    if (disposed || suspended || state.trash === null) return undefined;
    const entry = findWorkingTrashEntry(state.trash, entryId);
    if (
      entry === undefined ||
      entry.undecryptable ||
      isExpired(entry, clock.now())
    ) {
      return undefined;
    }
    return entry;
  }

  // Puts a just-trashed item back where it was. A trash change that has not
  // left the pending queue is dropped, leaving no trace in the history.
  function undoTrash(entryId: string): StructureResult {
    const entry = readableTrashEntry(entryId);
    if (entry === undefined) return failure({ kind: "notFound" });
    const originalParent = parentPath(entry.originalPath);

    const index = state.pending.findIndex(
      (change) =>
        (change.kind === "trash-note" || change.kind === "trash-folder") &&
        change.entryId === entryId,
    );
    const droppable =
      index !== -1 &&
      state.pending
        .slice(index + 1)
        .every((change) => change.kind === "update-note");
    if (!droppable) return restoreRecreatingParents(entry, originalParent);

    const target = workingFolderAt(originalParent);
    if (target === undefined) return failure({ kind: "notFound" });
    const validation = validateIn(target, entry.tree.name);
    if (!validation.ok) return validation;
    update((current) => ({
      ...current,
      pending: current.pending.filter((_, i) => i !== index),
    }));
    return { ok: true, path: entry.originalPath };
  }

  function restoreRecreatingParents(
    entry: ReadableWorkingTrashEntry,
    originalParent: NotePath,
  ): StructureResult {
    const missing: NotePath[] = [];
    let existing = originalParent;
    while (existing.length > 0 && workingFolderAt(existing) === undefined) {
      if (findWorkingNode(state.workingTree!, existing) !== undefined) {
        return failure({
          kind: "invalidName",
          error: { kind: "duplicate" },
        });
      }
      missing.unshift(existing);
      existing = parentPath(existing);
    }
    if (missing.length === 0)
      return moveFromTrash(entry.id, [], originalParent);

    const item = findTrashItem(entry, []);
    if (item === undefined) return failure({ kind: "notFound" });
    const to = [...originalParent, item.name];
    const changes: Change[] = [
      ...missing.map((path): Change => ({ kind: "create-folder", path })),
      {
        kind: "restore-trash",
        entryId: entry.id,
        subPath: [],
        target: item.kind,
        to,
      },
    ];
    update((current) => ({
      ...current,
      pending: changes.reduce(appendChange, current.pending),
    }));
    autosave.saveNow();
    return { ok: true, path: to };
  }

  function moveFromTrash(
    entryId: string,
    subPath: NotePath,
    newParent: NotePath,
  ): StructureResult {
    const entry = readableTrashEntry(entryId);
    if (entry === undefined) return failure({ kind: "notFound" });
    const item = findTrashItem(entry, subPath);
    if (item === undefined) return failure({ kind: "notFound" });
    const target = workingFolderAt(newParent);
    if (target === undefined) return failure({ kind: "notFound" });
    const validation = validateIn(target, item.name);
    if (!validation.ok) return validation;
    const to = [...newParent, item.name];
    applyStructureChange({
      kind: "restore-trash",
      entryId,
      subPath,
      target: item.kind,
      to,
    });
    return { ok: true, path: to };
  }

  function purge(entryIds: readonly string[]): void {
    if (disposed || suspended || state.trash === null) return;
    const trash = state.trash;
    const known = entryIds.filter(
      (id) => findWorkingTrashEntry(trash, id) !== undefined,
    );
    if (known.length === 0) return;
    applyStructureChange({ kind: "purge-trash", entryIds: known });
  }

  // Expired entries are purged too, even undecryptable ones, since the
  // startup purge would remove them anyway.
  function emptyTrash(): void {
    if (state.trash === null) return;
    const now = clock.now();
    purge(
      state.trash
        .filter((entry) => !entry.undecryptable || isExpired(entry, now))
        .map((entry) => entry.id),
    );
  }

  // Best-effort startup housekeeping: at most one bounded purge commit per
  // engine, only while the rate budget has room to spare.
  function purgeExpiredTrash(): void {
    if (disposed || stopped || suspended || purgeAttempted) return;
    purgeAttempted = true;
    const { synced, trash } = state;
    if (synced === null || trash === null || state.refresh.lastError !== null) {
      return;
    }
    const budgetAt = rateBudget.availableAt(
      adapter.commitCost([]) + TRASH_PURGE_HEADROOM,
    );
    if (budgetAt > clock.now()) return;
    const [batch] = selectExpired(synced.trash, clock.now(), options.purgeCaps);
    if (batch === undefined) return;
    const entryIds = batch
      .map((entry) => entry.id)
      .filter((id) => findWorkingTrashEntry(trash, id) !== undefined);
    if (entryIds.length === 0) return;
    for (const id of entryIds) autoPurgedIds.add(id);
    update((current) => ({
      ...current,
      pending: appendChange(current.pending, {
        kind: "purge-trash",
        entryIds,
      }),
    }));
    autosave.saveNow();
  }

  function sweepOrphanImages(): void {
    if (disposed || stopped || suspended || imageSweepAttempted) return;
    imageSweepAttempted = true;
    const { synced } = state;
    if (
      synced === null ||
      state.refresh.lastError !== null ||
      !synced.images.writable
    ) {
      return;
    }
    const imagePrefix = `${IMAGES_DIR}/`;
    const sweep = planImageSweep(
      synced.images,
      synced.listing
        .filter(
          (entry) => entry.type === "blob" && entry.path.startsWith(imagePrefix),
        )
        .map((entry) => entry.path),
      clock.now(),
      MAX_IMAGE_SWEEP_FILES_PER_COMMIT,
    );
    if (
      sweep.deletes.length === 0 &&
      serializeImageIndex(sweep.index) === serializeImageIndex(synced.images)
    ) {
      return;
    }
    const budgetAt = rateBudget.availableAt(
      adapter.commitCost([]) + IMAGE_SWEEP_HEADROOM,
    );
    if (budgetAt > clock.now()) return;
    imageSweepRequested = true;
    autosave.saveNow();
  }

  function flushResult(): FlushResult {
    const count = state.syncStates.unsavedCount;
    return count === 0 ? { kind: "saved" } : { kind: "unsaved", count };
  }

  async function flush(): Promise<FlushResult> {
    autosave.cancel();
    const save = state.save;
    if (stopped || (save.kind === "waiting" && save.reason === "rateBudget")) {
      return flushResult();
    }
    await triggerSave(true);
    return flushResult();
  }

  // The browser's offline signal is reliable but its online one is not, so
  // the probe can only demote to offline; only setOnline(true) promotes.
  function isOffline(): boolean {
    if (state.online && !isOnline()) {
      update((current) => ({ ...current, online: false }));
    }
    return !state.online;
  }

  // Retrying on a timer cannot help, but the user's next edit may follow
  // freed space or a smaller change, so autosave may try again.
  function isNonRetryingWait(save: SaveStatus): boolean {
    return (
      save.kind === "waiting" &&
      save.reason === "failed" &&
      (save.error?.kind === "storageFull" || save.error?.kind === "tooLarge")
    );
  }

  function isBlockedWait(save: SaveStatus): boolean {
    return (
      save.kind === "waiting" &&
      save.reason === "failed" &&
      save.retryAt === null
    );
  }

  function waitOffline(): void {
    if (isBlockedWait(state.save)) return;
    cancelRetry();
    if (state.pending.length > 0 || committedHead !== null) {
      if (state.save !== OFFLINE_WAIT) {
        update((current) => ({ ...current, save: OFFLINE_WAIT }));
      }
    } else if (state.save.kind === "waiting") {
      update((current) => ({ ...current, save: { kind: "idle" } }));
    }
  }

  function setOnline(online: boolean): void {
    if (disposed || state.online === online) return;
    update((current) => ({ ...current, online }));
    const save = state.save;
    if (!online) {
      if (
        save.kind === "waiting" &&
        save.reason === "failed" &&
        save.retryAt !== null
      ) {
        cancelRetry();
        update((current) => ({ ...current, save: OFFLINE_WAIT }));
      }
      return;
    }
    if (save.kind === "waiting" && save.reason === "offline") {
      void triggerSave(true);
    }
  }

  function retryNow(): void {
    const save = state.save;
    if (save.kind === "waiting" && save.reason === "failed") {
      void triggerSave(true);
    }
  }

  function resolveConflict(
    path: NotePath,
    resolution: ConflictResolution,
  ): void {
    const conflict = conflictAt(path);
    if (disposed || suspended || conflict === undefined) return;

    switch (resolution) {
      case "keepMine":
        update((current) => ({
          ...current,
          conflicts: current.conflicts.filter((held) => held !== conflict),
        }));
        appendRebased({ kind: "update-note", path, content: conflict.mine });
        void reresolveOpenNote();
        autosave.noteEdited();
        return;
      case "keepTheirs":
        update((current) => ({
          ...current,
          conflicts: current.conflicts.filter((held) => held !== conflict),
          notices: notices(current.notices, [
            {
              kind: "kept-other-version",
              path,
              device: conflict.theirsDevice,
            },
          ]),
        }));
        void reresolveOpenNote();
        return;
      case "editMerged":
        update((current) => ({
          ...current,
          conflicts: current.conflicts.map((held) =>
            held === conflict ? { ...held, editing: conflict.merged } : held,
          ),
        }));
        showLocalContent(path, conflict.merged);
        return;
    }
  }

  async function importChanges(changes: ChangeSet): Promise<ImportResult> {
    if (disposed || stopped || suspended || state.synced === null) {
      return { ok: false, reason: "unavailable" };
    }
    if (hasLocalWork() || saveLoop !== null) {
      await flush();
      if (disposed || stopped) return { ok: false, reason: "unavailable" };
      if (hasLocalWork()) return { ok: false, reason: "unsaved" };
    }
    if (changes.length === 0) return { ok: true };
    const synced = state.synced!;
    try {
      buildWorkingState(
        synced.tree,
        [...state.inFlight, ...changes],
        synced.trash,
        synced.order,
        synced.tags,
        synced.shares,
      );
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return { ok: false, reason: "outdated" };
    }
    importPending = true;
    update((current) => ({ ...current, pending: [...changes] }));
    autosave.cancel();
    void triggerSave(true);
    return { ok: true };
  }

  function suspend(): boolean {
    if (
      disposed ||
      stopped ||
      suspended ||
      state.synced === null ||
      saveLoop !== null ||
      hasLocalWork() ||
      state.conflicts.length > 0 ||
      state.atomicBlocked !== null
    ) {
      return false;
    }
    suspended = true;
    autosave.cancel();
    cancelRetry();
    update((current) => ({ ...current, suspended: true }));
    return true;
  }

  function resume(): void {
    if (!suspended) return;
    suspended = false;
    update((current) => ({ ...current, suspended: false }));
  }

  function dismissNotice(id: number): void {
    update((current) => ({
      ...current,
      notices: current.notices.filter((notice) => notice.id !== id),
    }));
  }

  function dispose(): void {
    disposed = true;
    noteContentCache.clear();
    pendingImages.clear();
    restoredImages.clear();
    autosave.dispose();
    cancelRetry();
    subscribers.clear();
  }

  function subscribe(run: (state: SyncEngineState) => void): () => void {
    run(state);
    if (disposed) return () => {};
    subscribers.add(run);
    return () => {
      subscribers.delete(run);
    };
  }

  return {
    getState: () => state,
    subscribe,
    refresh,
    restoreCached,
    openNote,
    editNote,
    createNote: (parent, name) => create("create-note", parent, name),
    createFolder: (parent, name) => create("create-folder", parent, name),
    rename,
    move,
    place,
    delete: deleteItem,
    setColorTag,
    addShare,
    removeShare,
    setShareLabel,
    setShareAutoUpdate,
    updateShare,
    moveFromTrash,
    undoTrash,
    deleteFromTrash: purge,
    emptyTrash,
    purgeExpiredTrash,
    sweepOrphanImages,
    flush,
    retryNow,
    hasLocalWork: () => hasLocalWork() || saveLoop !== null,
    setOnline,
    resolveConflict,
    changeSettings,
    dismissNotice,
    addPendingImage,
    getPendingImage: (imageId) => pendingImages.get(imageId),
    addRestoredImages,
    getRestoredImageSha: (imageId) => restoredImages.get(imageId),
    cloneImage,
    snapshotNotes,
    searchSources,
    readNoteText: readNoteBlob,
    readCachedNoteText,
    referencedBlobShas,
    importChanges,
    atomicCommitSupport,
    enableAtomicCommits,
    saveImportWithoutAtomic,
    suspend,
    resume,
    dispose,
  };
}
