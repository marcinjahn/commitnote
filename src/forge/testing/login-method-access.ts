import type { ProviderId } from "../provider-id";
import type {
  AccessTokenAndRepositoryLogin,
  StorageProvider,
} from "../storage-provider";

/** The provider's access token login, failing when it declares another login method. */
export function accessTokenLoginOf<P extends ProviderId>(
  provider: StorageProvider<P>,
): AccessTokenAndRepositoryLogin<P> {
  const { loginMethod } = provider;
  if (loginMethod.kind !== "access-token-and-repository") {
    throw new Error(
      `expected provider ${provider.id} to log in with an access token`,
    );
  }
  return loginMethod;
}
