import { describe, expect, it } from "vitest";
import { secureRandom } from "../../crypto/random";
import {
  formatNotesRepoId,
  generateNotesRepoId,
  parseNotesRepoId,
} from "./notes-repo-id";

const ID = "abcdefghjkmnpqrstvwxyz012345";

describe("generateNotesRepoId", () => {
  it("produces 28 characters from the lowercase Crockford alphabet", () => {
    const id = generateNotesRepoId(secureRandom);

    expect(id).toMatch(/^[0-9a-hjkmnp-tv-z]{28}$/);
  });

  it("produces different IDs from a real random source", () => {
    expect(generateNotesRepoId(secureRandom)).not.toBe(
      generateNotesRepoId(secureRandom),
    );
  });

  it("maps every 5-bit value to one character, ignoring the top bits", () => {
    const id = generateNotesRepoId((length) =>
      Uint8Array.from({ length }, (_, index) => (index % 32) + 32 * (index % 8)),
    );

    expect(id).toBe("0123456789abcdefghjkmnpqrstv");
  });
});

describe("formatNotesRepoId", () => {
  it("groups the ID in 7 groups of 4", () => {
    expect(formatNotesRepoId(parseNotesRepoId(ID)!)).toBe(
      "abcd-efgh-jkmn-pqrs-tvwx-yz01-2345",
    );
  });

  it("round-trips through generate, format and parse", () => {
    const id = generateNotesRepoId(secureRandom);

    expect(parseNotesRepoId(formatNotesRepoId(id))).toBe(id);
  });
});

describe("parseNotesRepoId", () => {
  it("accepts the canonical and the display form", () => {
    expect(parseNotesRepoId(ID)).toBe(ID);
    expect(parseNotesRepoId("abcd-efgh-jkmn-pqrs-tvwx-yz01-2345")).toBe(ID);
  });

  it("is case-insensitive and ignores spaces and misplaced dashes", () => {
    expect(parseNotesRepoId("ABCD EFGH JKMN PQRS TVWX YZ01 2345")).toBe(ID);
    expect(parseNotesRepoId(" abcdefgh-jkmnpqrstvwx--yz012345- ")).toBe(ID);
  });

  it("maps the Crockford aliases i, l and o", () => {
    const canonical = "1".repeat(14) + "0".repeat(14);

    expect(parseNotesRepoId("i".repeat(7) + "L".repeat(7) + "o".repeat(14))).toBe(
      canonical,
    );
  });

  it("rejects u and punctuation", () => {
    expect(parseNotesRepoId(ID.slice(0, 27) + "u")).toBeNull();
    expect(parseNotesRepoId(ID.slice(0, 27) + "!")).toBeNull();
    expect(parseNotesRepoId(ID.slice(0, 27) + "_")).toBeNull();
  });

  it("rejects 27 and 29 characters", () => {
    expect(parseNotesRepoId(ID.slice(0, 27))).toBeNull();
    expect(parseNotesRepoId(ID + "0")).toBeNull();
    expect(parseNotesRepoId("")).toBeNull();
  });
});
