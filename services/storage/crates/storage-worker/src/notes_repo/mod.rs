mod reads;
mod schema;
mod writes;

use serde::Deserialize;
use storage_core::api::CommitResult;
use storage_core::auth::{parse_bearer, token_matches};
use storage_core::config::Config;
use storage_core::error::{ErrorKind, STALE_STATUS};
use worker::{DurableObject, Env, Method, Request, Response, State, durable_object};

use crate::http::{
    AUTHORIZATION_HEADER, Failure, config, config_error_response, failure_response, json,
    no_content,
};
use crate::object_tables::ObjectTables;
use crate::router::NotesRepoPath;
use crate::sql::{self, CountingSql};

#[durable_object]
pub struct NotesRepo {
    state: State,
    env: Env,
    tables: ObjectTables,
}

impl DurableObject for NotesRepo {
    fn new(state: State, env: Env) -> Self {
        Self {
            state,
            env,
            tables: ObjectTables::new(schema::MARKER_TABLE, &schema::STATEMENTS),
        }
    }

    async fn fetch(&self, mut req: Request) -> worker::Result<Response> {
        let config = match config(&self.env) {
            Ok(config) => config,
            Err(error) => return config_error_response(&error),
        };
        let sql = CountingSql::new(self.state.storage().sql());
        let mut response = match self.serve(&mut req, &config, &sql).await {
            Ok(response) => response,
            Err(failure) => failure_response(&failure)?,
        };
        sql::report(&mut response, &sql, config.report_rows_written)?;
        Ok(response)
    }
}

impl NotesRepo {
    /// Reads the request body first, so everything after it up to the final write or deletion runs
    /// without yielding and no other request can interleave between the checks and the writes
    /// they guard.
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
        if !matches!(route, Route::Create) && !self.tables.exists(sql)? {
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
                self.tables.create(sql)?;
                writes::create(&ctx, &request)
            }
            Route::PutBlob(blob_sha) => writes::put_blob(&ctx, blob_sha),
            Route::Commit => writes::commit(&ctx),
            Route::ReplaceHistory => writes::replace_history(&ctx),
            Route::Authorize => {
                ctx.authorized_meta()?;
                no_content()
            }
            Route::Delete => {
                ctx.authorized_meta()?;
                self.delete().await
            }
        }
    }

    /// Deleting all storage also drops the tables, so later requests find no notes repo and
    /// answer 404 until one is created again.
    async fn delete(&self) -> Result<Response, Failure> {
        self.tables.delete_all(&self.state.storage()).await?;
        no_content()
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
    Delete,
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
            (Method::Delete, "") => Self::Delete,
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
}

fn commit_result(result: &CommitResult, ok_status: u16) -> Result<Response, Failure> {
    let status = match result {
        CommitResult::Ok { .. } => ok_status,
        CommitResult::Stale => STALE_STATUS,
    };
    json(result, status)
}
