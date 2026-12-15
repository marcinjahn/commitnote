import { describe, expect, it, vi } from "vitest";
import { delegateAdapter } from "../../forge/fake/delegating-adapter";
import { FakeForgeAdapter } from "../../forge/fake/fake-forge-adapter";
import { GITHUB_DATA_DELETION } from "../../forge/github/github-capabilities";
import { fakeForgeCapabilities } from "../../forge/fake/fake-forge-capabilities";
import { declaredCapabilities } from "../../forge/provider-capabilities";
import { createLazyForgeAdapter } from "./lazy-forge-adapter";

const DECLARED = fakeForgeCapabilities(20, GITHUB_DATA_DELETION);

describe("createLazyForgeAdapter", () => {
  it("does not create the adapter before the first call", () => {
    const create = vi.fn(() => Promise.resolve(new FakeForgeAdapter()));
    createLazyForgeAdapter(DECLARED, create);
    expect(create).not.toHaveBeenCalled();
  });

  it("creates the adapter once across several calls", async () => {
    const create = vi.fn(() => Promise.resolve(new FakeForgeAdapter()));
    const lazy = createLazyForgeAdapter(DECLARED, create);

    await Promise.all([lazy.inspect(), lazy.inspect()]);
    await lazy.inspect();

    expect(create).toHaveBeenCalledTimes(1);
  });

  it("delegates to the created adapter", async () => {
    const lazy = createLazyForgeAdapter(DECLARED, () =>
      Promise.resolve(new FakeForgeAdapter({ canWrite: false })),
    );
    expect(await lazy.inspect()).toEqual({ kind: "empty", canWrite: false });
  });

  it("exposes the declared capabilities without creating the adapter", () => {
    const create = vi.fn(() => Promise.resolve(new FakeForgeAdapter()));
    const lazy = createLazyForgeAdapter(DECLARED, create);

    expect(declaredCapabilities(lazy.capabilities)).toEqual(DECLARED);
    expect(create).not.toHaveBeenCalled();
  });

  it("delegates a capability operation to the created adapter", async () => {
    const createBlob = vi.fn(async (_bytes: Uint8Array) => "sha");
    const lazy = createLazyForgeAdapter(DECLARED, () =>
      Promise.resolve(
        delegateAdapter(new FakeForgeAdapter(), {
          capabilities: { blobPreUpload: { supported: true, createBlob } },
        }),
      ),
    );
    const { blobPreUpload } = lazy.capabilities;
    if (!blobPreUpload.supported) throw new Error("expected blob pre-upload");
    const bytes = new Uint8Array([1]);

    expect(await blobPreUpload.createBlob(bytes)).toBe("sha");
    expect(createBlob).toHaveBeenCalledWith(bytes);
  });

  it("rejects a capability operation the created adapter lacks", async () => {
    const lazy = createLazyForgeAdapter(DECLARED, () =>
      Promise.resolve(
        delegateAdapter(new FakeForgeAdapter(), {
          capabilities: { historyRemoval: { supported: false } },
        }),
      ),
    );
    const { historyRemoval } = lazy.capabilities;
    if (!historyRemoval.supported) throw new Error("expected history removal");

    await expect(
      historyRemoval.replaceHistory({ head: "h", message: "m" }),
    ).rejects.toThrow("replaceHistory is not supported");
  });

  it("reports the observed rate limit only once the adapter exists", async () => {
    const limit = { remaining: 3, resetAt: 7 };
    const lazy = createLazyForgeAdapter(DECLARED, () =>
      Promise.resolve(
        delegateAdapter(new FakeForgeAdapter(), {
          capabilities: {
            observedRateLimit: { supported: true, current: () => limit },
          },
        }),
      ),
    );
    const { observedRateLimit } = lazy.capabilities;
    if (!observedRateLimit.supported) throw new Error("expected a rate limit");

    expect(observedRateLimit.current()).toBeNull();
    await lazy.inspect();
    expect(observedRateLimit.current()).toBe(limit);
  });
});
