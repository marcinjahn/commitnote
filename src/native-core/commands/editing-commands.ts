import { buildNotesArchive } from "../../export/notes-archive";
import { exportFileName } from "../../export/export-file-name";
import { notesRepoGoneLeftOutNotesMessage } from "../../ui/data-deletion/data-deletion-messages";
import type { CoreCommands, ConflictResolution } from "../api";
import type { AppSession } from "../app-session";
import { toBase64 } from "../base64";
import type { EngineEvents } from "../engine-events";
import type { HostServices } from "../host-services";
import {
  invalidParams,
  notReady,
  stringParam,
  type CommandHandler,
  type CommandParams,
} from "./command-context";

type Result<Name extends keyof CoreCommands> = CoreCommands[Name]["result"];

const RESOLUTIONS: readonly ConflictResolution[] = [
  "keepMine",
  "keepTheirs",
  "editMerged",
];

function notePath(params: CommandParams): string[] {
  const value = params.path;
  if (!Array.isArray(value) || !value.every((s) => typeof s === "string")) {
    throw invalidParams();
  }
  return value as string[];
}

function resolutionParam(params: CommandParams): ConflictResolution {
  const value = params.resolution;
  const found = RESOLUTIONS.find((resolution) => resolution === value);
  if (found === undefined) throw invalidParams();
  return found;
}

export function createEditingCommands(context: {
  readonly host: HostServices;
  readonly app: AppSession;
  readonly events: EngineEvents;
}): Record<string, CommandHandler> {
  const { host, app, events } = context;

  function running() {
    const current = app.current();
    if (current === null) throw notReady();
    events.attach(current);
    return current;
  }

  return {
    async "note.edit"(params): Promise<Result<"note.edit">> {
      const path = notePath(params);
      const text = stringParam(params, "text");
      running().engine.editNote(path, text);
      return {};
    },
    async "sync.flush"(): Promise<Result<"sync.flush">> {
      const current = app.current();
      if (current === null) return { result: { kind: "saved" } };
      events.attach(current);
      current.settingsSaver.flush();
      return { result: await current.engine.flush() };
    },
    async "sync.retry"(): Promise<Result<"sync.retry">> {
      running().engine.retryNow();
      return {};
    },
    async "conflict.resolve"(params): Promise<Result<"conflict.resolve">> {
      const path = notePath(params);
      const resolution = resolutionParam(params);
      running().engine.resolveConflict(path, resolution);
      return {};
    },
    async "export.notes"(params): Promise<Result<"export.notes">> {
      if (typeof params.includeImages !== "boolean") throw invalidParams();
      const { includeImages } = params;
      const current = running();
      const snapshot = current.engine.snapshotNotes();
      if (snapshot === null) throw notReady();
      const now = new Date(host.clock.now());
      const { bytes, leftOutNotes } = await buildNotesArchive(
        snapshot.tree.root,
        snapshot.readNote,
        now,
        includeImages
          ? (id) => current.services.imageResolver.readPayload(id)
          : undefined,
      );
      return {
        fileName: exportFileName(now),
        mimeType: "application/zip",
        base64: toBase64(bytes),
        notice:
          leftOutNotes > 0
            ? notesRepoGoneLeftOutNotesMessage(leftOutNotes)
            : null,
      };
    },
  };
}
