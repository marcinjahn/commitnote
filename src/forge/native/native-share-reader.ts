import { utf8Decode } from "../../crypto/base64";
import { isStorageError } from "../errors";
import { defaultFetch } from "../forge-http";
import { isShareImageFileName } from "../share-files";
import { ShareReadError, type ShareReader } from "../share-host";
import { storageServiceErrorFor } from "./storage-service-client";

export interface NativeShareReaderOptions {
  /** An origin, without a trailing slash. */
  readonly serviceUrl: string;
  readonly fetch?: typeof fetch;
}

const IMAGE_FILE_INDEX = /\d+/;

/** The index an image file name stands for, or null for any other name. */
function imageIndexOf(file: string): number | null {
  if (!isShareImageFileName(file)) return null;
  return Number(IMAGE_FILE_INDEX.exec(file)?.[0]);
}

function readErrorFor(error: unknown): ShareReadError {
  if (isStorageError(error, "NotFound")) return new ShareReadError("notFound");
  if (isStorageError(error, "ServiceLimitReached")) {
    return new ShareReadError("rateLimited");
  }
  return new ShareReadError("server");
}

export function createNativeShareReader(
  options: NativeShareReaderOptions,
): ShareReader {
  const { serviceUrl } = options;
  const fetchImpl = options.fetch ?? defaultFetch;

  async function get(path: string): Promise<Response> {
    let response: Response;
    let body: string | null = null;
    try {
      response = await fetchImpl(`${serviceUrl}/v1${path}`, {
        method: "GET",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        cache: "no-store",
      });
      // An HTML page in place of the service's answer is the platform's.
      if (
        !response.ok ||
        response.headers.get("content-type")?.includes("text/html")
      ) {
        body = await response.text();
      }
    } catch {
      throw new ShareReadError("network");
    }
    if (body !== null) {
      throw readErrorFor(storageServiceErrorFor(response, body, Date.now));
    }
    return response;
  }

  return {
    async read(locator) {
      if (locator.provider !== "native") throw new ShareReadError("damaged");
      const sharePath = `/shares/${encodeURIComponent(locator.shareId)}`;
      const response = await get(sharePath);
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw new ShareReadError("damaged");
      }
      const { envelope, imageCount } =
        typeof body === "object" && body !== null
          ? (body as { envelope?: unknown; imageCount?: unknown })
          : {};
      if (typeof envelope !== "string" || typeof imageCount !== "number") {
        throw new ShareReadError("damaged");
      }
      return {
        envelope,
        async readImageFile(file) {
          const index = imageIndexOf(file);
          if (index === null || index >= imageCount) {
            throw new ShareReadError("notFound");
          }
          const image = await get(`${sharePath}/images/${index}`);
          let bytes: Uint8Array;
          try {
            bytes = new Uint8Array(await image.arrayBuffer());
          } catch {
            throw new ShareReadError("network");
          }
          try {
            return utf8Decode(bytes);
          } catch {
            throw new ShareReadError("damaged");
          }
        },
      };
    },
  };
}
