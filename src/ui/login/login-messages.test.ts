import { describe, expect, it } from "vitest";
import type { LoginError, LoginStep } from "../../login/login";
import {
  createStorageProviderRegistry,
  storageProviders,
} from "../../forge/registry";
import type { ProviderWording } from "../provider-wording";
import {
  describeLoginError,
  describeLoginStep,
  describeSetUp,
  GENERIC_LOGIN_ERROR,
  loginTagline,
  providerPickerLabel,
  rememberMeHint,
} from "./login-messages";

const GITHUB: ProviderWording = {
  name: "GitHub",
  loginMethod: "access-token-and-repository",
  repositoryLink: true,
};
const NATIVE: ProviderWording = {
  name: "Native storage",
  loginMethod: "notes-repo-id",
  repositoryLink: false,
};

describe("describeLoginError", () => {
  it("describes an unauthorized error", () => {
    const error: LoginError = { kind: "unauthorized" };
    expect(describeLoginError(error, GITHUB)).toBe(
      "The access token is invalid or has expired.",
    );
  });

  it("describes a noAccess error", () => {
    const error: LoginError = { kind: "noAccess" };
    expect(describeLoginError(error, GITHUB)).toBe(
      "The repository was not found, or the access token has no access to it.",
    );
  });

  it("describes a network error", () => {
    const error: LoginError = { kind: "network" };
    expect(describeLoginError(error, GITHUB)).toBe(
      "Could not reach GitHub. Check your connection and try again.",
    );
  });

  it("describes a server error", () => {
    const error: LoginError = { kind: "server" };
    expect(describeLoginError(error, GITHUB)).toBe(
      "GitHub returned an error. Try again later.",
    );
  });

  it("describes a readOnly error", () => {
    const error: LoginError = { kind: "readOnly" };
    expect(describeLoginError(error, GITHUB)).toBe(
      'This access token cannot write to the repository. Give it read and write access to the repository contents.',
    );
  });

  it("describes a foreign repository error", () => {
    const error: LoginError = { kind: "foreign" };
    expect(describeLoginError(error, GITHUB)).toBe(
      "This repository has files commitnote does not use. commitnote accepts an empty repository, one with only a README, LICENSE or .gitignore, or a notes repo. Nothing was changed here.",
    );
  });

  it("describes a newerFormat error", () => {
    const error: LoginError = { kind: "newerFormat", formatVersion: 3 };
    expect(describeLoginError(error, GITHUB)).toBe(
      "This notes repo was created by a newer version of commitnote. Update the app to open it.",
    );
  });

  it("describes a wrongPassphrase error", () => {
    const error: LoginError = { kind: "wrongPassphrase" };
    expect(describeLoginError(error, GITHUB)).toBe("Wrong passphrase.");
  });

  it("describes an initializationRaced error", () => {
    const error: LoginError = { kind: "initializationRaced" };
    expect(describeLoginError(error, GITHUB)).toBe(
      "The repository changed while it was being set up. Check it again.",
    );
  });

  it("describes an unknownNotesRepo error", () => {
    const error: LoginError = { kind: "unknownNotesRepo" };
    expect(describeLoginError(error, NATIVE)).toBe(
      "No notes repo has this ID. Check the ID and try again.",
    );
  });

  it("words a notes repo login that is no longer accepted", () => {
    const error: LoginError = { kind: "unauthorized" };
    expect(describeLoginError(error, NATIVE)).toBe(
      "Native storage no longer accepts the saved login for this notes repo. Log in again.",
    );
  });

  it("words a notes repo that can no longer be found", () => {
    const error: LoginError = { kind: "noAccess" };
    expect(describeLoginError(error, NATIVE)).toBe(
      "This notes repo can no longer be found on Native storage.",
    );
  });

  it("words a colliding notes repo ID", () => {
    const error: LoginError = { kind: "initializationRaced" };
    expect(describeLoginError(error, NATIVE)).toBe(
      "This notes repo ID is already taken. Try again.",
    );
  });

  it.each([
    [{ kind: "network" }, "Could not reach Native storage. Check your connection and try again."],
    [{ kind: "server" }, "Native storage returned an error. Try again later."],
    [{ kind: "wrongPassphrase" }, "Wrong passphrase."],
    [
      { kind: "newerFormat", formatVersion: 3 },
      "This notes repo was created by a newer version of commitnote. Update the app to open it.",
    ],
  ] as [LoginError, string][])("words %j for Native storage", (error, text) => {
    expect(describeLoginError(error, NATIVE)).toBe(text);
  });

  it("describes a reached service limit for both login methods", () => {
    const error: LoginError = { kind: "serviceLimitReached", retryAfterMs: 3_600_000 };
    expect(describeLoginError(error, NATIVE)).toBe(
      "Native storage has reached its daily limit. Try again in 60 minutes.",
    );
    expect(describeLoginError({ ...error, retryAfterMs: 1_000 }, GITHUB)).toBe(
      "GitHub has reached its daily limit. Try again in 1 minute.",
    );
  });

  it("describes a repositoryChanged error", () => {
    const error: LoginError = { kind: "repositoryChanged" };
    expect(describeLoginError(error, GITHUB)).toBe(
      "The repository changed since it was checked. Check it again.",
    );
  });

  it("describes a noMainBranch error", () => {
    const error: LoginError = { kind: "noMainBranch" };
    expect(describeLoginError(error, GITHUB)).toBe(
      "commitnote needs a branch named main, and this repository has none. Nothing was changed here.",
    );
  });

  it("rounds up to whole minutes for rateLimited", () => {
    const error: LoginError = { kind: "rateLimited", retryAfterMs: 61_000 };
    expect(describeLoginError(error, GITHUB)).toBe(
      "GitHub's rate limit was reached. Try again in 2 minutes.",
    );
  });

  it("floors to a minimum of one minute for rateLimited", () => {
    const error: LoginError = { kind: "rateLimited", retryAfterMs: 1_000 };
    expect(describeLoginError(error, GITHUB)).toBe(
      "GitHub's rate limit was reached. Try again in 1 minute.",
    );
  });

  it("uses the singular form for exactly one minute", () => {
    const error: LoginError = { kind: "rateLimited", retryAfterMs: 60_000 };
    expect(describeLoginError(error, GITHUB)).toBe(
      "GitHub's rate limit was reached. Try again in 1 minute.",
    );
  });

  it("uses the plural form for exactly two minutes", () => {
    const error: LoginError = { kind: "rateLimited", retryAfterMs: 120_000 };
    expect(describeLoginError(error, GITHUB)).toBe(
      "GitHub's rate limit was reached. Try again in 2 minutes.",
    );
  });
});

