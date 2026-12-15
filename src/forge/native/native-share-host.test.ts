import { describe, expect, it } from "vitest";
import { utf8Encode } from "../../crypto/base64";
import type { ShareLocator } from "../share-host";
import type { ContentCreatingRequest } from "../storage-adapter";
import { createNativeShareHost } from "./native-share-host";
import type { NotesRepoId } from "./notes-repo-id";
import {
  createStorageServiceClient,
  tokenVerifier,
} from "./storage-service-client";
import {
  jsonResponse,
  noContent,
  recordingFetch,
  type FakeResponder,
} from "./testing/recording-fetch";

const REPO = "0123456789abcdefghjkmnpqrstv" as NotesRepoId;
const AUTH_TOKEN = "auth-token-0123456789";
const SHARE_ID = "ab".repeat(32);
const WRITE_SECRET = "write-secret-0123456789";
const OWNED: ShareLocator = {
  provider: "native",
  shareId: SHARE_ID,
  writeSecret: WRITE_SECRET,
};

function setup(respond: FakeResponder, authToken = () => AUTH_TOKEN) {
  const recording = recordingFetch(respond);
  const reported: ContentCreatingRequest["operation"][] = [];
  const host = createNativeShareHost({
    client: createStorageServiceClient({
      serviceUrl: "http://127.0.0.1:4174",
      fetch: recording.fetch,
      now: () => 0,
    }),
    notesRepoId: REPO,
    authToken,
    report: (operation) => reported.push(operation),
  });
  return { host, requests: recording.requests, reported };
}

const serviceOk: FakeResponder = (request) =>
  request.method === "POST"
    ? jsonResponse(201, { shareId: SHARE_ID })
    : noContent();

const content = (envelope: string, ...images: string[]) => ({
  envelope,
  images,
});

describe("create", () => {
  it("posts the envelope with the auth token and the verifier of a fresh write secret", async () => {
    const { host, requests } = setup(serviceOk);

    const locator = await host.create(content("env"));

    if (locator.provider !== "native" || locator.writeSecret === null) {
      throw new Error("expected an owned native locator");
    }
    expect(locator.shareId).toBe(SHARE_ID);
    expect(locator.writeSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "POST",
      authorization: `Bearer ${AUTH_TOKEN}`,
      json: {
        notesRepoId: REPO,
        writeVerifier: await tokenVerifier(locator.writeSecret),
        envelope: "env",
        imageCount: 0,
      },
    });
    expect(requests[0].url.pathname).toBe("/v1/shares");
  });

  it("uploads every image at its index with the write secret as the bearer", async () => {
    const { host, requests } = setup(serviceOk);

    const locator = await host.create(content("env", "one", "twó"));

    if (locator.provider !== "native") throw new Error("expected native");
    expect(requests[0].json).toMatchObject({ imageCount: 2 });
    expect(
      requests.slice(1).map((request) => ({
        method: request.method,
        path: request.url.pathname,
        authorization: request.authorization,
        bytes: request.bytes,
      })),
    ).toEqual([
      {
        method: "PUT",
        path: `/v1/shares/${SHARE_ID}/images/0`,
        authorization: `Bearer ${locator.writeSecret}`,
        bytes: utf8Encode("one"),
      },
      {
        method: "PUT",
        path: `/v1/shares/${SHARE_ID}/images/1`,
        authorization: `Bearer ${locator.writeSecret}`,
        bytes: utf8Encode("twó"),
      },
    ]);
  });

  it("uses the auth token current at the time of the call", async () => {
    let token = AUTH_TOKEN;
    const { host, requests } = setup(serviceOk, () => token);
    token = "changed-auth-token-012";

    await host.create(content("env"));

    expect(requests[0].authorization).toBe("Bearer changed-auth-token-012");
  });

  it("gives each share its own write secret and never sends the auth token with an image", async () => {
    const { host, requests } = setup(serviceOk);

    const first = await host.create(content("a", "i"));
    const second = await host.create(content("b", "i"));

    expect(first).not.toEqual(second);
    const bearers = requests
      .filter((request) => request.method === "PUT")
      .map((request) => request.authorization);
    expect(bearers).not.toContain(`Bearer ${AUTH_TOKEN}`);
  });

  it("reports one createShare for the whole operation", async () => {
    const { host, reported } = setup(serviceOk);

    await host.create(content("env", "one", "two"));

    expect(reported).toEqual(["createShare"]);
  });

  it("removes the share when an image upload fails, and rethrows the failure", async () => {
    const { host, requests } = setup((request) => {
      if (request.method === "POST") return jsonResponse(201, { shareId: SHARE_ID });
      if (request.method === "PUT") return jsonResponse(413, { error: "too_large" });
      return noContent();
    });

    await expect(host.create(content("env", "one"))).rejects.toMatchObject({
      kind: "TooLarge",
    });

    expect(requests.map((request) => request.method)).toEqual([
      "POST",
      "PUT",
      "DELETE",
    ]);
    expect(requests[2].url.pathname).toBe(`/v1/shares/${SHARE_ID}`);
  });

  it.each([
    [404, "NotFound"],
    [401, "Unauthorized"],
    [413, "TooLarge"],
  ])("maps a %i answer to %s", async (status, kind) => {
    const { host } = setup(() => jsonResponse(status, { error: "x" }));

    await expect(host.create(content("env"))).rejects.toMatchObject({ kind });
  });

  it("maps a transport failure to Network", async () => {
    const { host } = setup(() => {
      throw new TypeError("offline");
    });

    await expect(host.create(content("env"))).rejects.toMatchObject({
      kind: "Network",
    });
  });
});

