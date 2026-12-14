import { describe, expect, it } from "vitest";
import { StorageError } from "../forge/errors";
import {
  MAX_RATE_LIMIT_WAIT_MS,
  readBlobBytes,
  readBlobs,
} from "./read-blobs";

function adapterWith(failures: Map<string, StorageError[]>) {
  const reads: string[] = [];
  let active = 0;
  let maxActive = 0;
  return {
    reads,
    maxActive: () => maxActive,
    async readBlob(sha: string): Promise<string> {
      reads.push(sha);
      active++;
      maxActive = Math.max(maxActive, active);
      await Promise.resolve();
      active--;
      const failure = failures.get(sha)?.shift();
      if (failure !== undefined) throw failure;
      return `text of ${sha}`;
    },
  };
}

describe("readBlobs", () => {
  it("reads each distinct blob once, a few at a time", async () => {
    const adapter = adapterWith(new Map());
    const shas = Array.from({ length: 20 }, (_, i) => `sha${i % 10}`);

    const contents = await readBlobs(adapter, shas, {
      sleep: async () => {},
      concurrency: 3,
    });

    expect(contents.size).toBe(10);
    expect(contents.get("sha4")).toBe("text of sha4");
    expect(adapter.reads).toHaveLength(10);
    expect(adapter.maxActive()).toBeLessThanOrEqual(3);
  });

  it("waits out a rate limit and retries", async () => {
    const adapter = adapterWith(
      new Map([
        ["a", [new StorageError("RateLimited", { retryAfterMs: 30_000 })]],
      ]),
    );
    const sleeps: number[] = [];

    const contents = await readBlobs(adapter, ["a"], {
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    expect(contents.get("a")).toBe("text of a");
    expect(sleeps).toEqual([30_000]);
  });

  it("gives up on a rate limit longer than it is willing to wait", async () => {
    const adapter = adapterWith(
      new Map([
        [
          "a",
          [
            new StorageError("RateLimited", {
              retryAfterMs: MAX_RATE_LIMIT_WAIT_MS + 1,
            }),
          ],
        ],
      ]),
    );

    await expect(
      readBlobs(adapter, ["a"], { sleep: async () => {} }),
    ).rejects.toMatchObject({ kind: "RateLimited" });
  });

  it("fails after repeated network errors and reports progress up to then", async () => {
    const adapter = adapterWith(
      new Map([
        ["b", Array.from({ length: 10 }, () => new StorageError("Network"))],
      ]),
    );
    const progress: number[] = [];

    await expect(
      readBlobs(adapter, ["a", "b"], {
        sleep: async () => {},
        concurrency: 1,
        onProgress: (done) => progress.push(done),
      }),
    ).rejects.toMatchObject({ kind: "Network" });
    expect(progress).toEqual([0, 1]);
  });

  it("does not retry a missing blob", async () => {
    const adapter = adapterWith(new Map([["a", [new StorageError("NotFound")]]]));

    await expect(
      readBlobs(adapter, ["a"], { sleep: async () => {} }),
    ).rejects.toMatchObject({ kind: "NotFound" });
    expect(adapter.reads).toEqual(["a"]);
  });
});

describe("readBlobBytes", () => {
  it("reads each distinct blob once as bytes, retrying transient failures", async () => {
    const reads: string[] = [];
    const failures = new Map([["b", [new StorageError("Server")]]]);
    const adapter = {
      async readBlobBytes(sha: string): Promise<Uint8Array> {
        reads.push(sha);
        const failure = failures.get(sha)?.shift();
        if (failure !== undefined) throw failure;
        return Uint8Array.of(sha.charCodeAt(0), 0xff);
      },
    };
    const progress: number[] = [];

    const contents = await readBlobBytes(adapter, ["a", "b", "a"], {
      sleep: async () => {},
      concurrency: 1,
      onProgress: (done) => progress.push(done),
    });

    expect(contents).toEqual(
      new Map([
        ["a", Uint8Array.of(0x61, 0xff)],
        ["b", Uint8Array.of(0x62, 0xff)],
      ]),
    );
    expect(reads).toEqual(["a", "b", "b"]);
    expect(progress).toEqual([0, 1, 2]);
  });
});
