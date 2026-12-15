import { describe, expect, it } from "vitest";
import { shareReaderFor } from "./share-host";
import { createShareReaders } from "./share-readers";

describe("createShareReaders", () => {
  it("has no native reader without a service URL", () => {
    const readers = createShareReaders({ storageServiceUrl: null });
    expect(Object.keys(readers)).toEqual(["github", "gitlab"]);
    expect(shareReaderFor(readers, "native")).toBeUndefined();
  });

  it("has a native reader with a service URL", () => {
    const readers = createShareReaders({
      storageServiceUrl: "https://api.example.test",
    });
    expect(Object.keys(readers)).toEqual(["github", "gitlab", "native"]);
    expect(shareReaderFor(readers, "native")).toBeDefined();
  });
});