describe("update", () => {
  it("puts the envelope and the new image count, then every image, all with the write secret", async () => {
    const { host, requests, reported } = setup(serviceOk);

    await host.update(OWNED, content("env2", "a", "b"));

    expect(
      requests.map((request) => [
        request.method,
        request.url.pathname,
        request.authorization,
      ]),
    ).toEqual([
      ["PUT", `/v1/shares/${SHARE_ID}`, `Bearer ${WRITE_SECRET}`],
      ["PUT", `/v1/shares/${SHARE_ID}/images/0`, `Bearer ${WRITE_SECRET}`],
      ["PUT", `/v1/shares/${SHARE_ID}/images/1`, `Bearer ${WRITE_SECRET}`],
    ]);
    expect(requests[0].json).toEqual({ envelope: "env2", imageCount: 2 });
    expect(requests[1].bytes).toEqual(utf8Encode("a"));
    expect(reported).toEqual(["updateShare"]);
  });

  it("sends only the share when the update has no images", async () => {
    const { host, requests } = setup(serviceOk);

    await host.update(OWNED, content("env"));

    expect(requests).toHaveLength(1);
    expect(requests[0].json).toEqual({ envelope: "env", imageCount: 0 });
  });

  it("rejects with Unauthorized without a request when the locator has no write secret", async () => {
    const { host, requests, reported } = setup(serviceOk);

    await expect(
      host.update(
        { provider: "native", shareId: SHARE_ID, writeSecret: null },
        content("env"),
      ),
    ).rejects.toMatchObject({ kind: "Unauthorized" });

    expect(requests).toHaveLength(0);
    expect(reported).toEqual([]);
  });

  it("rejects with NotFound when the share is gone", async () => {
    const { host } = setup(() => jsonResponse(404, { error: "not_found" }));

    await expect(host.update(OWNED, content("env"))).rejects.toMatchObject({
      kind: "NotFound",
    });
  });

  it("rejects a locator of another provider without a request", async () => {
    const { host, requests } = setup(serviceOk);

    await expect(
      host.update({ provider: "github", gistId: "g" }, content("env")),
    ).rejects.toMatchObject({ kind: "Server" });

    expect(requests).toHaveLength(0);
  });
});

describe("delete", () => {
  it("deletes the share with the write secret as the bearer", async () => {
    const { host, requests, reported } = setup(serviceOk);

    await host.delete(OWNED);

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "DELETE",
      authorization: `Bearer ${WRITE_SECRET}`,
    });
    expect(requests[0].url.pathname).toBe(`/v1/shares/${SHARE_ID}`);
    expect(reported).toEqual(["deleteShare"]);
  });

  it("resolves when the share is already gone", async () => {
    const { host } = setup(() => jsonResponse(404, { error: "not_found" }));

    await expect(host.delete(OWNED)).resolves.toBeUndefined();
  });

  it("rejects with Unauthorized without a request when the locator has no write secret", async () => {
    const { host, requests, reported } = setup(serviceOk);

    await expect(
      host.delete({ provider: "native", shareId: SHARE_ID, writeSecret: null }),
    ).rejects.toMatchObject({ kind: "Unauthorized" });

    expect(requests).toHaveLength(0);
    expect(reported).toEqual([]);
  });

  it("rejects with Forbidden when the service refuses the write secret", async () => {
    const { host } = setup(() => jsonResponse(403, { error: "forbidden" }));

    await expect(host.delete(OWNED)).rejects.toMatchObject({
      kind: "Forbidden",
    });
  });
});
