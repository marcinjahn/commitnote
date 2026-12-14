mod reads;
mod rows;
mod schema;
mod writes;

use std::cell::Cell;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use storage_core::api::{CommitResult, decode_json};
use storage_core::auth::{parse_bearer, token_matches};
use storage_core::config::Config;
use storage_core::error::{ErrorKind, STALE_STATUS, retry_after_seconds};
use storage_core::quota::check_body_length;
use storage_core::runtime_error::classify;
use worker::{Date, DurableObject, Env, Method, Request, Response, State, durable_object};

use crate::router::NotesRepoPath;
use rows::CountingSql;

const AUTHORIZATION_HEADER: &str = "Authorization";
const CONTENT_TYPE_HEADER: &str = "Content-Type";
const JSON_CONTENT_TYPE: &str = "application/json";
const RETRY_AFTER_HEADER: &str = "Retry-After";

#[durable_object]
pub struct NotesRepo {
    state: State,
    env: Env,
    tables_exist: Cell<bool>,
}

impl DurableObject for NotesRepo {
    fn new(state: State, env: Env) -> Self {
        Self {
            state,
            env,
            tables_exist: Cell::new(false),
        }
    }

    async fn fetch(&self, mut req: Request) -> worker::Result<Response> {
        let Ok(config) = Config::from_lookup(|name| self.env.var(name).ok().map(|v| v.to_string()))
        else {
            return error_response(ErrorKind::ServerError);
        };
        let sql = CountingSql::new(self.state.storage().sql());
        let mut response = match self.serve(&mut req, &config, &sql).await {
            Ok(response) => response,
            Err(failure) => error_response(failure.kind())?,
        };
        rows::report(&mut response, &sql, config.report_rows_written)?;
        Ok(response)
    }
}

impl NotesRepo {
    /// Reads the request body first, so everything after it runs without yielding and no other
    /// request can interleave between the checks and the writes they guard.
    async fn serve(
        &self,
        req: &mut Request,
        config: &Config,
        sql: &CountingSql,
    ) -> Result<Response, Failure> {
        let path = req.path();
        let route = NotesRepoPath::parse(&path)
            .and_then(|target| Route::parse(&req.method(), target.operation))
            .ok_or(ErrorKind::NotFound)?;
        let body = if route.has_body() {
            req.bytes().await?
        } else {
            Vec::new()
        };
        let query = req.url()?.query().unwrap_or_default().to_owned();
        let ctx = RequestContext {
            state: &self.state,
            sql,
            config,
            authorization: req.headers().get(AUTHORIZATION_HEADER)?,
            body,
        };
        if !matches!(route, Route::Create) && !self.tables_exist(sql)? {
            return Err(ErrorKind::NotFound.into());
        }
        match route {
            Route::PublicParameters => reads::public_parameters(&ctx),
            Route::Head => reads::head(&ctx),
            Route::Tree => reads::tree(&ctx, &query),
            Route::GetBlob(blob_sha) => reads::blob(&ctx, blob_sha),
            Route::Commits => reads::commits(&ctx, &query),
            Route::OldestCommit => reads::oldest_commit(&ctx, &query),
            Route::File => reads::file(&ctx, &query),
            Route::Create => {
                let request = writes::parse_create(&ctx)?;
                self.create_tables(sql)?;
                writes::create(&ctx, &request)
            }
            Route::PutBlob(blob_sha) => writes::put_blob(&ctx, blob_sha),
            Route::Commit => writes::commit(&ctx),
            Route::ReplaceHistory => writes::replace_history(&ctx),
            Route::Authorize => {
                ctx.authorized_meta()?;
                no_content()
            }
        }
    }

    /// Whether this object has ever been created. Answering needs no write, so requests to a
    /// notes repo that does not exist store nothing.
    fn tables_exist(&self, sql: &CountingSql) -> worker::Result<bool> {
        if !self.tables_exist.get() {
            let found: Option<serde_json::Value> = sql.first(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
                vec![schema::MARKER_TABLE.into()],
            )?;
            self.tables_exist.set(found.is_some());
        }
        Ok(self.tables_exist.get())
    }

    fn create_tables(&self, sql: &CountingSql) -> worker::Result<()> {
        if !self.tables_exist.get() {
            for statement in schema::STATEMENTS {
                sql.execute(statement, Vec::new())?;
            }
            self.tables_exist.set(true);
        }
        Ok(())
    }
}

