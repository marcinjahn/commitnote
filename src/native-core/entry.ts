import { bindHost, getHost } from "./runtime/bootstrap";
import { createStorageProviderRegistry } from "../forge/registry";
import {
  NATIVE_CORE_API_VERSION,
  NATIVE_CORE_MARKER,
  NATIVE_PLATFORMS,
  type NativeCoreGlobal,
} from "./api";
import { createNativeCore } from "./native-core";
import { bindHostArgon2 } from "./runtime/host-argon2";
import { createHostFetch } from "./runtime/fetch";

const nativeCore: NativeCoreGlobal = {
  apiVersion: NATIVE_CORE_API_VERSION,
  marker: NATIVE_CORE_MARKER,
  start(host, options) {
    const { platform } = options;
    if (!NATIVE_PLATFORMS.includes(platform)) {
      throw new Error("Unsupported platform");
    }
    bindHost(host);
    bindHostArgon2(host.crypto);
    const fetch = createHostFetch(getHost);
    return createNativeCore({
      host,
      deviceModel: options.deviceModel,
      platform,
      analyticsEndpoint: __ANALYTICS_ENDPOINT__,
      registry: async () =>
        createStorageProviderRegistry({
          storageServiceUrl: __STORAGE_SERVICE_URL__,
          fetch,
        }),
    });
  },
};

(globalThis as unknown as { CommitnoteNativeCore: NativeCoreGlobal }).CommitnoteNativeCore =
  nativeCore;
