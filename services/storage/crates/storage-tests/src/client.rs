//! A small client for the public API of the storage service, shared by the HTTP-level tests and
//! the timing probe. It speaks plain JSON and bytes over HTTP and shares no code with the service.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub use reqwest::Method;
use reqwest::header::HeaderMap;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub const URL_VARIABLE: &str = "STORAGE_SERVICE_URL";
pub const CAP_VARIABLE: &str = "STORAGE_SERVICE_CAP_BYTES";
pub const ALLOWED_ORIGIN: &str = "https://commitnote.eu";
pub const MAX_REQUEST_BODY_BYTES: usize = 7_340_032;
pub const ROWS_WRITTEN_HEADER: &str = "Commitnote-Rows-Written";

const ID_ALPHABET: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
const TOKEN_ALPHABET: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-._~";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(120);

fn required_variable(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| {
        panic!("the environment variable {name} must be set to run the HTTP tests")
    })
}

/// The per-notes-repo storage cap the server under test was started with.
pub fn cap_bytes() -> u64 {
    required_variable(CAP_VARIABLE)
        .parse()
        .unwrap_or_else(|_| panic!("{CAP_VARIABLE} must be a number of bytes"))
}

/// A string of `len` characters drawn from `alphabet`, unpredictable enough that concurrent test
/// processes never collide: it hashes the time, the process id and a counter.
pub fn random_string(alphabet: &[u8], len: usize) -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let mut out = String::with_capacity(len);
    while out.len() < len {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_nanos());
        let digest = Sha256::new()
            .chain_update(nanos.to_le_bytes())
            .chain_update(std::process::id().to_le_bytes())
            .chain_update(COUNTER.fetch_add(1, Ordering::Relaxed).to_le_bytes())
            .finalize();
        for byte in digest {
            if out.len() < len {
                out.push(char::from(alphabet[usize::from(byte) % alphabet.len()]));
            }
        }
    }
    out
}

pub fn sha256_hex(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}

/// A 40-character lowercase hex blob identifier derived from the content, so equal content shares
/// one blob. The service does not verify blob identifiers.
pub fn blob_sha(data: &[u8]) -> String {
    sha256_hex(data)[..40].to_owned()
}

/// A 64-character lowercase hex identifier that no commit has.
pub fn unknown_commit_id() -> String {
    "b".repeat(64)
}

pub fn put_text(path: &str, text: &str) -> Value {
    json!({"kind": "put-text", "path": path, "blobSha": blob_sha(text.as_bytes()), "text": text})
}

pub fn put(path: &str, blob_sha: &str) -> Value {
    json!({"kind": "put", "path": path, "blobSha": blob_sha})
}

pub fn delete(path: &str) -> Value {
    json!({"kind": "delete", "path": path})
}

/// Percent-encodes a query parameter value.
pub fn encode(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

#[derive(Clone)]
pub struct Service {
    http: reqwest::Client,
    base_url: String,
}

impl Service {
    pub fn new(base_url: &str) -> Self {
        let http = reqwest::Client::builder()
            .timeout(REQUEST_TIMEOUT)
            .build()
            .expect("the HTTP client can be built");
        Self {
            http,
            base_url: base_url.trim_end_matches('/').to_owned(),
        }
    }

    pub fn from_env() -> Self {
        Self::new(&required_variable(URL_VARIABLE))
    }

    pub fn request(&self, method: Method, path: &str) -> Call {
        Call {
            builder: self
                .http
                .request(method, format!("{}{path}", self.base_url)),
        }
    }
}

pub struct Call {
    builder: reqwest::RequestBuilder,
}

impl Call {
    pub fn bearer(self, token: &str) -> Self {
        self.header("Authorization", &format!("Bearer {token}"))
    }

    pub fn header(self, name: &str, value: &str) -> Self {
        Self {
            builder: self.builder.header(name, value),
        }
    }

    pub fn origin(self, origin: &str) -> Self {
        self.header("Origin", origin)
    }

    pub fn json(self, body: &Value) -> Self {
        let body = serde_json::to_vec(body).expect("a JSON value serializes");
        Self {
            builder: self
                .builder
                .header("Content-Type", "application/json")
                .body(body),
        }
    }

    pub fn bytes(self, body: Vec<u8>) -> Self {
        Self {
            builder: self.builder.body(body),
        }
    }

    pub async fn send(self) -> Reply {
        let response = self
            .builder
            .send()
            .await
            .expect("the storage service answers the request");
        let status = response.status().as_u16();
        let headers = response.headers().clone();
        let body = response
            .bytes()
            .await
            .expect("the response body can be read")
            .to_vec();
        Reply {
            status,
            headers,
            body,
        }
    }
}

#[derive(Debug)]
pub struct Reply {
    pub status: u16,
    pub headers: HeaderMap,
    pub body: Vec<u8>,
}

impl Reply {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name)?.to_str().ok()
    }

    pub fn rows_written(&self) -> Option<u64> {
        self.header(ROWS_WRITTEN_HEADER)?.parse().ok()
    }

    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.body)
            .unwrap_or_else(|_| panic!("expected a JSON body, got {self:?}"))
    }

    /// Fails with the whole reply unless the status is `status`.
    pub fn expect(self, status: u16) -> Self {
        assert_eq!(self.status, status, "unexpected reply {self:?}");
        self
    }

    pub fn expect_error(self, status: u16, code: &str) -> Self {
        let reply = self.expect(status);
        assert_eq!(reply.json(), json!({"error": code}), "reply {reply:?}");
        reply
    }

    pub fn expect_stale(self) -> Self {
        let reply = self.expect(409);
        assert_eq!(reply.json(), json!({"result": "stale"}), "reply {reply:?}");
        reply
    }

    /// The head of a successful commit-like reply.
    pub fn expect_head(self, status: u16) -> String {
        let reply = self.expect(status);
        let body = reply.json();
        assert_eq!(body["result"], "ok", "reply {reply:?}");
        body["head"]
            .as_str()
            .unwrap_or_else(|| panic!("reply without a head {reply:?}"))
            .to_owned()
    }
}