describe("GENERIC_LOGIN_ERROR", () => {
  it("is the generic fallback copy", () => {
    expect(GENERIC_LOGIN_ERROR).toBe("Something went wrong. Try again.");
  });
});

describe("providerPickerLabel", () => {
  const listed = (storageServiceUrl: string | null) =>
    storageProviders(createStorageProviderRegistry({ storageServiceUrl }));

  it("is Git host when only forges are listed", () => {
    expect(providerPickerLabel(listed(null))).toBe("Git host");
  });

  it("is Storage when a notes repo ID provider is listed", () => {
    expect(providerPickerLabel(listed("https://api.example.test"))).toBe(
      "Storage",
    );
  });
});

describe("loginTagline", () => {
  it("keeps the git repository tagline for forges", () => {
    expect(loginTagline(GITHUB)).toBe(
      "Encrypted markdown notes in your own git repository.",
    );
  });

  it("drops the git repository for a notes repo ID provider", () => {
    expect(loginTagline(NATIVE)).toBe(
      "Encrypted markdown notes that only you can read.",
    );
  });
});

describe("rememberMeHint", () => {
  it("mentions the access token for forges", () => {
    expect(rememberMeHint(GITHUB)).toBe(
      "Keeps your access token and keys in this browser until you log out. Use only on your own device.",
    );
  });

  it("mentions only keys for a notes repo ID provider", () => {
    expect(rememberMeHint(NATIVE)).toBe(
      "Keeps your keys in this browser until you log out. Use only on your own device.",
    );
  });
});

describe("describeLoginStep", () => {
  const cases: ReadonlyArray<readonly [LoginStep, string]> = [
    ["listingRepositories", "Loading repositories…"],
    ["checkingRepository", "Checking repository…"],
    ["derivingKeys", "Deriving keys from your passphrase…"],
    ["initializing", "Setting up notes repo…"],
  ];

  for (const [step, expected] of cases) {
    it(`describes the ${step} step`, () => {
      expect(describeLoginStep(step)).toBe(expected);
    });
  }
});

describe("describeSetUp", () => {
  it("describes an empty repository", () => {
    expect(describeSetUp({ base: null, existingFiles: [] })).toBe(
      "This repository is empty. Setting it up as a notes repo adds a commitnote configuration file and a README.",
    );
  });

  it("names the kept files of a repository with a README", () => {
    expect(
      describeSetUp({
        base: { hasReadme: true },
        existingFiles: [".gitignore", "LICENSE", "README.md"],
      }),
    ).toBe(
      "This repository holds only .gitignore, LICENSE and README.md. Setting it up as a notes repo keeps them as they are and adds a commitnote configuration file.",
    );
  });

  it("adds a README when the repository has none", () => {
    expect(
      describeSetUp({ base: { hasReadme: false }, existingFiles: ["LICENSE"] }),
    ).toBe(
      "This repository holds only LICENSE. Setting it up as a notes repo keeps it as it is and adds a commitnote configuration file and a README.",
    );
  });
});
