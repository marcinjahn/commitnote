import type { Change, ChangeSet, NotePath } from "../changes/change";
import {
  isAtOrWithin,
  isWithinFolder,
  notePathEquals,
  parentPath,
} from "../changes/change";
import {
  applyChangeToOrder,
  EMPTY_ORDER,
  siblingComparator,
  type OrderIndex,
} from "../order/order-index";
import { parseTrashEntryId } from "../trash/trash-entry-id";
import type { TrashEntry } from "../trash/trash-index";
import { findRemoteRename, relocateShareEntry } from "../merge/remote-rename";
import type { ColorTag } from "../tags/color-tag";
import {
  applyChangeToTags,
  colorTagOf,
  trashedColorTagOf,
  EMPTY_TAGS,
  type TagIndex,
} from "../tags/tag-index";
import type { NoteTree, TreeNode } from "../tree/note-tree";
import {
  applyChangeToShares,
  EMPTY_SHARES,
  isNoteShared,
  type ShareIndex,
} from "../share/share-index";
import type { WorkingTrashEntry } from "./working-trash";

export interface WorkingNote {
  readonly kind: "note";
  readonly name: string;
  readonly path: NotePath;
  readonly syncedPath: NotePath | null;
  readonly colorTag: ColorTag | null;
  readonly shared: boolean;
  /** Set for a note restored from a committed trash entry: its content is this blob. */
  readonly trashBlobSha?: string;
}

export interface WorkingFolder {
  readonly kind: "folder";
  readonly name: string;
  readonly path: NotePath;
  readonly children: readonly WorkingNode[];
}

export type WorkingNode = WorkingNote | WorkingFolder;

export interface WorkingTree {
  readonly root: WorkingFolder;
}

export interface WorkingState {
  readonly tree: WorkingTree;
  readonly trash: readonly WorkingTrashEntry[];
  readonly order: OrderIndex;
  readonly tags: TagIndex;
  readonly shares: ShareIndex;
}

interface MutNote {
  readonly kind: "note";
  name: string;
  path: NotePath;
  syncedPath: NotePath | null;
  trashBlobSha: string | null;
}

interface MutFolder {
  readonly kind: "folder";
  name: string;
  path: NotePath;
  readonly children: Map<string, MutTreeNode>;
}

type MutTreeNode = MutNote | MutFolder;

type MutTrashEntry =
  | {
      readonly id: string;
      readonly deletedAt: number;
      readonly undecryptable: false;
      readonly synced: boolean;
      readonly kind: "note" | "folder";
      readonly originalPath: NotePath;
      readonly node: MutTreeNode;
    }
  | {
      readonly id: string;
      readonly deletedAt: number;
      readonly undecryptable: true;
      readonly synced: true;
    };

interface MutState {
  readonly root: MutFolder;
  readonly trash: Map<string, MutTrashEntry>;
  order: OrderIndex;
  tags: TagIndex;
  shares: ShareIndex;
}

function assertNever(value: never): never {
  throw new Error(`Unexpected value: ${String(value)}`);
}

function cloneNode(node: TreeNode, fromTrash: boolean): MutTreeNode {
  if (node.kind === "note") {
    return {
      kind: "note",
      name: node.name,
      path: node.path,
      syncedPath: fromTrash ? null : node.path,
      trashBlobSha: fromTrash ? node.blobSha : null,
    };
  }
  const children = new Map<string, MutTreeNode>();
  for (const child of node.children) {
    children.set(child.name, cloneNode(child, fromTrash));
  }
  return { kind: "folder", name: node.name, path: node.path, children };
}

function initialState(
  synced: NoteTree,
  syncedTrash: readonly TrashEntry[],
  syncedOrder: OrderIndex = EMPTY_ORDER,
  syncedTags: TagIndex = EMPTY_TAGS,
  syncedShares: ShareIndex = EMPTY_SHARES,
): MutState {
  const trash = new Map<string, MutTrashEntry>();
  for (const entry of syncedTrash) {
    trash.set(
      entry.id,
      entry.undecryptable
        ? {
            id: entry.id,
            deletedAt: entry.deletedAt,
            undecryptable: true,
            synced: true,
          }
        : {
            id: entry.id,
            deletedAt: entry.deletedAt,
            undecryptable: false,
            synced: true,
            kind: entry.kind,
            originalPath: entry.originalPath,
            node: cloneNode(entry.tree, true),
          },
    );
  }
  return {
    root: cloneNode(synced.root, false) as MutFolder,
    trash,
    order: syncedOrder,
    tags: syncedTags,
    shares: syncedShares,
  };
}

