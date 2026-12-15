import { defaultFetch } from "../forge-http";
import { isStorageError } from "../errors";
import { PROVIDER_NAMES } from "../provider-id";
import type { StorageProvider } from "../storage-provider";
import { createNativeAdapter } from "./native-adapter";
import { NATIVE_CAPABILITIES } from "./native-capabilities";
import { createStorageServiceClient } from "./storage-service-client";

export interface NativeProviderOptions {
  /** An origin, without a trailing slash. */
  readonly serviceUrl: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

export function createNativeProvider(
  options: NativeProviderOptions,
): StorageProvider<"native"> {
  const { serviceUrl } = options;
  const fetchImpl = options.fetch ?? defaultFetch;
  const now = options.now ?? Date.now;
  const client = createStorageServiceClient({
    serviceUrl,
    fetch: fetchImpl,
    now,
  });

  return {
    id: "native",
    name: PROVIDER_NAMES.native,
    capabilities: NATIVE_CAPABILITIES,
    loginMethod: {
      kind: "notes-repo-id",
      async readPublicParameters(notesRepoId) {
        try {
          return await client.getPublicParameters(notesRepoId);
        } catch (error) {
          if (isStorageError(error, "NotFound")) return null;
          throw error;
        }
      },
    },
    createAdapter(coordinates, adapterOptions) {
      return createNativeAdapter(coordinates, {
        serviceUrl,
        fetch: fetchImpl,
        now,
        ...adapterOptions,
      });
    },
  };
}
