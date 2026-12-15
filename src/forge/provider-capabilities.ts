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
  };
}