function findWithParent(
  start: MutTreeNode,
  path: NotePath,
): { node: MutTreeNode; parent: MutFolder | undefined } | undefined {
  let node = start;
  let parent: MutFolder | undefined;
  for (const name of path) {
    if (node.kind !== "folder") return undefined;
    const next = node.children.get(name);
    if (next === undefined) return undefined;
    parent = node;
    node = next;
  }
  return { node, parent };
}

function findMutNode(root: MutFolder, path: NotePath): MutTreeNode | undefined {
  return findWithParent(root, path)?.node;
}

function findMutFolder(root: MutFolder, path: NotePath): MutFolder | undefined {
  const node = findMutNode(root, path);
  return node?.kind === "folder" ? node : undefined;
}

function newMutNote(path: NotePath): MutNote {
  return {
    kind: "note",
    name: path[path.length - 1],
    path,
    syncedPath: null,
    trashBlobSha: null,
  };
}

function newMutFolder(path: NotePath): MutFolder {
  return {
    kind: "folder",
    name: path[path.length - 1],
    path,
    children: new Map(),
  };
}

function relocate(node: MutTreeNode, newPath: NotePath): void {
  node.name = newPath[newPath.length - 1];
  node.path = newPath;
  if (node.kind === "folder") {
    for (const child of node.children.values()) {
      relocate(child, [...newPath, child.name]);
    }
  }
}

function invalidChange(): never {
  throw new RangeError("Change is invalid for this working tree");
}

function applyChangeOrThrow(state: MutState, change: Change): void {
  applyTreeChangeOrThrow(state, change);
  state.order = applyChangeToOrder(state.order, change);
  state.tags = applyChangeToTags(state.tags, change);
  state.shares = applyChangeToShares(state.shares, change);
}

function applyTreeChangeOrThrow(state: MutState, change: Change): void {
  const root = state.root;
  switch (change.kind) {
    case "create-folder":
    case "create-note": {
      const parent = findMutFolder(root, parentPath(change.path));
      const name = change.path[change.path.length - 1];
      if (parent === undefined || parent.children.has(name)) {
        invalidChange();
      }
      parent.children.set(
        name,
        change.kind === "create-note"
          ? newMutNote(change.path)
          : newMutFolder(change.path),
      );
      return;
    }
    case "update-note": {
      const node = findMutNode(root, change.path);
      if (node === undefined || node.kind !== "note") invalidChange();
      return;
    }
    case "delete-note":
    case "delete-folder": {
      const kind = change.kind === "delete-note" ? "note" : "folder";
      const node = findMutNode(root, change.path);
      if (node === undefined || node.kind !== kind) invalidChange();
      const parent = findMutFolder(root, parentPath(change.path))!;
      parent.children.delete(node.name);
      return;
    }
    case "rename-note":
    case "rename-folder": {
      const kind = change.kind === "rename-note" ? "note" : "folder";
      const source = findMutNode(root, change.from);
      const targetParent = findMutFolder(root, parentPath(change.to));
      const targetName = change.to[change.to.length - 1];
      if (
        source === undefined ||
        source.kind !== kind ||
        targetParent === undefined ||
        targetParent.children.has(targetName) ||
        (kind === "folder" && isAtOrWithin(change.to, change.from))
      ) {
        invalidChange();
      }
      const sourceParent = findMutFolder(root, parentPath(change.from))!;
      sourceParent.children.delete(source.name);
      relocate(source, change.to);
      targetParent.children.set(targetName, source);
      return;
    }
    case "trash-note":
    case "trash-folder": {
      const kind = change.kind === "trash-note" ? "note" : "folder";
      const node =
        change.path.length === 0 ? undefined : findMutNode(root, change.path);
      const parsed = parseTrashEntryId(change.entryId);
      if (
        node === undefined ||
        node.kind !== kind ||
        parsed === null ||
        parsed.depth !== change.path.length ||
        state.trash.has(change.entryId)
      ) {
        invalidChange();
      }
      findMutFolder(root, parentPath(change.path))!.children.delete(node.name);
      state.trash.set(change.entryId, {
        id: change.entryId,
        deletedAt: parsed.deletedAt,
        undecryptable: false,
        synced: false,
        kind,
        originalPath: change.path,
        node,
      });
      return;
    }
    case "restore-trash": {
      const entry = state.trash.get(change.entryId);
      if (entry === undefined || entry.undecryptable || change.to.length === 0) {
        invalidChange();
      }
      const found = findWithParent(entry.node, change.subPath);
      const targetParent = findMutFolder(root, parentPath(change.to));
      const targetName = change.to[change.to.length - 1];
      if (
        found === undefined ||
        found.node.kind !== change.target ||
        targetParent === undefined ||
        targetParent.children.has(targetName)
      ) {
        invalidChange();
      }
      if (found.parent === undefined) {
        state.trash.delete(entry.id);
      } else {
        found.parent.children.delete(found.node.name);
      }
      relocate(found.node, change.to);
      targetParent.children.set(targetName, found.node);
      return;
    }
    case "purge-trash":
      for (const entryId of change.entryIds) {
        state.trash.delete(entryId);
      }
      return;
    case "set-order": {
      const parent = findMutFolder(root, change.parent);
      if (
        parent === undefined ||
        change.positions.some(({ name }) => !parent.children.has(name))
      ) {
        invalidChange();
      }
      return;
    }
    case "set-settings":
    case "add-share":
    case "update-share":
    case "remove-share":
    case "set-share-label":
    case "set-share-auto-update":
      return;
    case "set-color-tag":
      if (findMutNode(root, change.path)?.kind !== "note") invalidChange();
      return;
    default:
      assertNever(change);
  }
}

