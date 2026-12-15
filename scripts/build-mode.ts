import { ANALYTICS_ENDPOINT } from "../analytics.config.ts";

export interface BuildModeFacts {
  fakeForge: boolean;
  analyticsEndpoint: string | null;
  storageServiceUrl: string | null;
}

const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"];

export const FAKE_ANALYTICS_ENDPOINT = "https://analytics.invalid/count";

export function validAnalyticsEndpoint(endpoint: string | null): string | null {
  if (endpoint === null) {
    return null;
  }
  const invalid = (reason: string) =>
    new Error(
      `Invalid analytics endpoint ${JSON.stringify(endpoint)}: ${reason}`,
    );
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw invalid("not a URL");
  }
  if (url.protocol !== "https:") {
    throw invalid("it must use https");
  }
  if (
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw invalid("it must not carry credentials, a query or a fragment");
  }
  if (url.href !== endpoint) {
    throw invalid(
      `write it in its normalised form ${JSON.stringify(url.href)}`,
    );
  }
  return endpoint;
}

export function validStorageServiceUrl(
  value: string | undefined,
): string | null {
  const trimmed = value?.trim() ?? "";
  if (trimmed === "") {
    return null;
  }
  const invalid = (reason: string) =>
    new Error(
      `Invalid VITE_STORAGE_SERVICE_URL ${JSON.stringify(value)}: ${reason}`,
    );
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw invalid("not a URL");
  }
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname))
  ) {
    throw invalid("it must use https (http only for a loopback host)");
  }
  if (url.username !== "" || url.password !== "") {
    throw invalid("it must not carry credentials");
  }
  if (url.href !== `${url.origin}/`) {
    throw invalid("it must be an origin without a path, query or fragment");
  }
  return url.origin;
}

export function buildModeFacts(
  mode: string,
  endpoint: string | null = ANALYTICS_ENDPOINT,
  serviceUrl: string | undefined = process.env.VITE_STORAGE_SERVICE_URL,
): BuildModeFacts {
  const configured = validAnalyticsEndpoint(endpoint);
  const configuredServiceUrl = validStorageServiceUrl(serviceUrl);
  const fakeForge = mode === "fake-forge" || mode === "native-core-fake";
  const analyticsEndpoint = fakeForge
    ? FAKE_ANALYTICS_ENDPOINT
    : mode === "production" || mode === "native-core"
      ? configured
      : null;
  const storageServiceUrl =
    mode === "production" || mode === "development" || mode === "native-core"
      ? configuredServiceUrl
      : null;
  return {
    fakeForge,
    analyticsEndpoint,
    storageServiceUrl,
  };
}
