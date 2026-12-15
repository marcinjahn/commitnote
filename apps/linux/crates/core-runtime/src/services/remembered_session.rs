mod cpak;

use std::future::Future;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use commitnote_core_api::Secret;
use commitnote_core_api::shapes::ProviderId;
use futures_util::FutureExt;
use futures_util::future::BoxFuture;
use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use super::{
    LogLevel, Logger, RememberedSessionRecord, RememberedSessionStore, RepoCoordinates,
    ServiceError,
};
use crate::memory::GLibLogger;
use cpak::CpakRememberedSessionStore;

const KEYRING_UNAVAILABLE: &str = "Keyring unavailable";
const ITEM_LABEL: &str = "commitnote remembered session";
const ITEM_KIND: &str = "remembered-session";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const UNLOCK_TIMEOUT: Duration = Duration::from_secs(60);

pub const CPAK_SECRETS_SHIM: &str = "/usr/local/bin/cpak-secrets";

fn keyring_error<E>(_: E) -> ServiceError {
    ServiceError::new(KEYRING_UNAVAILABLE)
}

async fn bounded<T, E>(
    limit: Duration,
    call: impl Future<Output = Result<T, E>>,
) -> Result<T, ServiceError> {
    glib::future_with_timeout(limit, call)
        .await
        .map_err(keyring_error)?
        .map_err(keyring_error)
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionOut<'a> {
    repo_url: Option<&'a str>,
    coordinates: CoordinatesOut<'a>,
    access_token: &'a str,
    keys: KeysOut<'a>,
}

