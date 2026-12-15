import type { LoginError, LoginStep } from "../../login/login";
import type { StorageProvider } from "../../forge/storage-provider";
import { notesRepoGoneLoginMessage } from "../data-deletion/data-deletion-messages";
import { describeMinutes } from "../plural";
import type { ProviderWording } from "../provider-wording";

export const GENERIC_LOGIN_ERROR = "Something went wrong. Try again.";

export function describeLoginError(
  error: LoginError,
  provider: ProviderWording,
): string {
  const { name } = provider;
  const byNotesRepoId = provider.loginMethod === "notes-repo-id";
  switch (error.kind) {
    case "unauthorized":
      return byNotesRepoId
        ? `${name} no longer accepts the saved login for this notes repo. Log in again.`
        : "The access token is invalid or has expired.";
    case "noAccess":
      return byNotesRepoId
        ? `This notes repo can no longer be found on ${name}.`
        : "The repository was not found, or the access token has no access to it.";
    case "rateLimited": {
      return `${name}'s rate limit was reached. Try again in ${describeMinutes(error.retryAfterMs)}.`;
    }
    case "serviceLimitReached":
      return `${name} has reached its daily limit. Try again in ${describeMinutes(error.retryAfterMs)}.`;
    case "network":
      return `Could not reach ${name}. Check your connection and try again.`;
    case "server":
      return `${name} returned an error. Try again later.`;
    case "readOnly":
      return 'This access token cannot write to the repository. Give it read and write access to the repository contents.';
    case "foreign":
      return "This repository has files commitnote does not use. commitnote accepts an empty repository, one with only a README, LICENSE or .gitignore, or a notes repo. Nothing was changed here.";
    case "noMainBranch":
      return "commitnote needs a branch named main, and this repository has none. Nothing was changed here.";
    case "newerFormat":
      return "This notes repo was created by a newer version of commitnote. Update the app to open it.";
    case "wrongPassphrase":
      return "Wrong passphrase.";
    case "initializationRaced":
      return byNotesRepoId
        ? "This notes repo ID is already taken. Try again."
        : "The repository changed while it was being set up. Check it again.";
    case "repositoryChanged":
      return "The repository changed since it was checked. Check it again.";
    case "unknownNotesRepo":
      return "No notes repo has this ID. Check the ID and try again.";
    case "notesRepoGone":
      return notesRepoGoneLoginMessage(provider);
  }
}

export function providerPickerLabel(
  providers: readonly Pick<StorageProvider, "loginMethod">[],
): string {
  return providers.some((p) => p.loginMethod.kind === "notes-repo-id")
    ? "Storage"
    : "Git host";
}

export function loginTagline(provider: ProviderWording): string {
  return provider.loginMethod === "notes-repo-id"
    ? "Encrypted markdown notes that only you can read."
    : "Encrypted markdown notes in your own git repository.";
}

export function rememberMeHint(provider: ProviderWording): string {
  return provider.loginMethod === "notes-repo-id"
    ? "Keeps your keys in this browser until you log out. Use only on your own device."
    : "Keeps your access token and keys in this browser until you log out. Use only on your own device.";
}

export function describeLoginStep(step: LoginStep): string {
  switch (step) {
    case "listingRepositories":
      return "Loading repositories…";
    case "checkingRepository":
      return "Checking repository…";
    case "derivingKeys":
      return "Deriving keys from your passphrase…";
    case "initializing":
      return "Setting up notes repo…";
  }
}

export const DEFAULT_ACCESS_TOKEN_HINT =
  "An access token for your notes repository only, with read and write access to its contents.";

export const FOREIGN_REPOSITORY_HINT_LINK = "create an empty private repository";

export const FOREIGN_REPOSITORY_HINT = `To start a new notes repo, ${FOREIGN_REPOSITORY_HINT_LINK} and give the token access to it.`;

export const PUBLIC_REPOSITORY_WARNING =
  "This repository is not private. Your notes stay encrypted, but anyone who can see the repository can see when you save, how many files there are, their sizes and how often you write.";

export const CREATE_NOTES_REPO_DESCRIPTION =
  "Your notes are encrypted on this device with this passphrase. Nobody can reset it for you.";

export const NOTES_REPO_ID_WARNING =
  "Keep this ID and your passphrase somewhere safe, such as a password manager. You need both to open your notes on another device. Keep the ID private. If you lose the ID or the passphrase, your notes cannot be recovered.";

function listNames(names: readonly string[]): string {
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function describeSetUp(pending: {
  readonly base: { readonly hasReadme: boolean } | null;
  readonly existingFiles: readonly string[];
}): string {
  if (pending.base === null || pending.existingFiles.length === 0) {
    return "This repository is empty. Setting it up as a notes repo adds a commitnote configuration file and a README.";
  }
  const files = pending.existingFiles;
  const pronoun = files.length === 1 ? "it" : "them";
  const added = pending.base.hasReadme
    ? "a commitnote configuration file"
    : "a commitnote configuration file and a README";
  return `This repository holds only ${listNames(files)}. Setting it up as a notes repo keeps ${pronoun} as ${files.length === 1 ? "it is" : "they are"} and adds ${added}.`;
}
