import { AUTH_TOKEN_MESSAGE } from "../format/v1";
import { asBufferSource, utf8Encode } from "./base64";

/** HMAC rather than the key itself, because the auth key cannot be exported. */
export async function deriveAuthToken(authKey: CryptoKey): Promise<string> {
  const signature = await crypto.subtle.sign(
    "HMAC",
    authKey,
    asBufferSource(utf8Encode(AUTH_TOKEN_MESSAGE)),
  );
  return Array.from(new Uint8Array(signature), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
