import { providerFor, type StorageProviderRegistry } from "../forge/registry";
import type { StorageAdapter } from "../forge/storage-adapter";
import {
  isTransient,
  resumeSession,
  type LoginDependencies,
  type LoginError,
  type LoginStep,
} from "../login/login";
import type { SessionStore } from "../session/session-store";
import type { Session } from "../session/session";

export interface ResumeRememberedDeps {
  readonly store: Pick<SessionStore, "loadRememberedSession">;
  readonly registry: StorageProviderRegistry;
  readonly loginDeps: LoginDependencies;
  readonly onStep?: (step: LoginStep) => void;
  onSessionLoaded?(session: Session): Promise<void>;
  /**
   * Starts the app from the notes cached on this device, leaving the forge
   * checks to the background refresh. Resolves false when nothing usable is
   * cached, and the session is then checked with the forge first.
   */
  startFromCache?(session: Session, adapter: StorageAdapter): Promise<boolean>;
  clearAfterFailure(session: Session | null): Promise<void>;
}

export type ResumeRememberedResult =
  | { readonly kind: "none" }
  | { readonly kind: "startedFromCache" }
  | {
      readonly kind: "loggedIn";
      readonly session: Session;
      readonly adapter: StorageAdapter;
      readonly head?: string;
    }
  | {
      readonly kind: "failed";
      readonly error: LoginError;
      readonly transient: boolean;
    };

export async function resumeRemembered(
  deps: ResumeRememberedDeps,
): Promise<ResumeRememberedResult> {
  const session = await deps.store.loadRememberedSession();
  if (session === null) {
    await deps.clearAfterFailure(null);
    return { kind: "none" };
  }
  // A session for a provider this build doesn't offer can't be resumed, just
  // like an unreadable record.
  if (providerFor(deps.registry, session.coordinates.provider) === undefined) {
    await deps.clearAfterFailure(session);
    return { kind: "none" };
  }
  await deps.onSessionLoaded?.(session);
  if (deps.startFromCache !== undefined) {
    const adapter = deps.loginDeps.createAdapter(session.coordinates, {
      accessToken: session.accessToken,
    });
    if (await deps.startFromCache(session, adapter)) {
      return { kind: "startedFromCache" };
    }
  }
  const result = await resumeSession(session, deps.loginDeps, deps.onStep);
  if (result.kind === "loggedIn") return result;
  const transient = isTransient(result.error);
  if (!transient) await deps.clearAfterFailure(session);
  return { kind: "failed", error: result.error, transient };
}
