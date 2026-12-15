import { describe, expect, it } from "vitest";
import { isStorageError } from "./errors";
import { parseNotesRepoId } from "./native/notes-repo-id";
import {
  adapterFactoryFor,
  nameOfProvider,
  providerFor,
  storageProviderRegistry,
  storageProviders,
} from "./registry";

const NOTES_REPO_ID = parseNotesRepoId("0123456789abcdefghjkmnpqrstv")!;

describe("storage provider registry without Native storage", () => {
  it("lists only the registered providers, in provider id order", () => {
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
