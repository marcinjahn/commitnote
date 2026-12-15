import { removeLastView } from "../app/last-view";
import { removeCachedTree } from "../blob-cache/cached-tree";
import type { SessionStore, StorageLike } from "./session-store";

/**
 * The places one device keeps data for a notes repo. Device-wide preferences
 * (color mode, device settings, the last-used storage and repository hints,
 * sidebar width, dismissed bars) are not among them and stay.
 */
export interface LocalDataStores {
  readonly rememberedSession: Pick<SessionStore, "clear">;
  readonly blobCache: { deleteAll(): Promise<void> };
  readonly drafts: { discard(): void | Promise<void> };
  /** The key/value storage of last view and cached tree; undefined is the platform default. */
  readonly deviceStorage?: StorageLike | null | undefined;
}

/**
 * Removes this device's local data. Every piece is attempted even when an
 * earlier one fails; the first failure is rethrown at the end. A null
 * `repoKey` stands for no known notes repo: only the pieces that are not
 * keyed by one are removed.
 */
export async function removeLocalData(
  stores: LocalDataStores,
  repoKey: string | null,
): Promise<void> {
  const failures: unknown[] = [];
  const attempt = async (piece: () => void | Promise<void>): Promise<void> => {
    try {
      await piece();
    } catch (error) {
      failures.push(error);
    }
  };
  await attempt(() => stores.rememberedSession.clear());
  await attempt(() => stores.blobCache.deleteAll());
  await attempt(() => stores.drafts.discard());
  if (repoKey !== null) {
    await attempt(() => removeLastView(repoKey, stores.deviceStorage));
    await attempt(() => removeCachedTree(repoKey, stores.deviceStorage));
  }
  if (failures.length > 0) throw failures[0];
}
