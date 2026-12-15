import { repoKeyOf } from "../blob-cache/blob-cache";
import { removeLocalData, type LocalDataStores } from "../session/local-data";
import type { Session } from "../session/session";
import type { CoreEvents } from "./api";
import type { AppSession, NativeRunningApp } from "./app-session";
import type { EmitCoreEvent } from "./commands/command-context";
import type { DraftCommands } from "./commands/draft-commands";
import type { HostServices } from "./host-services";

export type SessionEndReason = CoreEvents["sessionEnded"]["reason"];

export interface SessionEnding {
  /** Removes this device's local data for the session's notes repo, or only the unkeyed pieces for null. */
  removeLocalData(session: Session | null): Promise<void>;
  /** Stops `running` if it still runs, removes its local data and tells the host. */
  end(
    running: NativeRunningApp | null,
    reason: SessionEndReason,
    notice: string | null,
  ): Promise<void>;
}

export function createSessionEnding(context: {
  readonly host: HostServices;
  readonly app: AppSession;
  readonly emit: EmitCoreEvent;
  readonly drafts: Pick<DraftCommands, "discard">;
}): SessionEnding {
  const { host, app, emit, drafts } = context;
  const localData: LocalDataStores = {
    rememberedSession: app.store,
    blobCache: app.blobStore,
    drafts,
    deviceStorage: host.deviceSettings,
  };

  function removeLocalDataOf(session: Session | null): Promise<void> {
    return removeLocalData(
      localData,
      session === null ? null : repoKeyOf(session.coordinates),
    );
  }

  return {
    removeLocalData: removeLocalDataOf,
    async end(running, reason, notice) {
      if (running !== null && app.current() === running) {
        await app.stop({ clearBlobCache: true });
      }
      try {
        await removeLocalDataOf(running?.session ?? null);
      } finally {
        emit("sessionEnded", { reason, notice });
      }
    },
  };
}