#[derive(Serialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
enum CoordinatesOut<'a> {
    Repository {
        provider: ProviderId,
        owner: &'a str,
        repo: &'a str,
    },
    NotesRepo {
        provider: ProviderId,
        notes_repo_id: &'a str,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct KeysOut<'a> {
    content_key: &'a str,
    name_key: &'a str,
    name_iv_key: &'a str,
    key_check_key: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    auth_key: Option<&'a str>,
}

#[derive(Deserialize, Zeroize, ZeroizeOnDrop)]
#[serde(rename_all = "camelCase")]
struct SessionIn {
    repo_url: Option<String>,
    coordinates: CoordinatesIn,
    access_token: String,
    keys: KeysIn,
}

#[derive(Deserialize, Zeroize, ZeroizeOnDrop)]
#[serde(rename_all = "camelCase")]
struct CoordinatesIn {
    #[zeroize(skip)]
    #[serde(alias = "forge")]
    provider: ProviderId,
    #[serde(default)]
    owner: Option<String>,
    #[serde(default)]
    repo: Option<String>,
    #[serde(default)]
    notes_repo_id: Option<String>,
}

#[derive(Deserialize, Zeroize, ZeroizeOnDrop)]
#[serde(rename_all = "camelCase")]
struct KeysIn {
    content_key: String,
    name_key: String,
    name_iv_key: String,
    key_check_key: String,
    #[serde(default)]
    auth_key: Option<String>,
}

fn encode_record(record: &RememberedSessionRecord) -> Option<Zeroizing<Vec<u8>>> {
    if !record.is_consistent() {
        return None;
    }
    let encode = |key: &[u8]| Zeroizing::new(STANDARD.encode(key));
    let content_key = encode(&record.content_key);
    let name_key = encode(&record.name_key);
    let name_iv_key = encode(&record.name_iv_key);
    let key_check_key = encode(&record.key_check_key);
    let auth_key = record.auth_key.as_deref().map(|key| encode(key));
    let out = SessionOut {
        repo_url: record.repo_url.as_deref(),
        coordinates: match &record.coordinates {
            RepoCoordinates::Repository {
                provider,
                owner,
                repo,
            } => CoordinatesOut::Repository {
                provider: *provider,
                owner,
                repo,
            },
            RepoCoordinates::NotesRepo {
                provider,
                notes_repo_id,
            } => CoordinatesOut::NotesRepo {
                provider: *provider,
                notes_repo_id,
            },
        },
        access_token: record.access_token.expose(),
        keys: KeysOut {
            content_key: &content_key,
            name_key: &name_key,
            name_iv_key: &name_iv_key,
            key_check_key: &key_check_key,
            auth_key: auth_key.as_deref().map(String::as_str),
        },
    };
    let coordinates_len = match &record.coordinates {
        RepoCoordinates::Repository { owner, repo, .. } => owner.len() + repo.len(),
        RepoCoordinates::NotesRepo { notes_repo_id, .. } => notes_repo_id.len(),
    };
    let capacity = 512
        + record.repo_url.as_deref().map_or(0, str::len)
        + coordinates_len
        + record.access_token.expose().len();
    let mut buffer = Zeroizing::new(Vec::with_capacity(capacity));
    serde_json::to_writer(&mut *buffer, &out).ok()?;
    Some(buffer)
}

fn decode_record(bytes: &[u8]) -> Option<RememberedSessionRecord> {
    let mut stored: SessionIn = serde_json::from_slice(bytes).ok()?;
    let decode = |text: &str| STANDARD.decode(text).ok().map(Zeroizing::new);
    let content_key = decode(&stored.keys.content_key)?;
    let name_key = decode(&stored.keys.name_key)?;
    let name_iv_key = decode(&stored.keys.name_iv_key)?;
    let key_check_key = decode(&stored.keys.key_check_key)?;
    let auth_key = match &stored.keys.auth_key {
        Some(text) => Some(decode(text)?),
        None => None,
    };
    let coordinates = RepoCoordinates::from_parts(
        stored.coordinates.provider,
        stored.coordinates.owner.take(),
        stored.coordinates.repo.take(),
        stored.coordinates.notes_repo_id.take(),
    )?;
    let record = RememberedSessionRecord {
        repo_url: stored.repo_url.take(),
        coordinates,
        access_token: Secret::new(std::mem::take(&mut stored.access_token)),
        content_key,
        name_key,
        name_iv_key,
        key_check_key,
        auth_key,
    };
    record.is_consistent().then_some(record)
}

struct KeyringInner {
    keyring: oo7::Keyring,
    app_id: String,
}

impl KeyringInner {
    fn attributes(&self) -> [(&'static str, &str); 2] {
        [("application", self.app_id.as_str()), ("kind", ITEM_KIND)]
    }

    async fn unlocked(&self) -> Result<(), ServiceError> {
        let still_locked = bounded(UNLOCK_TIMEOUT, async {
            if self.keyring.is_locked().await? {
                self.keyring.unlock().await?;
                return self.keyring.is_locked().await;
            }
            Ok(false)
        })
        .await?;
        if still_locked {
            return Err(keyring_error(()));
        }
        Ok(())
    }

    async fn save(&self, record: &RememberedSessionRecord) -> Result<(), ServiceError> {
        let encoded = encode_record(record).ok_or_else(|| keyring_error(()))?;
        let text = std::str::from_utf8(&encoded).map_err(keyring_error)?;
        self.unlocked().await?;
        self.keyring
            .create_item(
                ITEM_LABEL,
                &self.attributes(),
                oo7::Secret::text(text),
                true,
            )
            .await
            .map_err(keyring_error)?;
        Ok(())
    }

    async fn load(&self) -> Result<Option<RememberedSessionRecord>, ServiceError> {
        self.unlocked().await?;
        let items = self
            .keyring
            .search_items(&self.attributes())
            .await
            .map_err(keyring_error)?;
        let Some(item) = items.first() else {
            return Ok(None);
        };
        let secret = item.secret().await.map_err(keyring_error)?;
        Ok(decode_record(secret.as_bytes()))
    }

    async fn clear(&self) -> Result<(), ServiceError> {
        self.unlocked().await?;
        self.keyring
            .delete(&self.attributes())
            .await
            .map_err(keyring_error)
    }
}

#[derive(Clone)]
pub struct KeyringRememberedSessionStore {
    inner: Arc<KeyringInner>,
}

impl KeyringRememberedSessionStore {
    pub async fn open(app_id: &str) -> Result<Self, ServiceError> {
        let keyring = bounded(CONNECT_TIMEOUT, oo7::Keyring::new()).await?;
        let inner = KeyringInner {
            keyring,
            app_id: app_id.to_owned(),
        };
        inner.unlocked().await?;
        Ok(Self {
            inner: Arc::new(inner),
        })
    }
}

impl RememberedSessionStore for KeyringRememberedSessionStore {
    fn save(
        &self,
        record: RememberedSessionRecord,
    ) -> BoxFuture<'static, Result<(), ServiceError>> {
        let inner = self.inner.clone();
        async move { inner.save(&record).await }.boxed()
    }

    fn load(&self) -> BoxFuture<'static, Result<Option<RememberedSessionRecord>, ServiceError>> {
        let inner = self.inner.clone();
        async move { inner.load().await }.boxed()
    }

    fn clear(&self) -> BoxFuture<'static, Result<(), ServiceError>> {
        let inner = self.inner.clone();
        async move { inner.clear().await }.boxed()
    }
}

