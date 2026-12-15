import { removeLastView } from "../../app/last-view";
import { flushBeforeLogOut } from "../../app/log-out";
import { resumeRemembered } from "../../app/resume-remembered";
import { repoKeyOf } from "../../blob-cache/blob-cache";
import { removeCachedTree } from "../../blob-cache/cached-tree";
import type { StorageAdapter } from "../../forge/storage-adapter";
import type { ProviderId } from "../../forge/provider-id";
import { repositoryLabel } from "../../login/login";
import type { Session } from "../../session/session";
import { describeLoginStep } from "../../ui/login/login-messages";
import { UNKNOWN_PROVIDER_WORDING } from "../../ui/provider-wording";
import { describeLogoutUnsaved } from "../../ui/session/session-messages";
import type { CoreCommands } from "../api";
import type { AppSession, NativeRunningApp } from "../app-session";
import { toCoreError } from "../core-errors";
import type { HostServices } from "../host-services";
import type { DraftCommands } from "./draft-commands";
import {
  booleanParam,
  notReady,
  optionalBooleanParam,
  type CommandHandler,
  type EmitCoreEvent,
} from "./command-context";

type Result<Name extends keyof CoreCommands> = CoreCommands[Name]["result"];

async function unsavedCountAfterFlush(running: NativeRunningApp): Promise<number> {
  try {
    const result = await flushBeforeLogOut(running);
    return result.kind === "unsaved" ? result.count : 0;
  } catch {
    return running.engine.getState().syncStates.unsavedCount;
  }
}

export function createSessionCommands(context: {
  readonly host: HostServices;
  readonly app: AppSession;
  readonly emit: EmitCoreEvent;
  readonly drafts: Pick<DraftCommands, "discard">;
}): Record<string, CommandHandler> {
  const { host, app, emit, drafts } = context;

  return {
    async "session.resume"(params): Promise<Result<"session.resume">> {
      const fromCache = optionalBooleanParam(params, "fromCache") ?? false;
      if (app.current() !== null) throw notReady();
      const loaded: { providerId: ProviderId | null } = { providerId: null };
      const result = await resumeRemembered({
        store: app.store,
        registry: await app.registry(),
        loginDeps: await app.loginDeps(),
        onStep: (step) => {
          emit("loadingProgress", { step, message: describeLoginStep(step) });
        },
        onSessionLoaded: async (session) => {
          loaded.providerId = session.coordinates.provider;
        },
        ...(fromCache
          ? {
              startFromCache: (session: Session, adapter: StorageAdapter) =>
                app.startFromCache({ session, adapter }),
            }
          : {}),
        async clearAfterFailure(session) {
          if (session !== null) {
            await app.store.clear();
            removeCachedTree(
              repoKeyOf(session.coordinates),
              host.deviceSettings,
            );
          }
          await app.blobStore.deleteAll();
        },
      });
      switch (result.kind) {
        case "none":
          return { kind: "none" };
        case "startedFromCache":
          return { kind: "resumed" };
        case "loggedIn":
          await app.start({
            session: result.session,
            adapter: result.adapter,
            resumed: true,
            ...(result.head === undefined ? {} : { knownHead: result.head }),
          });
          return { kind: "resumed" };
        case "failed":
          return {
            kind: "failed",
            error: toCoreError(result.error, {
              source: "login",
              provider:
                loaded.providerId === null
                  ? UNKNOWN_PROVIDER_WORDING
                  : await app.providerWording(loaded.providerId),
            }),
            canRetry: result.transient,
          };
      }
    },

    async "session.logout"(params): Promise<Result<"session.logout">> {
      const anyway = booleanParam(params, "anyway");
      const running = app.current();
      if (running === null) {
        await app.blobStore.deleteAll();
      } else {
        if (!anyway) {
          const count = await unsavedCountAfterFlush(running);
          if (count > 0) {
            return {
              outcome: {
                kind: "unsaved",
                count,
                message: describeLogoutUnsaved(count),
              },
            };
          }
        }
        drafts.discard();
        await app.stop({ clearBlobCache: true });
        removeLastView(
          repoKeyOf(running.session.coordinates),
          host.deviceSettings,
        );
        removeCachedTree(
          repoKeyOf(running.session.coordinates),
          host.deviceSettings,
        );
      }
      await app.store.clear();
      emit("sessionEnded", { reason: "loggedOut" });
      return { outcome: { kind: "loggedOut" } };
    },

    async "session.notesRepoId"(): Promise<Result<"session.notesRepoId">> {
      const running = app.current();
      if (running === null) return { notesRepoId: null };
      const { coordinates } = running.session;
      const wording = await app.providerWording(coordinates.provider);
      return {
        notesRepoId:
          wording.loginMethod === "notes-repo-id"
            ? repositoryLabel(coordinates)
            : null,
      };
    },

    async "lifecycle.setVisible"(
      params,
    ): Promise<Result<"lifecycle.setVisible">> {
      app.setVisible(booleanParam(params, "visible"));
      return {};
    },

    async "lifecycle.setOnline"(
      params,
    ): Promise<Result<"lifecycle.setOnline">> {
      app.setOnline(booleanParam(params, "online"));
      return {};
    },
  };
}
