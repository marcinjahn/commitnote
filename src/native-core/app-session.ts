import type { BlobStoreProvider } from "../app/blob-cache-lifecycle";
import type { PlatformPorts } from "../app/platform-ports";
import {
  startApp,
  startAppFromCache,
  stopApp,
  type RunningApp,
  type StartAppDeps,
} from "../app/start-app";
import { createLastViewStore, type LastViewStore } from "../app/last-view";
import { repoKeyOf } from "../blob-cache/blob-cache";
import type { StorageAdapter } from "../forge/storage-adapter";
import {
  adapterFactoryFor,
  nameOfProvider,
  providerFor,
  type StorageAdapterFactory,
  type StorageProviderRegistry,
} from "../forge/registry";
import type { ProviderId } from "../forge/provider-id";
import type { LoginDependencies } from "../login/login";
import { keyChangeConfirmation } from "../login/notes-repo-id-login";
import type { SessionStore } from "../session/session-store";
import type { Session } from "../session/session";
import type { DeviceSettingsStore } from "../settings/device-settings-store";
import type { SettingsSaver } from "../settings/settings-saver";
import { WEB_APP_URL } from "../share/share-link";
import type { Clock } from "../sync/clock";
import { createRateBudget, type RateBudget } from "../sync/rate-budget";
import type { SyncEngine } from "../sync/sync-engine";
import {
  describeKeyChangedUnsaved,
  KEY_CHANGED_MESSAGE,
} from "../ui/browse/sync-messages";
import { notesRepoGoneView } from "../ui/data-deletion/data-deletion-view";
import {
  providerWordingFor,
  UNKNOWN_PROVIDER_WORDING,
  type ProviderWording,
} from "../ui/provider-wording";
import { exportNotesLabel } from "../ui/session/session-messages";
import type { NativePlatform } from "./api";
import type { EmitCoreEvent } from "./commands/command-context";
import { createHostBlobStore } from "./host-blob-store";
import {
  createHostDeviceSettingsStore,
  nativeDeviceName,
} from "./host-device-settings";
import { createHostSessionStore } from "./host-session-store";
import type { HostServices } from "./host-services";
import { createNativeLifecycle } from "./native-lifecycle";
import {
  createNativeServices,
  disposeNativeServices,
  type NativeServices,
} from "./native-services";
import { hostArgon2id } from "./runtime/host-argon2";

export type NativeRunningApp = RunningApp<NativeServices>;

export interface StartedApp {
  readonly engine: SyncEngine;
  readonly settingsSaver: SettingsSaver;
}

export interface AppSession {
  readonly store: SessionStore;
  readonly ports: PlatformPorts;
  readonly blobStore: BlobStoreProvider;
  readonly deviceSettings: DeviceSettingsStore;
  readonly deviceModel: string;
  readonly platform: NativePlatform;
  deviceName(): string;
  registry(): Promise<StorageProviderRegistry>;
  providerWording(provider: ProviderId): Promise<ProviderWording>;
  activeProviderName(): string;
  activeProviderWording(): ProviderWording;
  loginDeps(): Promise<LoginDependencies>;
  readonly clock: Clock;
  rateBudgetFor(provider: ProviderId, adapter: StorageAdapter): RateBudget;
  start(input: {
    readonly session: Session;
    readonly adapter: StorageAdapter;
    readonly resumed: boolean;
    readonly knownHead?: string;
    readonly purgeBlobCache?: boolean;
  }): Promise<void>;
  /** Resolves false, starting nothing, when no usable cached tree exists. */
  startFromCache(input: {
    readonly session: Session;
    readonly adapter: StorageAdapter;
  }): Promise<boolean>;
  stop(options: { readonly clearBlobCache: boolean }): Promise<void>;
  current(): NativeRunningApp | null;
  lastView(): LastViewStore | null;
  onEngineState(listener: (engine: SyncEngine | null) => void): () => void;
  /** The listener's result runs when that app stops. */
  onAppStarted(listener: (started: StartedApp) => () => void): () => void;
  setVisible(visible: boolean): void;
  setOnline(online: boolean): void;
  dispose(): Promise<void>;
}

