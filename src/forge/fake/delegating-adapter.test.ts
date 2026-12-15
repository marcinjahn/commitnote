import { describe, expect, it } from "vitest";
import { delegateAdapter } from "./delegating-adapter";
import { FakeForgeAdapter } from "./fake-forge-adapter";

describe("delegateAdapter", () => {
  it("forwards the inner capabilities unless overridden", () => {
    const inner = new FakeForgeAdapter();
    expect(delegateAdapter(inner).capabilities).toEqual(inner.capabilities);
    const limit = { remaining: 1, resetAt: 2 };
    const overridden = delegateAdapter(inner, {
      capabilities: {
        observedRateLimit: { supported: true, current: () => limit },
      },
    });
    const { observedRateLimit } = overridden.capabilities;
    expect(observedRateLimit.supported && observedRateLimit.current()).toBe(
      limit,
    );
    expect(overridden.capabilities.historyRemoval).toBe(
      inner.capabilities.historyRemoval,
    );
  });

  it("replaces an unsupported capability entry", () => {
    const inner = delegateAdapter(new FakeForgeAdapter(), {
      capabilities: { historyRemoval: { supported: false } },
    });
    expect(inner.capabilities.historyRemoval).toEqual({ supported: false });
    expect(inner.capabilities.blobPreUpload.supported).toBe(true);
  });
});