/// A notes repo with its own random identifier and auth token.
#[derive(Clone)]
pub struct NotesRepo {
    service: Service,
    id: String,
    token: String,
}

impl NotesRepo {
    pub fn new(service: &Service) -> Self {
        Self {
            service: service.clone(),
            id: random_string(ID_ALPHABET, 32),
            token: random_string(TOKEN_ALPHABET, 40),
        }
    }

    /// The same notes repo addressed with another auth token, as after a passphrase change.
    pub fn with_token(&self, token: &str) -> Self {
        Self {
            token: token.to_owned(),
            ..self.clone()
        }
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn token(&self) -> &str {
        &self.token
    }

    pub fn verifier(&self) -> String {
        verifier_of(&self.token)
    }

    pub fn path(&self, operation: &str) -> String {
        format!("/v1/notes-repos/{}{operation}", self.id)
    }

    pub fn anonymous(&self, method: Method, operation: &str) -> Call {
        self.service.request(method, &self.path(operation))
    }

    pub fn call(&self, method: Method, operation: &str) -> Call {
        self.anonymous(method, operation).bearer(&self.token)
    }

    pub async fn create(&self, files: &[(&str, &str)]) -> Reply {
        let body = create_body(&self.verifier(), "initial-parameters", files);
        self.anonymous(Method::POST, "").json(&body).send().await
    }

    /// Creates the notes repo and returns its first head.
    pub async fn create_ok(&self, files: &[(&str, &str)]) -> String {
        self.create(files).await.expect_head(201)
    }

    pub async fn head(&self) -> String {
        let reply = self.call(Method::GET, "/head").send().await.expect(200);
        reply.json()["head"].as_str().expect("a head").to_owned()
    }

    pub async fn commit(&self, parent: &str, changes: Vec<Value>) -> Reply {
        self.commit_with_message(parent, "save", changes).await
    }

    pub async fn commit_with_message(
        &self,
        parent: &str,
        message: &str,
        changes: Vec<Value>,
    ) -> Reply {
        self.call(Method::POST, "/commits")
            .json(&json!({"parent": parent, "message": message, "changes": changes}))
            .send()
            .await
    }

    /// Commits `changes` on `parent` and returns the new head.
    pub async fn commit_ok(&self, parent: &str, changes: Vec<Value>) -> String {
        self.commit(parent, changes).await.expect_head(200)
    }

    pub async fn put_blob(&self, blob_sha: &str, data: Vec<u8>) -> Reply {
        self.call(Method::PUT, &format!("/blobs/{blob_sha}"))
            .bytes(data)
            .send()
            .await
    }

    pub async fn get_blob(&self, blob_sha: &str) -> Reply {
        self.call(Method::GET, &format!("/blobs/{blob_sha}"))
            .send()
            .await
    }

    pub async fn tree_page(&self, commit: &str, cursor: Option<&str>, limit: u32) -> Value {
        let mut operation = format!("/tree?commit={commit}&limit={limit}");
        if let Some(cursor) = cursor {
            operation.push_str(&format!("&cursor={}", encode(cursor)));
        }
        self.call(Method::GET, &operation)
            .send()
            .await
            .expect(200)
            .json()
    }

    /// Every tree entry at `commit` in path order, read page by page, and the number of pages.
    pub async fn tree(&self, commit: &str, limit: u32) -> (Vec<(String, String)>, usize) {
        let mut entries = Vec::new();
        let mut pages = 0;
        let mut cursor: Option<String> = None;
        loop {
            let page = self.tree_page(commit, cursor.as_deref(), limit).await;
            pages += 1;
            for entry in page["entries"].as_array().expect("entries") {
                entries.push((
                    entry["path"].as_str().expect("path").to_owned(),
                    entry["blobSha"].as_str().expect("blobSha").to_owned(),
                ));
            }
            match page["nextCursor"].as_str() {
                Some(next) => cursor = Some(next.to_owned()),
                None => return (entries, pages),
            }
        }
    }

    pub async fn commits(&self, from: &str, path: &str, cursor: Option<&str>, limit: u32) -> Value {
        let mut operation = format!("/commits?from={from}&path={}&limit={limit}", encode(path));
        if let Some(cursor) = cursor {
            operation.push_str(&format!("&cursor={}", encode(cursor)));
        }
        self.call(Method::GET, &operation)
            .send()
            .await
            .expect(200)
            .json()
    }

    pub async fn oldest_commit(&self, from: &str, path: &str) -> Value {
        self.call(
            Method::GET,
            &format!("/commits/oldest?from={from}&path={}", encode(path)),
        )
        .send()
        .await
        .expect(200)
        .json()["commit"]
            .clone()
    }

    /// The text of `path` at `commit`, or `None` when the path does not exist there.
    pub async fn file_text(&self, commit: &str, path: &str) -> Option<String> {
        let body = self
            .call(
                Method::GET,
                &format!("/files?commit={commit}&path={}", encode(path)),
            )
            .send()
            .await
            .expect(200)
            .json();
        body["file"]["text"].as_str().map(str::to_owned)
    }

    pub async fn replace_history(&self, head: &str) -> Reply {
        self.call(Method::POST, "/replace-history")
            .json(&json!({"head": head, "message": "history replaced"}))
            .send()
            .await
    }

    pub async fn delete(&self) -> Reply {
        self.call(Method::DELETE, "").send().await
    }

    pub async fn public_parameters(&self) -> String {
        self.anonymous(Method::GET, "/public-parameters")
            .send()
            .await
            .expect(200)
            .json()["publicParameters"]
            .as_str()
            .expect("public parameters")
            .to_owned()
    }
}

pub fn verifier_of(token: &str) -> String {
    sha256_hex(token.as_bytes())
}

pub fn create_body(verifier: &str, public_parameters: &str, files: &[(&str, &str)]) -> Value {
    let changes: Vec<Value> = files
        .iter()
        .map(|(path, text)| put_text(path, text))
        .collect();
    json!({
        "publicParameters": public_parameters,
        "verifier": verifier,
        "message": "create",
        "changes": changes,
    })
}

/// A share with a random write secret, created on behalf of `notes_repo`.
pub struct Share {
    service: Service,
    pub id: String,
    pub write_secret: String,
}

impl Share {
    pub async fn create(
        service: &Service,
        notes_repo: &NotesRepo,
        envelope: &str,
        image_count: u32,
    ) -> (Share, Reply) {
        let write_secret = random_string(TOKEN_ALPHABET, 40);
        let reply = service
            .request(Method::POST, "/v1/shares")
            .bearer(notes_repo.token())
            .json(&json!({
                "notesRepoId": notes_repo.id(),
                "writeVerifier": verifier_of(&write_secret),
                "envelope": envelope,
                "imageCount": image_count,
            }))
            .send()
            .await;
        let id = reply.json()["shareId"]
            .as_str()
            .unwrap_or_default()
            .to_owned();
        let share = Share {
            service: service.clone(),
            id,
            write_secret,
        };
        (share, reply)
    }

    pub fn path(&self, operation: &str) -> String {
        format!("/v1/shares/{}{operation}", self.id)
    }

    pub fn anonymous(&self, method: Method, operation: &str) -> Call {
        self.service.request(method, &self.path(operation))
    }

    pub fn call(&self, method: Method, operation: &str) -> Call {
        self.anonymous(method, operation).bearer(&self.write_secret)
    }
}
