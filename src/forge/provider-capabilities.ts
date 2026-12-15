import type {
  AtomicCommitSupport,
  CommitResult,
  ObservedRateLimit,
  ReplaceHistoryRequest,
} from "./storage-adapter";

export interface SharingCapability {
  readonly maxImages: number;
  /** Sharing needs token permissions beyond reading and writing the notes repository. */
  readonly needsExtraTokenPermissions: boolean;
}

/**
 * Who deletes the notes repo and its shares. `app`: the app does, through the
 * adapter. `user`: the user does at the provider, so the app only tells them
 * where: `shareNoun` is what shares are called at the provider and
 * `repositoryDeleteHint` says how to delete the repository there.
 */
export type DataDeletionCapability =
  | { readonly by: "app" }
  | {
      readonly by: "user";
      readonly shareNoun: string;
      readonly repositoryDeleteHint: string;
    };

/** Static and JSON-serialisable; declared by every StorageProvider. */
export interface ProviderCapabilities {
  /**
   * `native`: an atomic commit always works. `afterSetup`: it needs repository
   * settings changed first, and leaves abandoned branches to sweep.
   */
  readonly atomicCommits: "native" | "afterSetup";
  /** Main can be pointed at a new parentless commit. */
  readonly historyRemoval: boolean;
  /** A blob can be stored without moving any ref. */
  readonly blobPreUpload: boolean;
  /** The provider reports its rate limit on responses. */
  readonly observedRateLimit: boolean;
  readonly sharing: SharingCapability;
  /** A repository has a web page to link to. */
  readonly repositoryLink: boolean;
  readonly dataDeletion: DataDeletionCapability;
}

export type CapabilityKey = keyof ProviderCapabilities;

/** Per-key adapter side, carrying the operations that only some providers have. */
export interface AdapterCapabilityOf {
  readonly atomicCommits:
    | { readonly kind: "native" }
    | {
        readonly kind: "afterSetup";
        /**
         * An atomic commit rejects with a Forbidden StorageError while this
         * reports `needsSetup`.
         */
        support(): Promise<AtomicCommitSupport>;
        /** Changes repository settings so that atomic commits work. */
        enable(): Promise<AtomicCommitSupport>;
        /** Removes leftovers of interrupted atomic commits. Best-effort. */
        sweepAbandoned(): Promise<void>;
      };
  readonly historyRemoval:
    | { readonly supported: false }
    | {
        readonly supported: true;
        /**
         * Points main at a new parentless commit holding `head`'s tree, so
         * every earlier commit drops out of main's history. Resolves `stale`
         * when main moved on.
         */
        replaceHistory(request: ReplaceHistoryRequest): Promise<CommitResult>;
      };
  readonly blobPreUpload:
    | { readonly supported: false }
    | {
        readonly supported: true;
        /**
         * Stores `bytes` as a git blob without moving any ref and resolves to
         * its sha. Sends one `createBlob` content-creating request.
         */
        createBlob(bytes: Uint8Array): Promise<string>;
      };
  readonly observedRateLimit:
    | { readonly supported: false }
    | {
        readonly supported: true;
        /** The latest rate limit the provider reported, or null before any report. */
        current(): ObservedRateLimit | null;
      };
  readonly sharing: SharingCapability;
  readonly repositoryLink: boolean;
  readonly dataDeletion:
    | Extract<DataDeletionCapability, { readonly by: "user" }>
    | {
        readonly by: "app";
        /**
         * Deletes the notes repo. Rejects with NotFound once it is gone,
         * Unauthorized when the auth token is not accepted.
         */
        deleteNotesRepo(): Promise<void>;
        /**
         * Whether the notes repo exists, read without credentials. Answers
         * `false` for NotFound, rejects on any other failure.
         */
        notesRepoExists(): Promise<boolean>;
      };
}

// Indexing AdapterCapabilityOf by every CapabilityKey makes a new key in
// ProviderCapabilities fail compilation until it is added here too.
export type AdapterCapabilities = {
  readonly [K in CapabilityKey]: AdapterCapabilityOf[K];
};

/** Reduces an adapter's record to its declaration, to check it agrees with its provider. */
export function declaredCapabilities(
  capabilities: AdapterCapabilities,
): ProviderCapabilities {
  return {
    atomicCommits: capabilities.atomicCommits.kind,
    historyRemoval: capabilities.historyRemoval.supported,
    blobPreUpload: capabilities.blobPreUpload.supported,
    observedRateLimit: capabilities.observedRateLimit.supported,
    sharing: { ...capabilities.sharing },
    repositoryLink: capabilities.repositoryLink,
    dataDeletion:
      capabilities.dataDeletion.by === "app"
        ? { by: "app" }
        : {
            by: "user",
            shareNoun: capabilities.dataDeletion.shareNoun,
            repositoryDeleteHint: capabilities.dataDeletion.repositoryDeleteHint,
          },
  };
}