pub struct HostRememberedSession {
    persistent: Option<Arc<dyn RememberedSessionStore>>,
    persist: Arc<AtomicBool>,
    memory: Arc<Mutex<Option<RememberedSessionRecord>>>,
}

impl HostRememberedSession {
    pub fn memory_only() -> Self {
        Self::new(None)
    }

    pub fn with_store(store: Arc<dyn RememberedSessionStore>) -> Self {
        Self::new(Some(store))
    }

    fn new(persistent: Option<Arc<dyn RememberedSessionStore>>) -> Self {
        Self {
            persistent,
            persist: Arc::new(AtomicBool::new(true)),
            memory: Arc::default(),
        }
    }

    /// Switching to `false` removes the stored item before the returned future completes.
    pub async fn set_persist(&self, persist: bool) -> Result<(), ServiceError> {
        self.persist.store(persist, Ordering::SeqCst);
        match &self.persistent {
            Some(persistent) if !persist => persistent.clear().await,
            _ => Ok(()),
        }
    }
}

impl RememberedSessionStore for HostRememberedSession {
    fn save(
        &self,
        record: RememberedSessionRecord,
    ) -> BoxFuture<'static, Result<(), ServiceError>> {
        let persistent = self.persistent.clone();
        let persist = self.persist.clone();
        let memory = self.memory.clone();
        async move {
            *lock(&memory) = Some(record.clone());
            match persistent {
                Some(persistent) if persist.load(Ordering::SeqCst) => persistent.save(record).await,
                Some(persistent) => persistent.clear().await,
                None => Ok(()),
            }
        }
        .boxed()
    }

    fn load(&self) -> BoxFuture<'static, Result<Option<RememberedSessionRecord>, ServiceError>> {
        let persistent = self.persistent.clone();
        let persist = self.persist.clone();
        let memory = self.memory.clone();
        async move {
            match persistent {
                Some(persistent) if persist.load(Ordering::SeqCst) => persistent.load().await,
                _ => Ok(lock(&memory).clone()),
            }
        }
        .boxed()
    }

    fn clear(&self) -> BoxFuture<'static, Result<(), ServiceError>> {
        let persistent = self.persistent.clone();
        let memory = self.memory.clone();
        async move {
            *lock(&memory) = None;
            match persistent {
                Some(persistent) => persistent.clear().await,
                None => Ok(()),
            }
        }
        .boxed()
    }
}

pub struct RememberedSession {
    pub store: Arc<HostRememberedSession>,
    pub keyring_available: bool,
}

pub async fn open_remembered_session_store(app_id: &str) -> RememberedSession {
    open_remembered_session_store_with(app_id, Path::new(CPAK_SECRETS_SHIM)).await
}

/// Under cpak the Secret Service is unreachable from the sandbox, and its secrets shim, when the
/// package is granted one, reaches the host keyring instead.
pub async fn open_remembered_session_store_with(
    app_id: &str,
    cpak_secrets_shim: &Path,
) -> RememberedSession {
    let opened: Result<Arc<dyn RememberedSessionStore>, ServiceError> =
        if cpak_secrets_shim.exists() {
            CpakRememberedSessionStore::open(cpak_secrets_shim, app_id)
                .await
                .map(|store| Arc::new(store) as _)
        } else {
            KeyringRememberedSessionStore::open(app_id)
                .await
                .map(|store| Arc::new(store) as _)
        };
    match opened {
        Ok(store) => RememberedSession {
            store: Arc::new(HostRememberedSession::with_store(store)),
            keyring_available: true,
        },
        Err(_) => {
            GLibLogger.log(
                LogLevel::Warn,
                "No keyring is available; the session is kept in memory only",
            );
            RememberedSession {
                store: Arc::new(HostRememberedSession::memory_only()),
                keyring_available: false,
            }
        }
    }
}