function hostClockAsClock(host: HostServices): Clock {
  return {
    now: () => host.clock.now(),
    setTimeout: (callback, ms) => host.clock.setTimeout(callback, ms),
    clearTimeout: (handle) => {
      if (typeof handle === "number") host.clock.clearTimeout(handle);
    },
  };
}

function hostBlobStoreProvider(host: HostServices): BlobStoreProvider {
  return {
    open: () => createHostBlobStore(host),
    async deleteAll() {
      try {
        for (const repoKey of await host.blobCache.listRepos()) {
          await host.blobCache.deleteRepo(repoKey);
        }
      } catch {
        // An unavailable cache has nothing to delete.
      }
    },
  };
}

export function createAppSession(options: {
  readonly host: HostServices;
  readonly deviceModel: string;
  readonly platform: NativePlatform;
  readonly registry: () => Promise<StorageProviderRegistry>;
  readonly emit: EmitCoreEvent;
}): AppSession {
  const { host, emit } = options;
  const clock = hostClockAsClock(host);
  const store = createHostSessionStore(host);
  const blobStore = hostBlobStoreProvider(host);
  const deviceSettings: DeviceSettingsStore =
    createHostDeviceSettingsStore(host);
  const lifecycle = createNativeLifecycle();
  const ports: PlatformPorts = {
    connectivity: lifecycle.connectivity,
    visibility: lifecycle.visibility,
    persistentStorage: null,
    navigation: {
      shareLinkBase: () => WEB_APP_URL,
      clearNoteFragment: () => undefined,
    },
  };

  const rateBudgets = new Map<ProviderId, RateBudget>();
  function rateBudgetFor(provider: ProviderId, adapter: StorageAdapter): RateBudget {
    let budget = rateBudgets.get(provider);
    if (budget === undefined) {
      budget = createRateBudget(clock, adapter.limits);
      rateBudgets.set(provider, budget);
    }
    return budget;
  }

  const deviceName = () =>
    nativeDeviceName(deviceSettings, options.deviceModel);

  let registryLoading: Promise<StorageProviderRegistry> | null = null;
  let loadedRegistry: StorageProviderRegistry | null = null;
  function registry(): Promise<StorageProviderRegistry> {
    registryLoading ??= options
      .registry()
      .then((resolved) => {
        loadedRegistry = resolved;
        return resolved;
      })
      .catch((error: unknown) => {
        registryLoading = null;
        throw error;
      });
    return registryLoading;
  }

  async function loginDeps(): Promise<LoginDependencies> {
    const resolved = await registry();
    const createAdapter: StorageAdapterFactory = (
      coordinates,
      adapterOptions,
    ) => {
      const adapter = adapterFactoryFor(resolved)(coordinates, {
        ...adapterOptions,
        onContentCreatingRequest: (request) => {
          rateBudgetFor(coordinates.provider, adapter).record();
          adapterOptions.onContentCreatingRequest?.(request);
        },
      });
      return adapter;
    };
    return {
      createAdapter,
      loginMethodOf: (provider) => providerFor(resolved, provider)?.loginMethod,
      argon2id: hostArgon2id(host.crypto),
      deviceName,
    };
  }

  let running: NativeRunningApp | null = null;
  let lastViewStore: {
    readonly owner: NativeRunningApp;
    readonly store: LastViewStore;
  } | null = null;
  let activeProviderId: ProviderId | null = null;
  let disposed = false;
  let keyChanged: number | null = null;
  const engineListeners = new Set<(engine: SyncEngine | null) => void>();
  const startListeners = new Set<(started: StartedApp) => () => void>();

  function notifyEngine(engine: SyncEngine | null): void {
    for (const listener of [...engineListeners]) listener(engine);
  }

  const deps: StartAppDeps<NativeServices> = {
    store,
    ports,
    clock,
    rateBudgetFor,
    deviceName,
    requestPersistentStorageOnResume: false,
    blobStore,
    deviceStorage: host.deviceSettings,
    installLifecycle: (handlers) => lifecycle.install(handlers),
    createServices: (context) =>
      createNativeServices(context, host, ports.navigation.shareLinkBase()),
    disposeServices: disposeNativeServices,
    afterStart({ engine, settingsSaver }) {
      const unsubscribe = engine.subscribe(() => notifyEngine(engine));
      const stopListeners = [...startListeners].map((listener) =>
        listener({ engine, settingsSaver }),
      );
      return () => {
        unsubscribe();
        for (const stopListener of stopListeners) stopListener();
        notifyEngine(null);
      };
    },
    onKeyChanged(state) {
      const unsavedCount = state?.unsavedCount ?? null;
      if (unsavedCount === keyChanged) return;
      keyChanged = unsavedCount;
      if (unsavedCount === null) return;
      emit("keyChanged", {
        unsavedCount,
        message: KEY_CHANGED_MESSAGE,
        detail: describeKeyChangedUnsaved(unsavedCount),
        exportLabel: exportNotesLabel(unsavedCount),
      });
    },
    onNotesRepoGone(gone) {
      if (!gone) return;
      emit("notesRepoGone", notesRepoGoneView(activeProviderWording()));
    },
    onRefreshState: () => undefined,
    // A running session's adapter came from the loaded registry.
    confirmKeyChangeFor: (session) =>
      loadedRegistry === null
        ? undefined
        : keyChangeConfirmation(
            session,
            providerFor(loadedRegistry, session.coordinates.provider)
              ?.loginMethod,
          ),
  };

  function activeProviderWording(): ProviderWording {
    return activeProviderId === null || loadedRegistry === null
      ? UNKNOWN_PROVIDER_WORDING
      : providerWordingFor(loadedRegistry, activeProviderId);
  }

  async function stop(stopOptions: {
    readonly clearBlobCache: boolean;
  }): Promise<void> {
    const app = running;
    if (app === null) return;
    running = null;
    lastViewStore?.store.dispose();
    lastViewStore = null;
    await stopApp(app, stopOptions);
  }

  return {
    store,
    ports,
    blobStore,
    deviceSettings,
    deviceModel: options.deviceModel,
    platform: options.platform,
    deviceName,
    registry,
    async providerWording(provider) {
      return providerWordingFor(await registry(), provider);
    },
    activeProviderName: () =>
      activeProviderId === null || loadedRegistry === null
        ? ""
        : nameOfProvider(loadedRegistry, activeProviderId),
    activeProviderWording,
    loginDeps,
    clock,
    rateBudgetFor,
    async start(input) {
      if (disposed) return;
      await stop({ clearBlobCache: false });
      activeProviderId = input.session.coordinates.provider;
      const app = await startApp(deps, {
        session: input.session,
        adapter: input.adapter,
        rememberMe: true,
        resumed: input.resumed,
        purgeBlobCache: input.purgeBlobCache ?? false,
        ...(input.knownHead === undefined
          ? {}
          : { knownHead: input.knownHead }),
      });
      if (disposed) {
        await stopApp(app, { clearBlobCache: false });
        return;
      }
      running = app;
    },
    async startFromCache(input) {
      if (disposed) return false;
      await stop({ clearBlobCache: false });
      activeProviderId = input.session.coordinates.provider;
      const app = await startAppFromCache(deps, {
        session: input.session,
        adapter: input.adapter,
        purgeBlobCache: false,
      });
      if (app === null) return false;
      if (disposed) {
        await stopApp(app, { clearBlobCache: false });
        return true;
      }
      running = app;
      return true;
    },
    stop,
    current: () => running,
    lastView() {
      if (running === null || !running.remembered) return null;
      if (lastViewStore?.owner !== running) {
        lastViewStore = {
          owner: running,
          store: createLastViewStore({
            repoKey: repoKeyOf(running.session.coordinates),
            keyring: running.session.keyring,
            storage: host.deviceSettings,
            setTimer: (run, ms) => host.clock.setTimeout(run, ms),
            clearTimer: (handle) => {
              if (typeof handle === "number") host.clock.clearTimeout(handle);
            },
          }),
        };
      }
      return lastViewStore.store;
    },
    onEngineState(listener) {
      engineListeners.add(listener);
      return () => engineListeners.delete(listener);
    },
    onAppStarted(listener) {
      startListeners.add(listener);
      return () => startListeners.delete(listener);
    },
    setVisible: (visible) => lifecycle.setVisible(visible),
    setOnline: (online) => lifecycle.setOnline(online),
    async dispose() {
      disposed = true;
      await stop({ clearBlobCache: false });
      deviceSettings.dispose();
    },
  };
}
