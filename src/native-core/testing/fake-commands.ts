import { strToU8, zipSync, zlibSync } from "fflate";
import { fromBase64 } from "../../crypto/base64";
import { deriveKeyring } from "../../crypto/keyring";
import { decryptNote } from "../../crypto/note-cipher";
import { parseRepoConfig } from "../../crypto/repo-config";
import { REPO_CONFIG_PATH } from "../../format/v1";
import { repoKeyOf } from "../../blob-cache/blob-cache";
import { hasCachedTree, removeCachedTree } from "../../blob-cache/cached-tree";
import {
  sampleImageNote,
  SAMPLE_NOTES_REPO_PASSPHRASE,
  sampleNotesRepoSource,
  type SampleEntry,
} from "../../testing/sample-notes-repo/sample-source";
import {
  createSampleNotesRepoAdapter,
  sampleNotesRepo,
} from "../../testing/sample-notes-repo/seed-sample-notes-repo";
import type { FakeForgeControls } from "../../testing/fake-forge/fake-forge-factory";
import type { HoldableOperation } from "../../testing/fake-forge/forge-hold";
import type { StorageErrorKind } from "../../forge/errors";
import { parseNotesRepoId } from "../../forge/native/notes-repo-id";
import {
  NOTE_IMAGE_PROFILE,
  SHARE_IMAGE_PROFILE,
} from "../../images/pipeline/image-profile";
import { LARGE_TREE_REPO_KEY } from "../../testing/sample-notes-repo/large-tree-source";
import { SHOWCASE_REPO_KEY } from "../../testing/sample-notes-repo/showcase-source";
import { findWorkingNode } from "../../sync/working-tree";
import { buildNoteTree, listNotes } from "../../tree/note-tree";
import {
  CoreCommandError,
  invalidParams,
  notReady,
} from "../commands/command-context";
import type { AppSession } from "../app-session";
import { toBase64 } from "../base64";
import { coreLevelError } from "../core-errors";
import { processHostImage } from "../host-image-codec";
import type { HostServices } from "../host-services";
import { openImportArchive } from "../import-state";
import { createHostFetch } from "../runtime/fetch";
import { hostArgon2id } from "../runtime/host-argon2";
import { checkTestVectors } from "./check-vectors";

const SAMPLE_IMPORT_FILE_NAME = "sample-import.zip";

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  chunk.set(strToU8(type), 4);
  chunk.set(data, 8);
  view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)));
  return chunk;
}

function samplePng(): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, 2);
  view.setUint32(4, 2);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const pixels = [
    [200, 40, 40, 40, 160, 60],
    [40, 80, 200, 240, 200, 40],
  ];
  const raw = Uint8Array.from(pixels.flatMap((row) => [0, ...row]));
  const parts = [
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlibSync(raw)),
    pngChunk("IEND", new Uint8Array(0)),
  ];
  const png = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    png.set(part, offset);
    offset += part.length;
  }
  return png;
}

function sampleImportArchive(): Uint8Array {
  return zipSync(
    {
      "Imported plan.md": strToU8(
        "# Imported plan\n\n- [ ] Review the chart\n- [x] Import the archive\n\n![chart](_images/chart.png)\n",
      ),
      "Welcome.md": strToU8(
        "# Welcome\n\nA note that clashes with an existing one.\n",
      ),
      "Ideas/Later.md": strToU8("# Later\n\nIdeas for later.\n"),
      "_images/chart.png": samplePng(),
    },
    { level: 0, mtime: new Date(2026, 0, 1, 12) },
  );
}

type Params = Readonly<Record<string, unknown>>;

function asParams(params: unknown): Params {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    throw invalidParams();
  }
  return params as Params;
}

function stringParam(params: Params, name: string): string {
  const value = params[name];
  if (typeof value !== "string") throw invalidParams();
  return value;
}

function stringArrayParam(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    !value.every((item) => typeof item === "string")
  ) {
    throw invalidParams();
  }
  return value;
}

const FAILABLE_OPERATIONS: readonly HoldableOperation[] = [
  "inspect",
  "getHead",
  "listTree",
  "readBlob",
  "readBlobBytes",
  "commit",
  "replaceHistory",
  "createBlob",
  "listCommits",
  "readFileAt",
  "createShare",
  "updateShare",
  "deleteShare",
];

const LOADING_REPOS: readonly string[] = [
  "sample/notes",
  "sample/read-only",
  "sample/search",
  "sample/trash",
  SHOWCASE_REPO_KEY,
  "sample/newer",
  "sample/foreign",
  "sample/almost-empty",
  LARGE_TREE_REPO_KEY,
];

const REFRESH_OPERATIONS: readonly HoldableOperation[] = ["inspect", "getHead"];

function fakeRepoKey(repo: string): string {
  const [owner, name] = repo.split("/");
  if (owner === undefined || name === undefined) throw invalidParams();
  return repoKeyOf({ provider: "github", owner, repo: name });
}