interface NoteLookups {
  readonly tagOf: (path: NotePath) => ColorTag | null;
  readonly sharedOf: (path: NotePath) => boolean;
}

function finalizeNote(note: MutNote, lookups: NoteLookups): WorkingNote {
  const base: WorkingNote = {
    kind: "note",
    name: note.name,
    path: note.path,
    syncedPath: note.syncedPath,
    colorTag: lookups.tagOf(note.path),
    shared: lookups.sharedOf(note.path),
  };
  return note.trashBlobSha === null
    ? base
    : { ...base, trashBlobSha: note.trashBlobSha };
}

function finalize(
  folder: MutFolder,
  order: OrderIndex,
  lookups: NoteLookups,
): WorkingFolder {
  const sorted = [...folder.children.values()].sort(
    siblingComparator(order, folder.path),
  );
  return {
    kind: "folder",
    name: folder.name,
    path: folder.path,
    children: sorted.map((child) =>
      child.kind === "folder"
        ? finalize(child, order, lookups)
        : finalizeNote(child, lookups),
    ),
  };
}

function finalizeTrash(
  trash: ReadonlyMap<string, MutTrashEntry>,
  tags: TagIndex,
): WorkingTrashEntry[] {
  return [...trash.values()]
    .sort(
      (a, b) =>
        a.deletedAt - b.deletedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )
    .map((entry) => {
      if (entry.undecryptable) return entry;
      const lookups: NoteLookups = {
        tagOf: (path) =>
          trashedColorTagOf(
            tags,
            entry.id,
            path.slice(entry.originalPath.length),
          ),
        sharedOf: () => false,
      };
      return {
        id: entry.id,
        deletedAt: entry.deletedAt,
        undecryptable: false,
        synced: entry.synced,
        kind: entry.kind,
        originalPath: entry.originalPath,
        tree:
          entry.node.kind === "folder"
            ? finalize(entry.node, EMPTY_ORDER, lookups)
            : finalizeNote(entry.node, lookups),
      };
    });
}

export function buildWorkingState(
  synced: NoteTree,
  changes: ChangeSet,
  syncedTrash: readonly TrashEntry[] = [],
  syncedOrder: OrderIndex = EMPTY_ORDER,
  syncedTags: TagIndex = EMPTY_TAGS,
  syncedShares: ShareIndex = EMPTY_SHARES,
): WorkingState {
  const state = initialState(
    synced,
    syncedTrash,
    syncedOrder,
    syncedTags,
    syncedShares,
  );
  for (const change of changes) {
    applyChangeOrThrow(state, change);
  }
  return {
    tree: {
      root: finalize(state.root, state.order, {
        tagOf: (path) => colorTagOf(state.tags, path),
        sharedOf: (path) => isNoteShared(state.shares, path),
      }),
    },
    trash: finalizeTrash(state.trash, state.tags),
    order: state.order,
    tags: state.tags,
    shares: state.shares,
  };
}

