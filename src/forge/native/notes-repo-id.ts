import type { RandomSource } from "../../crypto/random";

declare const notesRepoIdBrand: unique symbol;

/** Canonical form: 28 lowercase Crockford base32 characters, no separators. */
export type NotesRepoId = string & { readonly [notesRepoIdBrand]: true };

const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const ID_LENGTH = 28;
const GROUP_LENGTH = 4;

const ALIASES: Readonly<Record<string, string>> = { i: "1", l: "1", o: "0" };

export function generateNotesRepoId(random: RandomSource): NotesRepoId {
  // 256 is a multiple of 32, so masking a byte to 5 bits is unbiased.
  const bytes = random(ID_LENGTH);
  let id = "";
  for (const byte of bytes) {
    id += ALPHABET[byte & 31];
  }
  return id as NotesRepoId;
}

export function parseNotesRepoId(input: string): NotesRepoId | null {
  let id = "";
  for (const char of input.toLowerCase()) {
    if (char === " " || char === "-") continue;
    id += ALIASES[char] ?? char;
  }
  if (id.length !== ID_LENGTH) return null;
  for (const char of id) {
    if (!ALPHABET.includes(char)) return null;
  }
  return id as NotesRepoId;
}

export function formatNotesRepoId(id: NotesRepoId): string {
  const groups: string[] = [];
  for (let start = 0; start < id.length; start += GROUP_LENGTH) {
    groups.push(id.slice(start, start + GROUP_LENGTH));
  }
  return groups.join("-");
}