function failableOperation(params: Params): HoldableOperation {
  const operation = FAILABLE_OPERATIONS.find(
    (candidate) => candidate === params.operation,
  );
  if (operation === undefined) throw invalidParams();
  return operation;
}

const STORAGE_ERROR_KINDS: readonly StorageErrorKind[] = [
  "Unauthorized",
  "Forbidden",
  "NotFound",
  "RateLimited",
  "StorageFull",
  "TooLarge",
  "ServiceLimitReached",
  "Network",
  "Server",
  "TreeTruncated",
];

function isStorageErrorKind(kind: string): kind is StorageErrorKind {
  return STORAGE_ERROR_KINDS.some((candidate) => candidate === kind);
}

async function fixtureCall(call: () => Promise<void>): Promise<void> {
  try {
    await call();
  } catch {
    throw invalidParams();
  }
}

function flattenNotes(
  entries: readonly SampleEntry[],
  parent: readonly string[] = [],
): { path: string[]; text: string }[] {
  return entries.flatMap((entry) => {
    const path = [...parent, entry.name];
    return entry.kind === "note"
      ? [{ path, text: entry.markdown }]
      : flattenNotes(entry.children, path);
  });
}

async function readSampleImageNote(
  host: HostServices,
): Promise<{ path: string[]; text: string }> {
  const parsed = parseRepoConfig(
    sampleNotesRepo.commits[0]!.files[REPO_CONFIG_PATH]!,
  );
  if (parsed.kind !== "valid") throw new Error("Invalid sample repo config");
  const keyring = await deriveKeyring(
    SAMPLE_NOTES_REPO_PASSPHRASE,
    parsed.config.kdf,
    hostArgon2id(host.crypto),
  );
  const adapter = await createSampleNotesRepoAdapter();
  const tree = await buildNoteTree(
    await adapter.listTree(await adapter.getHead()),
    keyring,
  );
  const path = [...sampleImageNote.folder, sampleImageNote.name];
  const note = listNotes(tree).find(
    (candidate) => candidate.path.join("\u0000") === path.join("\u0000"),
  );
  if (note === undefined) throw new Error("Sample image note is missing");
  return {
    path,
    text: await decryptNote(keyring, await adapter.readBlob(note.blobSha)),
  };
}

