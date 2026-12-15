import { describe, expect, it } from "vitest";
import {
  buildModeFacts,
  FAKE_ANALYTICS_ENDPOINT,
  validAnalyticsEndpoint,
  validStorageServiceUrl,
} from "./build-mode";

const ENDPOINT = "https://stats.example.com/count";
const SERVICE_URL = "https://api.example.test";

describe("buildModeFacts", () => {
  it.each([
    ["production", false, null],
    ["fake-forge", true, FAKE_ANALYTICS_ENDPOINT],
    ["native-core", false, null],
    ["native-core-fake", true, FAKE_ANALYTICS_ENDPOINT],
    ["development", false, null],
    ["test", false, null],
    ["something-else", false, null],
  ])("maps %s", (mode, fakeForge, analyticsEndpoint) => {
    expect(buildModeFacts(mode, null, undefined)).toEqual({
      fakeForge,
      analyticsEndpoint,
      storageServiceUrl: null,
    });
  });

  it.each([
    ["production", ENDPOINT],
    ["fake-forge", FAKE_ANALYTICS_ENDPOINT],
    ["native-core", ENDPOINT],
    ["native-core-fake", FAKE_ANALYTICS_ENDPOINT],
    ["development", null],
  ])("maps %s with an endpoint", (mode, analyticsEndpoint) => {
    expect(buildModeFacts(mode, ENDPOINT, undefined).analyticsEndpoint).toBe(
      analyticsEndpoint,
    );
  });

  it.each([
    ["production", SERVICE_URL],
    ["development", SERVICE_URL],
    ["native-core", SERVICE_URL],
    ["fake-forge", null],
    ["native-core-fake", null],
    ["test", null],
  ])("maps %s with a service URL", (mode, storageServiceUrl) => {
    expect(buildModeFacts(mode, null, SERVICE_URL).storageServiceUrl).toBe(
      storageServiceUrl,
    );
  });

  it("rejects an invalid service URL in every mode", () => {
    expect(() =>
      buildModeFacts("fake-forge", null, "http://api.example.test"),
    ).toThrow(/VITE_STORAGE_SERVICE_URL/);
  });

  it("rejects an invalid endpoint in every mode", () => {
    expect(() =>
      buildModeFacts("development", "http://stats.example.com/count"),
    ).toThrow(/must use https/);
  });
});

describe("validAnalyticsEndpoint", () => {
  it("returns null without an endpoint", () => {
    expect(validAnalyticsEndpoint(null)).toBeNull();
  });

  it("accepts an https count URL", () => {
    expect(validAnalyticsEndpoint(ENDPOINT)).toBe(ENDPOINT);
  });

  it.each<[string, RegExp]>([
    ["", /not a URL/],
    ["stats.example.com/count", /not a URL/],
    ["http://stats.example.com/count", /must use https/],
    [
      "https://user:pw@stats.example.com/count",
      /credentials, a query or a fragment/,
    ],
    [
      "https://stats.example.com/count?x=1",
      /credentials, a query or a fragment/,
    ],
    ["https://stats.example.com/count#x", /credentials, a query or a fragment/],
    ["https://Stats.example.com/count", /normalised form/],
  ])("rejects %j", (endpoint, message) => {
    expect(() => validAnalyticsEndpoint(endpoint)).toThrow(message);
  });
});

describe("validStorageServiceUrl", () => {
  it.each([undefined, "", "  "])("treats %j as not configured", (value) => {
    expect(validStorageServiceUrl(value)).toBeNull();
  });

  it.each([
    ["https://api.example.test/", SERVICE_URL],
    ["https://api.example.test", SERVICE_URL],
    [" https://api.example.test/ ", SERVICE_URL],
    ["https://api.example.test:8443", "https://api.example.test:8443"],
    ["http://127.0.0.1:8787", "http://127.0.0.1:8787"],
    ["http://localhost:8787/", "http://localhost:8787"],
    ["http://[::1]:8787", "http://[::1]:8787"],
  ])("accepts %j as %j", (value, origin) => {
    expect(validStorageServiceUrl(value)).toBe(origin);
  });

  it.each<[string, RegExp]>([
    ["api.example.test", /not a URL/],
    ["garbage", /not a URL/],
    ["http://api.example.test", /must use https/],
    ["ftp://api.example.test", /must use https/],
    ["https://user:pw@api.example.test", /credentials/],
    ["https://x.test/v1", /without a path, query or fragment/],
    ["https://x.test/?a=1", /without a path, query or fragment/],
    ["https://x.test/?", /without a path, query or fragment/],
    ["https://x.test/#frag", /without a path, query or fragment/],
  ])("rejects %j", (value, message) => {
    expect(() => validStorageServiceUrl(value)).toThrow(message);
    expect(() => validStorageServiceUrl(value)).toThrow(
      /VITE_STORAGE_SERVICE_URL/,
    );
  });
});
