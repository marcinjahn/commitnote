import type {
  AccessTokenAndRepositoryLogin,
  StorageProvider,
} from "../storage-provider";

/** The provider's access token login, failing when it declares another login method. */
export function accessTokenLoginOf(
  provider: StorageProvider,
): AccessTokenAndRepositoryLogin {
  const { loginMethod } = provider;
  if (loginMethod.kind !== "access-token-and-repository") {
    throw new Error(
      `expected provider ${provider.id} to log in with an access token`,
    );
  }
  return loginMethod;
}