enum Route<'a> {
    PublicParameters,
    Create,
    Head,
    Tree,
    GetBlob(&'a str),
    PutBlob(&'a str),
    Commit,
    Commits,
    OldestCommit,
    File,
    ReplaceHistory,
    Authorize,
}

impl<'a> Route<'a> {
    fn parse(method: &Method, operation: &'a str) -> Option<Self> {
        if let Some(blob_sha) = operation.strip_prefix("/blobs/") {
            return match method {
                Method::Get => Some(Self::GetBlob(blob_sha)),
                Method::Put => Some(Self::PutBlob(blob_sha)),
                _ => None,
            };
        }
        Some(match (method, operation) {
            (Method::Get, "/public-parameters") => Self::PublicParameters,
            (Method::Post, "") => Self::Create,
            (Method::Get, "/head") => Self::Head,
            (Method::Get, "/tree") => Self::Tree,
            (Method::Post, "/commits") => Self::Commit,
            (Method::Get, "/commits") => Self::Commits,
            (Method::Get, "/commits/oldest") => Self::OldestCommit,
            (Method::Get, "/files") => Self::File,
            (Method::Post, "/replace-history") => Self::ReplaceHistory,
            (Method::Post, "/internal/authorize") => Self::Authorize,
            _ => return None,
        })
    }

    fn has_body(&self) -> bool {
        matches!(
            self,
            Self::Create | Self::PutBlob(_) | Self::Commit | Self::ReplaceHistory
        )
    }
}

/// A `files` row: one path of the current tree.
#[derive(Deserialize)]
struct FileRow {
    path: String,
    blob_sha: String,
}

/// Everything a route handler needs; the body is already read, so handlers run synchronously.
struct RequestContext<'a> {
    state: &'a State,
    sql: &'a CountingSql,
    config: &'a Config,
    authorization: Option<String>,
    body: Vec<u8>,
}

/// The single `meta` row of a notes repo; its absence means the notes repo does not exist.
#[derive(Deserialize)]
struct Meta {
    public_parameters: String,
    verifier: String,
    head: String,
    head_seq: i64,
    /// Stored bytes: the byte lengths of the client-controlled columns of every row, as the
    /// `storage_core::quota` row sizes define them.
    bytes_used: u64,
}

impl RequestContext<'_> {
    fn meta(&self) -> worker::Result<Option<Meta>> {
        self.sql.first(
            "SELECT public_parameters, verifier, head, head_seq, bytes_used FROM meta WHERE id = 1",
            Vec::new(),
        )
    }

    fn existing_meta(&self) -> Result<Meta, Failure> {
        Ok(self.meta()?.ok_or(ErrorKind::NotFound)?)
    }

    /// The notes repo must exist (404) and the bearer token must match its verifier (401).
    fn authorized_meta(&self) -> Result<Meta, Failure> {
        let meta = self.existing_meta()?;
        let token = parse_bearer(self.authorization.as_deref())?;
        if token_matches(token, &meta.verifier) {
            Ok(meta)
        } else {
            Err(ErrorKind::Unauthorized.into())
        }
    }

    fn checked_body(&self) -> Result<&[u8], ErrorKind> {
        let length = u64::try_from(self.body.len()).map_err(|_| ErrorKind::TooLarge)?;
        check_body_length(length, self.config)?;
        Ok(&self.body)
    }

    fn json_body<T: DeserializeOwned>(&self) -> Result<T, ErrorKind> {
        decode_json(self.checked_body()?)
    }
}

/// Why a request was not served: a rejection with a known kind, or an error raised by the runtime.
enum Failure {
    Rejected(ErrorKind),
    Runtime(worker::Error),
}

impl Failure {
    fn kind(&self) -> ErrorKind {
        match self {
            Self::Rejected(kind) => *kind,
            Self::Runtime(error) => classify(&error.to_string()),
        }
    }
}

impl From<ErrorKind> for Failure {
    fn from(kind: ErrorKind) -> Self {
        Self::Rejected(kind)
    }
}

impl From<worker::Error> for Failure {
    fn from(error: worker::Error) -> Self {
        Self::Runtime(error)
    }
}

fn json<T: Serialize>(value: &T, status: u16) -> Result<Response, Failure> {
    Ok(Response::from_json(value)?.with_status(status))
}

fn commit_result(result: &CommitResult, ok_status: u16) -> Result<Response, Failure> {
    let status = match result {
        CommitResult::Ok { .. } => ok_status,
        CommitResult::Stale => STALE_STATUS,
    };
    json(result, status)
}

fn no_content() -> Result<Response, Failure> {
    Ok(Response::empty()?.with_status(204))
}

fn error_response(kind: ErrorKind) -> worker::Result<Response> {
    let mut response = Response::ok(kind.body())?.with_status(kind.status());
    let headers = response.headers_mut();
    headers.set(CONTENT_TYPE_HEADER, JSON_CONTENT_TYPE)?;
    if kind == ErrorKind::ServiceLimitReached {
        let retry_after = retry_after_seconds(Date::now().as_millis());
        headers.set(RETRY_AFTER_HEADER, &retry_after.to_string())?;
    }
    Ok(response)
}
