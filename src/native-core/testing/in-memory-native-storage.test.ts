import { describe, expect, it } from "vitest";
import type { NotesRepoId } from "../../forge/native/notes-repo-id";
import type { StorageProviderRegistry } from "../../forge/registry";
import { withInMemoryNativeStorage } from "./in-memory-native-storage";

const NOTES_REPO_ID = "zzzzzzzzzzzzzzzzzzzzzzzzzzzz" as NotesRepoId;
const CONFIG = '{"formatVersion":1}';

function nativeProvider() {
  const { native } = withInMemoryNativeStorage({} as StorageProviderRegistry);
  if (native === undefined) throw new Error("expected Native storage");
  if (native.loginMethod.kind !== "notes-repo-id") {
    throw new Error("expected the notes repo ID login method");
  }
  return { native, login: native.loginMethod };
}

describe("withInMemoryNativeStorage", () => {
  it("makes every adapter of a deleted notes repo answer NotFound and the ID reusable", async () => {
    const { native, login } = nativeProvider();
    const coordinates = { provider: "native", notesRepoId: NOTES_REPO_ID } as const;
    const first = native.createAdapter(coordinates, { accessToken: "token" });
    const second = native.createAdapter(coordinates, { accessToken: "token" });
    await first.initialize(CONFIG, "init");
    expect(await login.readPublicParameters(NOTES_REPO_ID)).toBe(CONFIG);

    const { dataDeletion } = first.capabilities;
    if (dataDeletion.by !== "app") throw new Error("expected deletion by the app");
    await dataDeletion.deleteNotesRepo();

    expect(await login.readPublicParameters(NOTES_REPO_ID)).toBeNull();
    await expect(second.getHead()).rejects.toMatchObject({ kind: "NotFound" });
    const recreated = native.createAdapter(coordinates, { accessToken: "token" });
    expect(await recreated.inspect()).toEqual({ kind: "empty", canWrite: true });
  });
});
