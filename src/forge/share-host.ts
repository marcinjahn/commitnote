import type { BuildConfiguredProviderId, ProviderId } from "./provider-id";

interface ShareLocationOf {
  readonly github: { readonly gistId: string };
  readonly gitlab: { readonly snippetId: string };
  /** `writeSecret` is never part of a share link, so it is null in a locator parsed from one. */
  readonly native: {
    readonly shareId: string;
    readonly writeSecret: string | null;
  };
}

export type ShareLocatorOf<P extends ProviderId> = {
  readonly provider: P;
} & ShareLocationOf[P];

export type ShareLocator = { [P in ProviderId]: ShareLocatorOf<P> }[ProviderId];

export interface ShareContent {
  readonly envelope: string;
  readonly images: readonly string[];
}

export interface ShareHost {
  create(content: ShareContent): Promise<ShareLocator>;
  update(locator: ShareLocator, content: ShareContent): Promise<void>;
  delete(locator: ShareLocator): Promise<void>;
}

export type ShareReadErrorKind =
  "notFound" | "rateLimited" | "network" | "server" | "damaged";

export class ShareReadError extends Error {
  constructor(readonly kind: ShareReadErrorKind) {
    super(`Share read failed: ${kind}`);
    this.name = "ShareReadError";
  }
}

export interface HostedShare {
  readonly envelope: string;
  readImageFile(file: string): Promise<string>;
}

export interface ShareReader {
  read(locator: ShareLocator): Promise<HostedShare>;
}

export type ShareReaders = {
  readonly [P in Exclude<ProviderId, BuildConfiguredProviderId>]: ShareReader;
} & { readonly [P in BuildConfiguredProviderId]?: ShareReader };

export function shareReaderFor(
  readers: ShareReaders,
  provider: ProviderId,
): ShareReader | undefined {
  return (readers as { readonly [P in ProviderId]?: ShareReader })[provider];
}
