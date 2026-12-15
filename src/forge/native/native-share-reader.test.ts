import { describe, expect, it } from "vitest";
import { asBufferSource, utf8Encode } from "../../crypto/base64";
import { shareImageFileName } from "../share-files";
import {
  ShareReadError,
  type ShareLocator,
  type ShareReadErrorKind,
} from "../share-host";
import { createNativeShareReader } from "./native-share-reader";
import {
  jsonResponse,
  recordingFetch,
  type FakeResponder,
} from "./testing/recording-fetch";

const SHARE_ID = "cd".repeat(32);
const SHARE_PATH = `/v1/shares/${SHARE_ID}`;
const LOCATOR: ShareLocator = {
  provider: "native",
  shareId: SHARE_ID,
  writeSecret: null,
};

function readerWith(respond: FakeResponder) {
  const recording = recordingFetch(respond);
  return {
    reader: createNativeShareReader({
      serviceUrl: "http://127.0.0.1:4174",
      fetch: recording.fetch,
    }),
    requests: recording.requests,
  };
}

async function kindOf(promise: Promise<unknown>): Promise<ShareReadErrorKind> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ShareReadError);
  expect((error as Error).message).not.toContain(SHARE_ID);
  return (error as ShareReadError).kind;
}

const imageService =
  (images: readonly string[]): FakeResponder =>
  (request) => {
    if (request.url.pathname === SHARE_PATH) {
      return jsonResponse(200, { envelope: "env", imageCount: images.length });
    }
    const index = Number(request.url.pathname.split("/").at(-1));
    return new Response(asBufferSource(utf8Encode(images[index])));
  };

describe("createNativeShareReader", () => {
  it("reads the envelope anonymously", async () => {
    const { reader, requests } = readerWith(imageService([]));

    const share = await reader.read(LOCATOR);

    expect(share.envelope).toBe("env");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "GET",
      authorization: null,
      cache: "no-store",
    });
    expect(requests[0].url.pathname).toBe(SHARE_PATH);
  });

  it("reads an image file by its index, decoded as UTF-8", async () => {
    const { reader, requests } = readerWith(imageService(["one", "twó"]));

    const share = await reader.read(LOCATOR);

    expect(await share.readImageFile(shareImageFileName(1))).toBe("twó");
    expect(requests[1].url.pathname).toBe(`${SHARE_PATH}/images/1`);
    expect(requests[1].authorization).toBeNull();
  });

  it.each([
    ["at the image count", shareImageFileName(2)],
    ["beyond the image count", shareImageFileName(7)],
    ["not an image file name", "commitnote-share.json"],
    ["a non-canonical index", "commitnote-image-01.json"],
  ])("answers notFound for an image file %s without a request", async (_n, file) => {
    const { reader, requests } = readerWith(imageService(["one", "two"]));
    const share = await reader.read(LOCATOR);

    expect(await kindOf(share.readImageFile(file))).toBe("notFound");
    expect(requests).toHaveLength(1);
  });

  it("answers damaged for a locator of another provider without a request", async () => {
    const { reader, requests } = readerWith(imageService([]));

    expect(
      await kindOf(reader.read({ provider: "github", gistId: "g" })),
    ).toBe("damaged");
    expect(requests).toHaveLength(0);
  });

  describe("failures reading the share", () => {
    it.each<[string, () => Response, ShareReadErrorKind]>([
      ["404", () => jsonResponse(404, { error: "not_found" }), "notFound"],
      [
        "a service limit reached answer",
        () => jsonResponse(503, { error: "service_limit_reached" }),
        "rateLimited",
      ],
      [
        "a Cloudflare Error 1027 page",
        () =>
          new Response("<html>Error 1027</html>", {
            status: 429,
            headers: { "Content-Type": "text/html" },
          }),
        "rateLimited",
      ],
      [
        "an HTML page with status 200",
        () =>
          new Response("<html>Error 1027</html>", {
            headers: { "Content-Type": "text/html" },
          }),
        "rateLimited",
      ],
      ["500", () => jsonResponse(500, { error: "internal" }), "server"],
      ["503 without the limit code", () => jsonResponse(503, {}), "server"],
      ["401", () => jsonResponse(401, { error: "unauthorized" }), "server"],
    ])("maps %s to %s", async (_name, respond, expected) => {
      const { reader } = readerWith(respond);

      expect(await kindOf(reader.read(LOCATOR))).toBe(expected);
    });

    it("maps a transport failure to network", async () => {
      const { reader } = readerWith(() => {
        throw new TypeError("offline");
      });

      expect(await kindOf(reader.read(LOCATOR))).toBe("network");
    });

    it.each([
      ["a body that is not JSON", () => new Response("nope")],
      ["a JSON array", () => jsonResponse(200, [])],
      ["a missing envelope", () => jsonResponse(200, { imageCount: 0 })],
      [
        "a non-string envelope",
        () => jsonResponse(200, { envelope: 5, imageCount: 0 }),
      ],
      [
        "a non-numeric image count",
        () => jsonResponse(200, { envelope: "e", imageCount: "0" }),
      ],
    ])("maps %s to damaged", async (_name, respond) => {
      const { reader } = readerWith(respond);

      expect(await kindOf(reader.read(LOCATOR))).toBe("damaged");
    });
  });

  describe("failures reading an image", () => {
    async function readImageWith(image: () => Response) {
      const { reader } = readerWith((request) =>
        request.url.pathname === SHARE_PATH
          ? jsonResponse(200, { envelope: "env", imageCount: 1 })
          : image(),
      );
      const share = await reader.read(LOCATOR);
      return share.readImageFile(shareImageFileName(0));
    }

    it("maps 404 to notFound", async () => {
      expect(
        await kindOf(readImageWith(() => jsonResponse(404, { error: "x" }))),
      ).toBe("notFound");
    });

    it("maps a service limit reached answer to rateLimited", async () => {
      expect(
        await kindOf(
          readImageWith(() =>
            jsonResponse(503, { error: "service_limit_reached" }),
          ),
        ),
      ).toBe("rateLimited");
    });

    it("maps 500 to server", async () => {
      expect(
        await kindOf(readImageWith(() => jsonResponse(500, { error: "x" }))),
      ).toBe("server");
    });

    it("maps bytes that are not UTF-8 to damaged", async () => {
      expect(
        await kindOf(
          readImageWith(() => new Response(asBufferSource(new Uint8Array([0xff, 0xfe])))),
        ),
      ).toBe("damaged");
    });
  });
});
