import { createGitHubShareReader } from "./github/github-share-reader";
import { createGitLabShareReader } from "./gitlab/gitlab-share-reader";
import { createNativeShareReader } from "./native/native-share-reader";
import type { ShareReaders } from "./share-host";

export interface ShareReadersOptions {
  /** The storage service's origin; null in builds without Native storage. */
  readonly storageServiceUrl: string | null;
  readonly fetch?: typeof fetch;
}

export function createShareReaders(options: ShareReadersOptions): ShareReaders {
  const { storageServiceUrl, fetch } = options;
  return {
    github: createGitHubShareReader({ fetch }),
    gitlab: createGitLabShareReader({ fetch }),
    ...(storageServiceUrl
      ? { native: createNativeShareReader({ serviceUrl: storageServiceUrl, fetch }) }
      : {}),
  };
}
