import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildCsp, inlineScriptHashes, type CspOrigins } from "./csp.ts";

const TAIL =
  "img-src 'self' https: data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; worker-src 'self'; manifest-src 'self'";

const NONE: CspOrigins = { analyticsEndpoint: null, storageServiceUrl: null };

describe("buildCsp", () => {
  it("builds the web policy with one hash", () => {
    expect(buildCsp("web", ["'sha256-AAA'"], NONE)).toBe(
      `default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'sha256-AAA'; style-src 'self' 'unsafe-inline'; connect-src https://api.github.com https://gitlab.com; ${TAIL}`,
    );
  });

  it("builds the web policy with two hashes", () => {
    expect(buildCsp("web", ["'sha256-AAA'", "'sha256-BBB'"], NONE)).toBe(
      `default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'sha256-AAA' 'sha256-BBB'; style-src 'self' 'unsafe-inline'; connect-src https://api.github.com https://gitlab.com; ${TAIL}`,
    );
  });
});

describe("buildCsp with an analytics endpoint", () => {
  const endpoint = "https://stats.commitnote.eu/count";
  const origins: CspOrigins = {
    analyticsEndpoint: endpoint,
    storageServiceUrl: null,
  };

  it("appends the origin to the web connect-src", () => {
    expect(buildCsp("web", ["'sha256-AAA'"], origins)).toBe(
      `default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'sha256-AAA'; style-src 'self' 'unsafe-inline'; connect-src https://api.github.com https://gitlab.com https://stats.commitnote.eu; ${TAIL}`,
    );
  });

  it("replaces 'none' in the landing connect-src", () => {
    expect(buildCsp("landing", ["'sha256-AAA'"], origins)).toBe(
      "default-src 'self'; script-src 'self' 'sha256-AAA'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src https://stats.commitnote.eu; worker-src 'none'; manifest-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
    );
  });
});

describe("buildCsp with a storage service URL", () => {
  const storageServiceUrl = "https://api.example.test";

  it("appends the origin to the web connect-src", () => {
    expect(
      buildCsp("web", ["'sha256-AAA'"], { ...NONE, storageServiceUrl }),
    ).toBe(
      `default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'sha256-AAA'; style-src 'self' 'unsafe-inline'; connect-src https://api.github.com https://gitlab.com https://api.example.test; ${TAIL}`,
    );
  });

  it("appends the service origin after the analytics origin", () => {
    expect(
      buildCsp("web", ["'sha256-AAA'"], {
        analyticsEndpoint: "https://stats.commitnote.eu/count",
        storageServiceUrl,
      }),
    ).toBe(
      `default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'sha256-AAA'; style-src 'self' 'unsafe-inline'; connect-src https://api.github.com https://gitlab.com https://stats.commitnote.eu https://api.example.test; ${TAIL}`,
    );
  });

  it("never reaches the landing connect-src", () => {
    expect(
      buildCsp("landing", ["'sha256-AAA'"], { ...NONE, storageServiceUrl }),
    ).toBe(buildCsp("landing", ["'sha256-AAA'"], NONE));
  });
});

describe("buildCsp landing", () => {
  const policy = (hashes: string) =>
    `default-src 'self'; script-src 'self' ${hashes}; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; worker-src 'none'; manifest-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`;

  it("builds the landing policy with one hash", () => {
    expect(buildCsp("landing", ["'sha256-AAA'"], NONE)).toBe(
      policy("'sha256-AAA'"),
    );
  });

  it("builds the landing policy with two hashes", () => {
    expect(buildCsp("landing", ["'sha256-AAA'", "'sha256-BBB'"], NONE)).toBe(
      policy("'sha256-AAA' 'sha256-BBB'"),
    );
  });

  it("keeps blob images out of the landing img-src", () => {
    expect(buildCsp("landing", ["'sha256-AAA'"], NONE)).not.toContain("blob:");
  });
});

describe("inlineScriptHashes", () => {
  const sha = (text: string) =>
    `'sha256-${createHash("sha256").update(text).digest("base64")}'`;

  it("hashes inline scripts and skips external ones", () => {
    const html = `<head><script src="/a.js"></script><script>var a = 1;</script><script type="module">import "x";</script></head>`;
    expect(inlineScriptHashes(html)).toEqual([
      sha("var a = 1;"),
      sha('import "x";'),
    ]);
  });

  it("returns nothing when there are no inline scripts", () => {
    expect(inlineScriptHashes(`<script src="/a.js"></script>`)).toEqual([]);
  });
});
