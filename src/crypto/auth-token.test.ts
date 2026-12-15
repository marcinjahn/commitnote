import { describe, expect, it } from "vitest";
import { deriveAuthToken } from "./auth-token";
import { testKeyring } from "./testing/test-keyring";

async function tokenFor(passphrase: string): Promise<string> {
  const { authKey } = await testKeyring(passphrase);
  return deriveAuthToken(authKey!);
}

describe("deriveAuthToken", () => {
  it("derives a 64-character lowercase hex token", async () => {
    expect(await tokenFor("correct horse battery staple")).toMatch(
      /^[0-9a-f]{64}$/,
    );
  });

  it("differs between passphrases", async () => {
    expect(await tokenFor("correct horse battery staple")).not.toBe(
      await tokenFor("another passphrase"),
    );
  });

  it("matches the pinned token", async () => {
    expect(await tokenFor("correct horse battery staple")).toBe(
      "e34d37eb7ea55084ad0683df889fe4974be8caa0ce2212e364c6b843665b54fa",
    );
  });
});
