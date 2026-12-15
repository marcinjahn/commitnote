import type {
  ContractOperation,
  ContractShareOperation,
  ContractSeed,
  ContractSubject,
  StorageAdapterContractHarness,
  InjectedFailure,
} from "../contract/storage-adapter-contract";
import {
  describeStorageAdapterContract,
  inMemorySubjectHooks,
} from "../contract/storage-adapter-contract";
import { StorageError } from "../errors";
import type { ContentCreatingRequest } from "../storage-adapter";
import { createFakeShareStore, type FakeShareStore } from "./fake-share-store";
import { InMemoryGitRepo, seedCommits } from "./in-memory-git-repo";
import { FakeForgeAdapter } from "./fake-forge-adapter";
import { GITHUB_DATA_DELETION } from "../github/github-capabilities";
import { NATIVE_CAPABILITIES } from "../native/native-capabilities";
import type { ProviderCapabilities } from "../provider-capabilities";
import { fakeForgeCapabilities } from "./fake-forge-capabilities";

function translateFailure(failure: InjectedFailure): StorageError | "stale" {
  if (failure.kind === "stale") {
    return "stale";
  }
  if (failure.kind === "RateLimited" || failure.kind === "ServiceLimitReached") {
    return new StorageError(failure.kind, {
      retryAfterMs: failure.retryAfterSeconds * 1000,
    });
  }
  return new StorageError(failure.kind);
}

const stores = new WeakMap<ContractSubject, FakeShareStore>();

function buildSubject(
  capabilities: ProviderCapabilities,
  repo: InMemoryGitRepo,
  options?: { canWrite?: boolean; defaultBranch?: string },
): ContractSubject {
  const contentCreatingRequests: ContentCreatingRequest[] = [];
  const shareStore = createFakeShareStore();
  const adapter = new FakeForgeAdapter({
    shares: { store: shareStore, provider: "github" },
    repo,
    capabilities,
    canWrite: options?.canWrite,
    defaultBranch: options?.defaultBranch,
    onContentCreatingRequest: (request) =>
      contentCreatingRequests.push(request),
  });

  const subject: ContractSubject = {
    adapter,
    contentCreatingRequests,
    ...inMemorySubjectHooks(repo),
    pushFromAnotherDevice: (changes) => adapter.pushFromAnotherDevice(changes),
    failNext: (operation: ContractOperation, failure: InjectedFailure) =>
      adapter.failNext(operation, translateFailure(failure)),
    failNextShare: (
      operation: ContractShareOperation,
      failure: InjectedFailure,
    ) => adapter.failNext(operation, translateFailure(failure)),
  };
  stores.set(subject, shareStore);
  return subject;
}

function harnessFor(
  capabilities: ProviderCapabilities,
): StorageAdapterContractHarness {
  return {
    capabilities,
    unknownCommitId: "0".repeat(40),
    scenarios: { readOnlyRepos: true, branches: true, seededCommitTimes: true },
    throttling: "RateLimited",
    async readShare(subject, locator) {
      return stores.get(subject)?.read(locator) ?? null;
    },

    async createEmpty(options) {
      return buildSubject(capabilities, new InMemoryGitRepo(), options);
    },

    async createPopulated(seed: ContractSeed, options) {
      const repo = new InMemoryGitRepo();
      await seedCommits(repo, seed.commits, seed.branch);
      return buildSubject(capabilities, repo, options);
    },
  };
}

describeStorageAdapterContract(
  "FakeForgeAdapter",
  harnessFor(fakeForgeCapabilities(20, GITHUB_DATA_DELETION)),
);
describeStorageAdapterContract(
  "FakeForgeAdapter with Native storage capabilities",
  harnessFor(NATIVE_CAPABILITIES),
);
