import { describe, expect, it } from "vitest";
import { isStorageError } from "../errors";
import { declaredCapabilities } from "../provider-capabilities";
import type { NotesRepoIdLogin } from "../storage-provider";
import { NATIVE_CAPABILITIES } from "./native-capabilities";
import { createNativeProvider } from "./native-provider";
import type { NotesRepoId } from "./notes-repo-id";
import {
  jsonResponse,
  recordingFetch,
  type FakeResponder,
} from "./testing/recording-fetch";

const REPO = "0123456789abcdefghjkmnpqrstv" as NotesRepoId;
const PARAMETERS_PATH = `/v1/notes-repos/${REPO}/public-parameters`;

function providerWith(respond: FakeResponder) {
  const recording = recordingFetch(respond);
  const provider = createNativeProvider({
    serviceUrl: "http://127.0.0.1:4174",
    fetch: recording.fetch,
  });
  const login = provider.loginMethod as NotesRepoIdLogin;
  return { provider, login, requests: recording.requests };
}

describe("createNativeProvider", () => {
  it("describes Native storage", () => {
    const { provider } = providerWith(() => jsonResponse(500, {}));

    expect(provider.id).toBe("native");
    expect(provider.name).toBe("Native storage");
    expect(provider.capabilities).toBe(NATIVE_CAPABILITIES);
    expect(provider.loginMethod.kind).toBe("notes-repo-id");
  });

  it("creates adapters whose capabilities match the declared ones", () => {
    const { provider } = providerWith(() => jsonResponse(500, {}));

    const adapter = provider.createAdapter(
      { provider: "native", notesRepoId: REPO },
      { accessToken: "token" },
    );

    expect(declaredCapabilities(adapter.capabilities)).toEqual(
      provider.capabilities,
    );
  });

  describe("readPublicParameters", () => {
    it("reads them anonymously", async () => {
      const { login, requests } = providerWith(() =>
        jsonResponse(200, { publicParameters: "params" }),
      );

      expect(await login.readPublicParameters(REPO)).toBe("params");
      expect(requests).toHaveLength(1);
      expect(requests[0].url.pathname).toBe(PARAMETERS_PATH);
      expect(requests[0].authorization).toBeNull();
    });

    it("answers null when the notes repo does not exist", async () => {
      const { login } = providerWith(() =>
        jsonResponse(404, { error: "not_found" }),
      );

      expect(await login.readPublicParameters(REPO)).toBeNull();
    });

    it("rejects when the service fails", async () => {
      const { login } = providerWith(() => jsonResponse(500, {}));

      const error = await login.readPublicParameters(REPO).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(isStorageError(error, "Server")).toBe(true);
    });
  });
});