export function buildWorkingTree(
  synced: NoteTree,
  changes: ChangeSet,
  syncedTrash: readonly TrashEntry[] = [],
  syncedOrder: OrderIndex = EMPTY_ORDER,
  syncedTags: TagIndex = EMPTY_TAGS,
  syncedShares: ShareIndex = EMPTY_SHARES,
): WorkingTree {
  return buildWorkingState(
    synced,
    changes,
    syncedTrash,
    syncedOrder,
    syncedTags,
    syncedShares,
  ).tree;
}

export function findWorkingNode(
  tree: WorkingTree,
  path: NotePath,
): WorkingNode | undefined {
  let current: WorkingNode = tree.root;
  for (const name of path) {
    if (current.kind !== "folder") return undefined;
    const next: WorkingNode | undefined = current.children.find(
      (child) => child.name === name,
    );
    if (next === undefined) return undefined;
    current = next;
  }
  return current;
}

export function findWorkingFolder(
  tree: WorkingTree,
  path: NotePath,
): WorkingFolder | undefined {
  const node = findWorkingNode(tree, path);
  return node?.kind === "folder" ? node : undefined;
}

function touchesPath(change: Change, path: NotePath): boolean {
  switch (change.kind) {
    case "delete-note":
    case "delete-folder":
    case "trash-note":
    case "trash-folder":
      return isAtOrWithin(path, change.path);
    case "rename-note":
    case "rename-folder":
      return (
        isAtOrWithin(path, change.from) || isAtOrWithin(path, change.to)
      );
    case "restore-trash":
      return isAtOrWithin(path, change.to);
    case "set-color-tag":
      return notePathEquals(change.path, path);
    case "create-note":
    case "update-note":
    case "create-folder":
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

// A later position of an item replaces its earlier one, as long as no
// structural change in between could have given the name to another item.
function appendSetOrder(
  changes: ChangeSet,
  change: Extract<Change, { kind: "set-order" }>,
): ChangeSet {
  const names = new Set(change.positions.map(({ name }) => name));
  const updated = changes.slice();
  for (let i = updated.length - 1; i >= 0; i--) {
    const existing = updated[i];
    if (existing.kind === "update-note") continue;
    if (existing.kind !== "set-order") break;
    if (!notePathEquals(existing.parent, change.parent)) continue;
    const positions = existing.positions.filter(({ name }) => !names.has(name));
    if (positions.length === 0) updated.splice(i, 1);
    else updated[i] = { ...existing, positions };
  }
  return [...updated, change];
}

function appendSetColorTag(
  changes: ChangeSet,
  change: Extract<Change, { kind: "set-color-tag" }>,
): ChangeSet {
  const updated = changes.slice();
  for (let i = updated.length - 1; i >= 0; i--) {
    const existing = updated[i];
    if (
      existing.kind === "update-note" ||
      existing.kind === "set-order" ||
      existing.kind === "set-settings"
    ) {
      continue;
    }
    if (existing.kind !== "set-color-tag") break;
    if (notePathEquals(existing.path, change.path)) {
      updated.splice(i, 1);
      break;
    }
  }
  return [...updated, change];
}

export function appendChange(changes: ChangeSet, change: Change): ChangeSet {
  if (change.kind === "set-order") return appendSetOrder(changes, change);
  if (change.kind === "set-color-tag") return appendSetColorTag(changes, change);
  if (change.kind === "set-settings") {
    let values = change.values;
    const others: Change[] = [];
    for (const existing of changes) {
      if (existing.kind === "set-settings") {
        values = { ...existing.values, ...values };
      } else {
        others.push(existing);
      }
    }
    return [...others, { kind: "set-settings", values }];
  }
  if (change.kind === "update-note") {
    for (let i = changes.length - 1; i >= 0; i--) {
      const existing = changes[i];
      if (touchesPath(existing, change.path)) break;
      if (
        (existing.kind === "create-note" || existing.kind === "update-note") &&
        notePathEquals(existing.path, change.path)
      ) {
        const updated = changes.slice();
        updated[i] = { ...existing, content: change.content };
        return updated;
      }
    }
  }
  return [...changes, change];
}

export function localContentAt(
  changes: ChangeSet,
  path: NotePath,
): string | undefined {
  const contents = new Map<string, string>();
  // Content of trashed notes, by entry id and path relative to the trashed item.
  const trashed = new Map<string, Map<string, string>>();

  function trashedIn(entryId: string): Map<string, string> {
    let entry = trashed.get(entryId);
    if (entry === undefined) {
      entry = new Map();
      trashed.set(entryId, entry);
    }
    return entry;
  }

  function moveNote(from: NotePath, to: NotePath): void {
    const key = JSON.stringify(from);
    const content = contents.get(key);
    if (content === undefined) return;
    contents.delete(key);
    contents.set(JSON.stringify(to), content);
  }

  function moveFolder(from: NotePath, to: NotePath): void {
    for (const [key, content] of [...contents]) {
      const notePath = JSON.parse(key) as string[];
      if (!isWithinFolder(notePath, from)) continue;
      contents.delete(key);
      const rebased = [...to, ...notePath.slice(from.length)];
      contents.set(JSON.stringify(rebased), content);
    }
  }

  for (const change of changes) {
    switch (change.kind) {
      case "create-note":
      case "update-note":
        contents.set(JSON.stringify(change.path), change.content);
        break;
      case "delete-note":
        contents.delete(JSON.stringify(change.path));
        break;
      case "delete-folder":
        for (const key of [...contents.keys()]) {
          const notePath = JSON.parse(key) as string[];
          if (isWithinFolder(notePath, change.path)) contents.delete(key);
        }
        break;
      case "rename-note":
        moveNote(change.from, change.to);
        break;
      case "rename-folder":
        moveFolder(change.from, change.to);
        break;
      case "create-folder":
      case "set-order":
      case "set-settings":
      case "set-color-tag":
      case "add-share":
      case "update-share":
      case "remove-share":
      case "set-share-label":
      case "set-share-auto-update":
        break;
      case "trash-note": {
        const key = JSON.stringify(change.path);
        const content = contents.get(key);
        if (content === undefined) break;
        contents.delete(key);
        trashedIn(change.entryId).set(JSON.stringify([]), content);
        break;
      }
      case "trash-folder":
        for (const [key, content] of [...contents]) {
          const notePath = JSON.parse(key) as string[];
          if (!isWithinFolder(notePath, change.path)) continue;
          contents.delete(key);
          trashedIn(change.entryId).set(
            JSON.stringify(notePath.slice(change.path.length)),
            content,
          );
        }
        break;
      case "restore-trash": {
        const entry = trashed.get(change.entryId);
        if (entry === undefined) break;
        for (const [key, content] of [...entry]) {
          const relative = JSON.parse(key) as string[];
          const restored =
            change.target === "note"
              ? notePathEquals(relative, change.subPath)
              : isWithinFolder(relative, change.subPath);
          if (!restored) continue;
          entry.delete(key);
          contents.set(
            JSON.stringify([
              ...change.to,
              ...relative.slice(change.subPath.length),
            ]),
            content,
          );
        }
        break;
      }
      case "purge-trash":
        for (const entryId of change.entryIds) trashed.delete(entryId);
        break;
      default:
        assertNever(change);
    }
  }

  return contents.get(JSON.stringify(path));
}

export function rebaseChanges(
  synced: NoteTree,
  prefix: ChangeSet,
  changes: ChangeSet,
  syncedTrash: readonly TrashEntry[] = [],
  remoteBase?: NoteTree,
): { readonly changes: ChangeSet; readonly dropped: readonly Change[] } {
  const state = initialState(synced, syncedTrash);
  for (const change of prefix) {
    applyChangeOrThrow(state, change);
  }
  const root = state.root;

  const kept: Change[] = [];
  const dropped: Change[] = [];

  function keepIfValid(change: Change): void {
    try {
      applyChangeOrThrow(state, change);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      dropped.push(change);
      return;
    }
    kept.push(change);
  }

  function parentFolderOf(path: NotePath): MutFolder | undefined {
    if (path.length === 0) return undefined;
    return findMutFolder(root, parentPath(path));
  }

  function canCreateNoteAt(path: NotePath): boolean {
    for (let length = 1; length <= path.length; length++) {
      const node = findMutNode(root, path.slice(0, length));
      if (node === undefined) continue;
      if (length === path.length) return false;
      if (node.kind !== "folder") return false;
    }
    return true;
  }

  function createMissingFolders(path: NotePath): void {
    for (let length = 1; length < path.length; length++) {
      const folderPath = path.slice(0, length);
      if (findMutNode(root, folderPath) !== undefined) continue;
      const parent = parentFolderOf(folderPath)!;
      parent.children.set(
        folderPath[folderPath.length - 1],
        newMutFolder(folderPath),
      );
      kept.push({ kind: "create-folder", path: folderPath });
    }
  }

  for (const change of changes) {
    switch (change.kind) {
      case "update-note": {
        const node = findMutNode(root, change.path);
        if (node?.kind === "note") {
          kept.push(change);
          break;
        }
        if (!canCreateNoteAt(change.path)) {
          dropped.push(change);
          break;
        }
        createMissingFolders(change.path);
        const parent = parentFolderOf(change.path)!;
        parent.children.set(
          change.path[change.path.length - 1],
          newMutNote(change.path),
        );
        kept.push({
          kind: "create-note",
          path: change.path,
          content: change.content,
        });
        break;
      }
      case "create-note": {
        const parent = parentFolderOf(change.path);
        if (parent === undefined) {
          dropped.push(change);
          break;
        }
        const name = change.path[change.path.length - 1];
        const existing = parent.children.get(name);
        if (existing === undefined) {
          parent.children.set(name, newMutNote(change.path));
          kept.push(change);
        } else if (existing.kind === "note") {
          kept.push({
            kind: "update-note",
            path: change.path,
            content: change.content,
          });
        } else {
          dropped.push(change);
        }
        break;
      }
      case "create-folder": {
        const parent = parentFolderOf(change.path);
        if (parent === undefined) {
          dropped.push(change);
          break;
        }
        const name = change.path[change.path.length - 1];
        const existing = parent.children.get(name);
        if (existing === undefined) {
          parent.children.set(name, newMutFolder(change.path));
          kept.push(change);
        } else if (existing.kind !== "folder") {
          dropped.push(change);
        }
        // A folder that already exists is skipped silently.
        break;
      }
      case "delete-note":
      case "delete-folder":
      case "trash-note":
      case "trash-folder": {
        const kind =
          change.kind === "delete-note" || change.kind === "trash-note"
            ? "note"
            : "folder";
        if (change.path.length === 0) break;
        if (findMutNode(root, change.path)?.kind !== kind) break;
        keepIfValid(change);
        break;
      }
      case "rename-note":
      case "rename-folder":
      case "restore-trash":
        keepIfValid(change);
        break;
      case "purge-trash": {
        const entryIds = change.entryIds.filter((id) => state.trash.has(id));
        if (entryIds.length === 0) break;
        keepIfValid(
          entryIds.length === change.entryIds.length
            ? change
            : { kind: "purge-trash", entryIds },
        );
        break;
      }
      case "set-order": {
        const parent = findMutFolder(root, change.parent);
        if (parent === undefined) break;
        const positions = change.positions.filter(({ name }) =>
          parent.children.has(name),
        );
        if (positions.length === 0) break;
        if (positions.length === change.positions.length) {
          kept.push(change);
        } else {
          const { moved, ...rest } = change;
          kept.push(
            moved !== undefined && parent.children.has(moved)
              ? { ...change, positions }
              : { ...rest, positions },
          );
        }
        break;
      }
      case "set-settings":
      case "remove-share":
      case "set-share-label":
      case "set-share-auto-update":
        kept.push(change);
        break;
      case "add-share":
      case "update-share": {
        const isNote = (path: NotePath) =>
          findMutNode(root, path)?.kind === "note";
        const entry = relocateShareEntry(
          change.entry,
          (path) => {
            if (isNote(path)) return path;
            const renamed =
              remoteBase === undefined
                ? null
                : findRemoteRename(remoteBase, synced, path);
            return renamed !== null && isNote(renamed) ? renamed : null;
          },
          syncedTrash,
        );
        if (change.kind === "update-share" && entry.note.state !== "active") {
          break;
        }
        kept.push({ ...change, entry });
        break;
      }
      case "set-color-tag": {
        if (findMutNode(root, change.path)?.kind === "note") {
          kept.push(change);
          break;
        }
        const renamed =
          remoteBase === undefined
            ? null
            : findRemoteRename(remoteBase, synced, change.path);
        if (renamed !== null && findMutNode(root, renamed)?.kind === "note") {
          kept.push({ ...change, path: renamed });
        }
        break;
      }
      default:
        assertNever(change);
    }
  }

  return { changes: kept, dropped };
}
