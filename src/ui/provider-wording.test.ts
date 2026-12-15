import { describe, expect, it } from "vitest";
import { createStorageProviderRegistry, providerFor } from "../forge/registry";
import { providerWording, providerWordingFor } from "./provider-wording";

const withService = createStorageProviderRegistry({
  storageServiceUrl: "https://storage.example.test",
});
const withoutService = createStorageProviderRegistry({ storageServiceUrl: null });

describe("providerWording", () => {
  it("carries the name, login method and repository link capability", () => {
    expect(providerWording(providerFor(withService, "github")!)).toEqual({
      name: "GitHub",
      loginMethod: "access-token-and-repository",
      repositoryLink: true,
    });
    expect(providerWording(providerFor(withService, "native")!)).toEqual({
      name: "Native storage",
      loginMethod: "notes-repo-id",
      repositoryLink: false,
    });
  });
});

describe("providerWordingFor", () => {
  it("describes a provider the registry holds", () => {
    expect(providerWordingFor(withService, "native")).toEqual({
      name: "Native storage",
      loginMethod: "notes-repo-id",
      repositoryLink: false,
    });
  });

  it("falls back to forge wording for a provider the registry lacks", () => {
    expect(providerWordingFor(withoutService, "native")).toEqual({
      name: "Native storage",
      loginMethod: "access-token-and-repository",
      repositoryLink: true,
    });
  });
});
