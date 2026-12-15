export type StorageErrorKind =
  | "Unauthorized"
  | "Forbidden"
  | "NotFound"
  | "RateLimited"
  | "StorageFull"
  | "TooLarge"
  | "ServiceLimitReached"
  | "Network"
  | "Server"
  | "TreeTruncated";

export class StorageError extends Error {
  readonly kind: StorageErrorKind;
  readonly retryAfterMs: number | undefined;
  readonly status: number | undefined;
  /**
   * Set on a commit failure that is known to have left main untouched for
   * good, even when the failure itself (a Network error) leaves the response
   * unknown.
   */
  readonly mainUnchanged: boolean;

  constructor(
    kind: StorageErrorKind,
    options?: {
      message?: string;
      retryAfterMs?: number;
      status?: number;
      cause?: unknown;
      mainUnchanged?: boolean;
    },
  ) {
    super(options?.message ?? kind, { cause: options?.cause });
    this.name = "StorageError";
    this.kind = kind;
    this.retryAfterMs =
      kind === "RateLimited" || kind === "ServiceLimitReached"
        ? (options?.retryAfterMs ?? 60_000)
        : options?.retryAfterMs;
    this.status = options?.status;
    this.mainUnchanged = options?.mainUnchanged ?? false;
    Object.setPrototypeOf(this, StorageError.prototype);
  }
}

export function isStorageError(
  value: unknown,
  kind?: StorageErrorKind,
): value is StorageError {
  return (
    value instanceof StorageError && (kind === undefined || value.kind === kind)
  );
}

/** The same error, marked as having left main untouched. */
export function withMainUnchanged(error: StorageError): StorageError {
  if (error.mainUnchanged) return error;
  return new StorageError(error.kind, {
    message: error.message,
    retryAfterMs: error.retryAfterMs,
    status: error.status,
    cause: error.cause,
    mainUnchanged: true,
  });
}
