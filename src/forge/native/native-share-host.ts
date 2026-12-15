import { toBase64Url, utf8Encode } from "../../crypto/base64";
import { secureRandom } from "../../crypto/random";
import { StorageError, isStorageError } from "../errors";
import type { ShareContent, ShareHost, ShareLocator } from "../share-host";
import type { ContentCreatingOperation } from "../storage-adapter";
import type { NotesRepoId } from "./notes-repo-id";
import { tokenVerifier, type StorageServiceClient } from "./storage-service-client";

export interface NativeShareHostOptions {
  readonly client: StorageServiceClient;
  readonly notesRepoId: NotesRepoId;
  /** The notes repo's current auth token; it changes with a passphrase change. */
  readonly authToken: () => string;
  readonly report: (operation: ContentCreatingOperation) => void;
}

const WRITE_SECRET_BYTES = 32;

type NativeShareLocator = Extract<ShareLocator, { provider: "native" }>;

function writeSecretOf(locator: ShareLocator): {
  shareId: string;
  writeSecret: string;
} {
  if (locator.provider !== "native") throw new StorageError("Server");
  // A locator parsed from a share link carries no write secret.
  if (locator.writeSecret === null) throw new StorageError("Unauthorized");
  return { shareId: locator.shareId, writeSecret: locator.writeSecret };
}

export function createNativeShareHost(
  options: NativeShareHostOptions,
): ShareHost {
  const { client, notesRepoId, authToken, report } = options;

  async function putImages(
    shareId: string,
    writeSecret: string,
    images: readonly string[],
  ): Promise<void> {
    for (const [index, image] of images.entries()) {
      await client.putShareImage(shareId, writeSecret, index, utf8Encode(image));
    }
  }

  async function create(content: ShareContent): Promise<ShareLocator> {
    const writeSecret = toBase64Url(secureRandom(WRITE_SECRET_BYTES));
    report("createShare");
    const shareId = await client.createShare(authToken(), {
      notesRepoId,
      writeVerifier: await tokenVerifier(writeSecret),
      envelope: content.envelope,
      imageCount: content.images.length,
    });
    try {
      await putImages(shareId, writeSecret, content.images);
    } catch (error) {
      // The caller never learns the write secret of a share that failed, so
      // it could not remove the half-filled share itself.
      await client.deleteShare(shareId, writeSecret).catch(() => undefined);
      throw error;
    }
    const locator: NativeShareLocator = {
      provider: "native",
      shareId,
      writeSecret,
    };
    return locator;
  }

  async function update(
    locator: ShareLocator,
    content: ShareContent,
  ): Promise<void> {
    const { shareId, writeSecret } = writeSecretOf(locator);
    report("updateShare");
    await client.updateShare(shareId, writeSecret, {
      envelope: content.envelope,
      imageCount: content.images.length,
    });
    await putImages(shareId, writeSecret, content.images);
  }

  async function remove(locator: ShareLocator): Promise<void> {
    const { shareId, writeSecret } = writeSecretOf(locator);
    report("deleteShare");
    try {
      await client.deleteShare(shareId, writeSecret);
    } catch (error) {
      if (!isStorageError(error, "NotFound")) throw error;
    }
  }

  return { create, update, delete: remove };
}
