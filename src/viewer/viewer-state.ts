import type { Argon2idFunction } from "../crypto/argon2";
import {
  ShareReadError,
  shareReaderFor,
  type HostedShare,
  type ShareReaders,
} from "../forge/share-host";
import type { ProviderId } from "../forge/provider-id";
import {
  envelopeNeedsPassword,
  openShare,
  type OpenedShare,
  ShareOpenError,
  type SharedNote,
} from "../share/share-envelope";
import { parseShareLink } from "../share/share-link";
import type { ImageSource } from "../images/image-source";
import { createSharedImageSource } from "./shared-image-source";

export type ViewerErrorKind =
  | "invalid"
  | "notFound"
  | "rateLimited"
  | "network"
  | "server"
  | "damaged"
  | "unsupported";

export type ViewerState =
  | { readonly kind: "loading" }
  | {
      readonly kind: "password";
      readonly busy: boolean;
      readonly wrongPassword: boolean;
    }
  | {
      readonly kind: "note";
      readonly note: SharedNote;
      readonly imageSource: ImageSource;
    }
  | {
      readonly kind: "error";
      readonly error: ViewerErrorKind;
      readonly provider: ProviderId | null;
      readonly retryable: boolean;
    };

export interface ViewerController {
  getState(): ViewerState;
  subscribe(listener: (state: ViewerState) => void): () => void;
  start(): Promise<void>;
  unlock(password: string): Promise<void>;
  retry(): Promise<void>;
}

export interface ViewerDeps {
  readonly hash: string;
  readonly readers: ShareReaders;
  readonly argon2id: Argon2idFunction;
  readonly supported: boolean;
}

const RETRYABLE_KINDS: ReadonlySet<ViewerErrorKind> = new Set([
  "rateLimited",
  "network",
  "server",
]);

function readErrorKind(error: unknown): ViewerErrorKind {
  return error instanceof ShareReadError ? error.kind : "server";
}

export function createViewerController(deps: ViewerDeps): ViewerController {
  let state: ViewerState = { kind: "loading" };
  let hosted: HostedShare | null = null;
  let envelope: string | null = null;
  let linkSecret: string | null = null;
  const listeners = new Set<(state: ViewerState) => void>();

  function set(next: ViewerState): void {
    state = next;
    for (const listener of [...listeners]) {
      listener(state);
    }
  }

  function setNote(opened: OpenedShare, source: HostedShare): void {
    set({
      kind: "note",
      note: opened.note,
      imageSource: createSharedImageSource({
        images: opened.note.images,
        hosted: source,
        shareKey: opened.shareKey,
      }),
    });
  }

  function fail(
    error: ViewerErrorKind,
    provider: ProviderId | null,
  ): void {
    set({
      kind: "error",
      error,
      provider,
      retryable: RETRYABLE_KINDS.has(error),
    });
  }

  async function start(): Promise<void> {
    hosted = null;
    envelope = null;
    linkSecret = null;
    if (!deps.supported) {
      fail("unsupported", null);
      return;
    }
    const link = parseShareLink(deps.hash);
    if (link.kind === "invalid") {
      fail("invalid", null);
      return;
    }
    const { locator } = link;
    const reader = shareReaderFor(deps.readers, locator.provider);
    if (reader === undefined) {
      fail("notFound", locator.provider);
      return;
    }
    set({ kind: "loading" });

    let read: HostedShare;
    try {
      read = await reader.read(locator);
    } catch (error) {
      fail(readErrorKind(error), locator.provider);
      return;
    }

    const text = read.envelope;
    let needsPassword: boolean;
    try {
      needsPassword = envelopeNeedsPassword(text);
    } catch {
      fail("damaged", locator.provider);
      return;
    }
    hosted = read;
    envelope = text;
    linkSecret = link.linkSecret;
    if (needsPassword) {
      set({ kind: "password", busy: false, wrongPassword: false });
      return;
    }
    try {
      const opened = await openShare(
        text,
        link.linkSecret,
        undefined,
        deps.argon2id,
      );
      setNote(opened, read);
    } catch {
      fail("damaged", locator.provider);
    }
  }

  async function unlock(password: string): Promise<void> {
    if (
      state.kind !== "password" ||
      state.busy ||
      password === "" ||
      envelope === null ||
      hosted === null ||
      linkSecret === null
    ) {
      return;
    }
    set({ kind: "password", busy: true, wrongPassword: state.wrongPassword });
    const provider = parseProvider();
    try {
      const opened = await openShare(
        envelope,
        linkSecret,
        password,
        deps.argon2id,
      );
      setNote(opened, hosted);
    } catch (error) {
      if (
        error instanceof ShareOpenError &&
        (error.kind === "wrongPassword" || error.kind === "passwordRequired")
      ) {
        set({ kind: "password", busy: false, wrongPassword: true });
      } else {
        fail("damaged", provider);
      }
    }
  }

  function parseProvider(): ProviderId | null {
    const link = parseShareLink(deps.hash);
    return link.kind === "valid" ? link.locator.provider : null;
  }

  async function retry(): Promise<void> {
    if (state.kind === "error" && state.retryable) {
      await start();
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start,
    unlock,
    retry,
  };
}
