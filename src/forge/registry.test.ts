import { describe, expect, it } from "vitest";
import { isStorageError } from "./errors";
import { PROVIDER_IDS } from "./provider-id";
import { parseNotesRepoId } from "./native/notes-repo-id";
import {
  adapterFactoryFor,
  nameOfProvider,
  providerFor,
  createStorageProviderRegistry,
  PROVIDER_LIST_ORDER,
  storageProviders,
} from "./registry";

const NOTES_REPO_ID = parseNotesRepoId("0123456789abcdefghjkmnpqrstv")!;

describe("storage provider registry without Native storage", () => {
  const storageProviderRegistry = createStorageProviderRegistry({
    storageServiceUrl: null,
  });

  it("lists only the registered providers, GitHub first", () => {
    expect(storageProviders(storageProviderRegistry).map((p) => p.id)).toEqual(
      ["github", "gitlab"],
    );
  });

  it("finds no provider for native but still names it", () => {
    expect(providerFor(storageProviderRegistry, "native")).toBeUndefined();
    expect(providerFor(storageProviderRegistry, "github")?.id).toBe("github");
    expect(nameOfProvider(storageProviderRegistry, "native")).toBe(
      "Native storage",
    );
  });

  it("refuses to create an adapter for Native storage coordinates", () => {
    const create = adapterFactoryFor(storageProviderRegistry);
    let thrown: unknown;
    try {
      create(
        { provider: "native", notesRepoId: NOTES_REPO_ID },
        { accessToken: "" },
      );
    } catch (error) {
      thrown = error;
    }
    expect(isStorageError(thrown, "NotFound")).toBe(true);
  });
});

describe("storage provider registry with Native storage", () => {
  const registry = createStorageProviderRegistry({
    storageServiceUrl: "https://api.example.test",
  });

  it("lists Native storage first", () => {
    expect(storageProviders(registry).map((p) => p.id)).toEqual([
      "native",
      "github",
      "gitlab",
    ]);
    expect(providerFor(registry, "native")?.name).toBe("Native storage");
  });

  it("creates adapters for Native storage coordinates", () => {
    const adapter = adapterFactoryFor(registry)(
      { provider: "native", notesRepoId: NOTES_REPO_ID },
      { accessToken: "token" },
    );
    expect(adapter.capabilities).toBeDefined();
  });
});

describe("PROVIDER_LIST_ORDER", () => {
  it("lists every provider id exactly once", () => {
    expect([...PROVIDER_LIST_ORDER].sort()).toEqual([...PROVIDER_IDS].sort());
  });
});
