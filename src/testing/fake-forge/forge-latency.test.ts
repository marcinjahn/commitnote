import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { delegateAdapter } from "../../forge/fake/delegating-adapter";
import { FakeForgeAdapter } from "../../forge/fake/fake-forge-adapter";
import { GITHUB_LIKE_LATENCY, withLatency } from "./forge-latency";

describe("withLatency", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves a call only after its configured delay", async () => {
    const adapter = withLatency(new FakeForgeAdapter(), {
      ...GITHUB_LIKE_LATENCY,
      inspectMs: 400,
    });
    let settled = false;
    const inspection = adapter.inspect().then((result) => {
      settled = true;
      return result;
    });

    await vi.advanceTimersByTimeAsync(399);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(await inspection).toEqual({ kind: "empty", canWrite: true });
  });

  it("delays history reads by their own latencies", async () => {
    const adapter = withLatency(new FakeForgeAdapter(), {
      ...GITHUB_LIKE_LATENCY,
      listCommitsMs: 300,
      readFileAtMs: 200,
    });
    const settled: string[] = [];
    void adapter
      .listCommits({ from: "unknown", path: "a.md", limit: 1 })
      .catch(() => settled.push("listCommits"));
    void adapter.readFileAt("unknown", "a.md").then(() => settled.push("readFileAt"));

    await vi.advanceTimersByTimeAsync(199);
    expect(settled).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toEqual(["readFileAt"]);
    await vi.advanceTimersByTimeAsync(100);
    expect(settled).toEqual(["readFileAt", "listCommits"]);
  });

  it("forwards the observed rate limit without delay", () => {
    const limit = { remaining: 5, resetAt: 99 };
    const inner = delegateAdapter(new FakeForgeAdapter(), {
      capabilities: {
        observedRateLimit: { supported: true, current: () => limit },
      },
    });
    const adapter = withLatency(inner, {
      ...GITHUB_LIKE_LATENCY,
      getHeadMs: 1000,
    });
    const { observedRateLimit } = adapter.capabilities;
    expect(observedRateLimit.supported && observedRateLimit.current()).toBe(
      limit,
    );
  });

  it("delays capability operations like the commit they stand for", async () => {
    const adapter = withLatency(new FakeForgeAdapter(), {
      ...GITHUB_LIKE_LATENCY,
      commitMs: 500,
    });
    const { blobPreUpload } = adapter.capabilities;
    if (!blobPreUpload.supported) throw new Error("expected blob pre-upload");
    let settled = false;
    const created = blobPreUpload.createBlob(new Uint8Array([1])).then((sha) => {
      settled = true;
      return sha;
    });

    await vi.advanceTimersByTimeAsync(499);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await created).toMatch(/^[0-9a-f]{40}$/);
  });

  it("forwards the setup operations of a provider that needs setup", async () => {
    const sweepAbandoned = vi.fn(() => Promise.resolve());
    const support = () => Promise.resolve({ kind: "available" } as const);
    const inner = delegateAdapter(new FakeForgeAdapter(), {
      capabilities: {
        atomicCommits: { kind: "afterSetup", support, enable: support, sweepAbandoned },
      },
    });
    const adapter = withLatency(inner, { ...GITHUB_LIKE_LATENCY, commitMs: 10 });
    const { atomicCommits } = adapter.capabilities;
    if (atomicCommits.kind !== "afterSetup") throw new Error("expected setup");

    const swept = atomicCommits.sweepAbandoned();
    expect(sweepAbandoned).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10);
    await swept;
    expect(sweepAbandoned).toHaveBeenCalledOnce();
  });
});