export function createFakeCommands(options: {
  readonly getApp: () => AppSession;
  readonly controls: () => Promise<FakeForgeControls>;
  readonly host: HostServices;
}): Record<string, (params: unknown) => Promise<unknown>> {
  const { host } = options;
  const hostFetch = createHostFetch(() => host);
  let sampleNotes: Promise<{ path: string[]; text: string }[]> | null = null;

  return {
    async "fake.saveNote"(raw) {
      const params = asParams(raw);
      const path = stringArrayParam(params.path);
      const text = stringParam(params, "text");
      const running = options.getApp().current();
      if (running === null) throw notReady();
      running.engine.editNote(path, text);
      const result = await running.engine.flush();
      if (result.kind !== "saved") {
        throw new CoreCommandError(coreLevelError("internal"));
      }
      return {};
    },

    async "fake.exportRepo"(raw) {
      const repoKey = stringParam(asParams(raw), "repoKey");
      const controls = await options.controls();
      try {
        return { exported: controls.exportRepo(repoKey) };
      } catch {
        throw invalidParams();
      }
    },

    async "fake.expectedSampleNotes"() {
      sampleNotes ??= readSampleImageNote(host).then((image) => [
        ...flattenNotes(sampleNotesRepoSource),
        image,
      ]);
      return { notes: await sampleNotes };
    },

    async "fake.checkVectors"(raw) {
      const files = asParams(raw).files;
      if (typeof files !== "object" || files === null || Array.isArray(files)) {
        throw invalidParams();
      }
      return checkTestVectors(
        files as Record<string, unknown>,
        hostArgon2id(host.crypto),
        host.imageCodec,
      );
    },

    async "fake.httpRequest"(raw) {
      const params = asParams(raw);
      const headers = params.headers;
      if (typeof headers !== "object" || headers === null)
        throw invalidParams();
      const bodyText = stringParam(params, "bodyText");
      const response = await hostFetch(stringParam(params, "url"), {
        method: stringParam(params, "method"),
        headers: headers as Record<string, string>,
        ...(bodyText === "" ? {} : { body: bodyText }),
      });
      const responseHeaders: Record<string, string> = {};
      for (const [name, value] of response.headers) {
        responseHeaders[name.toLowerCase()] = value;
      }
      return {
        status: response.status,
        headers: responseHeaders,
        bodyText: await response.text(),
      };
    },

    async "fake.remoteEdit"(raw) {
      const params = asParams(raw);
      const controls = await options.controls();
      await fixtureCall(() =>
        controls.editNote(
          stringParam(params, "repo"),
          stringArrayParam(params.path),
          stringParam(params, "text"),
          SAMPLE_NOTES_REPO_PASSPHRASE,
          stringParam(params, "device"),
        ),
      );
      return {};
    },

    async "fake.changeRepoKey"(raw) {
      const repo = stringParam(asParams(raw), "repo");
      const controls = await options.controls();
      await fixtureCall(() => controls.changeRepoKey(repo));
      return {};
    },

    async "fake.failNext"(raw) {
      const params = asParams(raw);
      const repo = stringParam(params, "repo");
      const operation = failableOperation(params);
      const kind = stringParam(params, "kind");
      const count = params.count;
      if (!isStorageErrorKind(kind)) throw invalidParams();
      if (typeof count !== "number" || !Number.isInteger(count) || count < 0) {
        throw invalidParams();
      }
      const controls = await options.controls();
      await fixtureCall(async () => {
        for (let queued = 0; queued < count; queued++) {
          controls.failNext(repo, operation, kind);
        }
      });
      return {};
    },

    async "fake.clearFailures"(raw) {
      const params = asParams(raw);
      const repo = stringParam(params, "repo");
      const operation = failableOperation(params);
      const controls = await options.controls();
      await fixtureCall(async () => controls.clearFailures(repo, operation));
      return {};
    },

    async "fake.deleteNotesRepo"(raw) {
      const notesRepoId = parseNotesRepoId(
        stringParam(asParams(raw), "notesRepoId"),
      );
      if (notesRepoId === null) throw invalidParams();
      const controls = await options.controls();
      await fixtureCall(async () => controls.deleteNotesRepo(notesRepoId));
      return {};
    },

    async "fake.shareNote"(raw) {
      const path = stringArrayParam(asParams(raw).path);
      const running = options.getApp().current();
      if (running === null) throw notReady();
      const { workingTree } = running.engine.getState();
      if (
        workingTree === null ||
        findWorkingNode(workingTree, path)?.kind !== "note"
      ) {
        throw invalidParams();
      }
      const result = await running.services.shareService.createShare({
        path,
        password: "",
      });
      if (!result.ok) throw new CoreCommandError(coreLevelError("internal"));
      return {};
    },

    async "fake.holdLoading"() {
      const controls = await options.controls();
      for (const repo of LOADING_REPOS) {
        removeCachedTree(fakeRepoKey(repo), host.deviceSettings);
        controls.hold(repo, "inspect");
      }
      return {};
    },

    async "fake.releaseLoading"() {
      const controls = await options.controls();
      for (const repo of LOADING_REPOS) controls.release(repo, "inspect");
      return {};
    },

    async "fake.holdRefresh"() {
      const controls = await options.controls();
      for (const repo of LOADING_REPOS) {
        for (const operation of REFRESH_OPERATIONS)
          controls.hold(repo, operation);
      }
      return {};
    },

    async "fake.releaseRefresh"() {
      const controls = await options.controls();
      for (const repo of LOADING_REPOS) {
        for (const operation of REFRESH_OPERATIONS)
          controls.release(repo, operation);
      }
      return {};
    },

    async "fake.hasCachedTree"(raw) {
      const repo = stringParam(asParams(raw), "repo");
      return {
        cached: hasCachedTree(fakeRepoKey(repo), host.deviceSettings),
      };
    },

    async "fake.importArchive"() {
      return openImportArchive(
        options.getApp(),
        host,
        sampleImportArchive(),
        SAMPLE_IMPORT_FILE_NAME,
      );
    },

    async "fake.processImage"(raw) {
      const params = asParams(raw);
      const profile = params.profile;
      if (profile !== "note" && profile !== "share") throw invalidParams();
      let bytes: Uint8Array;
      try {
        bytes = fromBase64(stringParam(params, "base64"));
      } catch {
        throw invalidParams();
      }
      const result = await processHostImage(
        host.imageCodec,
        new Blob([bytes as Uint8Array<ArrayBuffer>], {
          type: stringParam(params, "type"),
        }),
        profile === "note" ? NOTE_IMAGE_PROFILE : SHARE_IMAGE_PROFILE,
      );
      if (!result.ok) {
        return { result: { ok: false, rejection: result.rejection.kind } };
      }
      const { type, width, height, bytes: encoded } = result.payload;
      return {
        result: { ok: true, type, width, height, base64: toBase64(encoded) },
      };
    },

    async "fake.timerProbe"(raw) {
      const params = asParams(raw);
      const delays = params.delaysMs;
      if (
        !Array.isArray(delays) ||
        !delays.every((delay) => typeof delay === "number")
      ) {
        throw invalidParams();
      }
      const cancelIndex = params.cancelIndex;
      if (cancelIndex !== null && typeof cancelIndex !== "number") {
        throw invalidParams();
      }
      const fired: number[] = [];
      let pending = 0;
      return new Promise<{ fired: number[] }>((resolve) => {
        const handles = delays.map((delay, index) => {
          pending++;
          return setTimeout(() => {
            fired.push(index);
            if (--pending === 0) resolve({ fired });
          }, delay);
        });
        if (cancelIndex !== null && handles[cancelIndex] !== undefined) {
          clearTimeout(handles[cancelIndex]);
          pending--;
        }
        if (pending === 0) resolve({ fired });
      });
    },
  };
}
