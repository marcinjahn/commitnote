import { LANDING_URL } from "../app/site-urls";
import { fromBase64Url } from "../crypto/base64";
import { NATIVE_SHARE_ID_PATTERN } from "../forge/native/share-id";
import { PROVIDER_IDS, type ProviderId } from "../forge/provider-id";
import type { ShareLocator, ShareLocatorOf } from "../forge/share-host";

export const SHARE_HASH_PREFIX = "#share=";

const LINK_VERSION = "1";
const LINK_SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const LINK_SECRET_BYTES = 32;

interface ShareLinkCodec<P extends ProviderId> {
  readonly code: string;
  readonly idPattern: RegExp;
  idOf(locator: ShareLocatorOf<P>): string;
  locatorOf(id: string): ShareLocatorOf<P>;
}

const SHARE_LINK_CODECS: { readonly [P in ProviderId]: ShareLinkCodec<P> } = {
  github: {
    code: "gh",
    idPattern: /^[0-9a-f]{20,64}$/,
    idOf: (locator) => locator.gistId,
    locatorOf: (gistId) => ({ provider: "github", gistId }),
  },
  gitlab: {
    code: "gl",
    idPattern: /^[1-9][0-9]{0,18}$/,
    idOf: (locator) => locator.snippetId,
    locatorOf: (snippetId) => ({ provider: "gitlab", snippetId }),
  },
  native: {
    code: "cn",
    idPattern: NATIVE_SHARE_ID_PATTERN,
    idOf: (locator) => locator.shareId,
    locatorOf: (shareId) => ({ provider: "native", shareId, writeSecret: null }),
  },
};

function codecOf<P extends ProviderId>(
  locator: ShareLocatorOf<P>,
): ShareLinkCodec<P> {
  return SHARE_LINK_CODECS[locator.provider];
}

export function isShareHash(hash: string): boolean {
  return hash.startsWith(SHARE_HASH_PREFIX);
}

export const WEB_APP_URL = `${LANDING_URL}app/`;

export function shareLinkBase(
  location: Pick<Location, "origin" | "pathname">,
): string {
  return location.origin + location.pathname;
}

export function formatShareLink(
  base: string,
  locator: ShareLocator,
  linkSecret: string,
): string {
  const codec = codecOf(locator);
  const parts = [LINK_VERSION, codec.code, codec.idOf(locator), linkSecret];
  return `${base}${SHARE_HASH_PREFIX}${parts.join(".")}`;
}

export type ParsedShareLink =
  | {
      readonly kind: "valid";
      readonly locator: ShareLocator;
      readonly linkSecret: string;
    }
  | { readonly kind: "invalid" };

const INVALID: ParsedShareLink = { kind: "invalid" };

function isValidLinkSecret(secret: string): boolean {
  if (!LINK_SECRET_RE.test(secret)) {
    return false;
  }
  try {
    return fromBase64Url(secret).length === LINK_SECRET_BYTES;
  } catch {
    return false;
  }
}

export function parseShareLink(hash: string): ParsedShareLink {
  if (!isShareHash(hash)) {
    return INVALID;
  }
  const parts = hash.slice(SHARE_HASH_PREFIX.length).split(".");
  if (parts[0] !== LINK_VERSION) {
    return INVALID;
  }
  if (parts.length !== 4) {
    return INVALID;
  }
  const [, code, id, linkSecret] = parts;
  for (const provider of PROVIDER_IDS) {
    const codec = SHARE_LINK_CODECS[provider];
    if (codec.code === code) {
      return codec.idPattern.test(id) && isValidLinkSecret(linkSecret)
        ? { kind: "valid", locator: codec.locatorOf(id), linkSecret }
        : INVALID;
    }
  }
  return INVALID;
}
