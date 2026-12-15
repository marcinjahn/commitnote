use serde::Deserialize;
use storage_core::api::{CommitResult, CreateShareRequest, ShareContent, decode_json};
use storage_core::auth::{parse_bearer, token_matches};
use storage_core::changes::{validate_create_share, validate_share_content};
use storage_core::config::Config;
use storage_core::error::{ErrorKind, STALE_STATUS};
use storage_core::quota::{check_body_length, check_share};
use worker::{
    DurableObject, Env, Method, Request, Response, SqlStorageValue, State, durable_object,
};

use crate::http::{
    AUTHORIZATION_HEADER, Failure, byte_length, checked_body, config, config_error_response,
    failure_response, json, json_body, no_content,
};
use crate::object_tables::ObjectTables;
use crate::router::SharePath;
use crate::runtime_interop::transaction_sync;
use crate::sql::{self, CountingSql};

/// The path on which the Worker creates a share; it is not reachable from outside the Worker.
pub const CREATE_PATH: &str = "/internal/create";

/// The table whose presence marks an object as created.
const MARKER_TABLE: &str = "share";

const SCHEMA: [&str; 2] = [
    "CREATE TABLE IF NOT EXISTS share (id INTEGER PRIMARY KEY CHECK (id = 1), write_verifier TEXT NOT NULL, envelope TEXT NOT NULL, image_count INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS images (idx INTEGER PRIMARY KEY, data BLOB NOT NULL)",
];

/// Decodes and checks the body of a share creation request, so the Worker and the share object
/// apply the same rules.
pub fn parse_create_request(body: &[u8], config: &Config) -> Result<CreateShareRequest, ErrorKind> {
    check_body_length(byte_length(body), config)?;
    let request: CreateShareRequest = decode_json(body)?;
    validate_create_share(&request)?;
    check_share(
        request.image_count,
        byte_length(request.envelope.as_bytes()),
        config,
    )?;
    Ok(request)
}

#[durable_object]
pub struct Share {
    state: State,
    env: Env,
    tables: ObjectTables,
}

impl DurableObject for Share {
    fn new(state: State, env: Env) -> Self {
        Self {
            state,
            env,
            tables: ObjectTables::new(MARKER_TABLE, &SCHEMA),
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

impl Share {
    /// Reads the request body first, so everything after it up to the final write runs without
    /// yielding and no other request can interleave between the checks and the writes they guard.
    async fn serve(
        &self,
        req: &mut Request,
        config: &Config,
        sql: &CountingSql,
    ) -> Result<Response, Failure> {
        let path = req.path();
        let route = Route::parse(&req.method(), &path).ok_or(ErrorKind::NotFound)?;
        let body = if route.has_body() {
            req.bytes().await?
        } else {
            Vec::new()
        };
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
            Route::Create => {
                let request = parse_create_request(&ctx.body, config)?;
                self.tables.create(sql)?;
                create(&ctx, &request)
            }
            Route::Read => read(&ctx),
            Route::Update => update(&ctx),
            Route::Delete => {
                ctx.authorized_share()?;
                self.delete().await
            }
            Route::GetImage(index) => get_image(&ctx, index),
            Route::PutImage(index) => put_image(&ctx, index),
        }
    }

    /// Deleting all storage also drops the tables, so later requests find no share and answer
    /// 404 until a new one is created.
    async fn delete(&self) -> Result<Response, Failure> {
        self.state.storage().delete_all().await?;
        self.tables.forget();
        no_content()
    }
}

enum Route<'a> {
    Create,
    Read,
    Update,
    Delete,
    GetImage(&'a str),
    PutImage(&'a str),
}

impl<'a> Route<'a> {
    fn parse(method: &Method, path: &'a str) -> Option<Self> {
        if path == CREATE_PATH {
            return matches!(method, Method::Post).then_some(Self::Create);
        }
        let operation = SharePath::parse(path)?.operation;
        if let Some(index) = operation.strip_prefix("/images/") {
            return match method {
                Method::Get => Some(Self::GetImage(index)),
                Method::Put => Some(Self::PutImage(index)),
                _ => None,
            };
        }
        match (method, operation) {
            (Method::Get, "") => Some(Self::Read),
            (Method::Put, "") => Some(Self::Update),
            (Method::Delete, "") => Some(Self::Delete),
            _ => None,
        }
    }

    fn has_body(&self) -> bool {
        matches!(self, Self::Create | Self::Update | Self::PutImage(_))
    }
}

/// Everything a route handler needs; the body is already read, so handlers run synchronously.
struct RequestContext<'a> {
    state: &'a State,
    sql: &'a CountingSql,
    config: &'a Config,
    authorization: Option<String>,
    body: Vec<u8>,
}

/// The single `share` row; its absence means the share does not exist.
#[derive(Deserialize)]
struct ShareRow {
    write_verifier: String,
    envelope: String,
    image_count: u32,
}

#[derive(Deserialize)]
struct ByteTotal {
    total: u64,
}

impl RequestContext<'_> {
    fn share(&self) -> worker::Result<Option<ShareRow>> {
        self.sql.first(
            "SELECT write_verifier, envelope, image_count FROM share WHERE id = 1",
            Vec::new(),
        )
    }

    fn existing_share(&self) -> Result<ShareRow, Failure> {
        Ok(self.share()?.ok_or(ErrorKind::NotFound)?)
    }

    /// The share must exist (404) and the bearer token must match its write verifier (401).
    fn authorized_share(&self) -> Result<ShareRow, Failure> {
        let share = self.existing_share()?;
        let token = parse_bearer(self.authorization.as_deref())?;
        if token_matches(token, &share.write_verifier) {
            Ok(share)
        } else {
            Err(ErrorKind::Unauthorized.into())
        }
    }

    fn image_bytes(&self, condition: &str, bindings: Vec<SqlStorageValue>) -> worker::Result<u64> {
        let total: Option<ByteTotal> = self.sql.first(
            &format!(
                "SELECT COALESCE(SUM(LENGTH(data)), 0) AS total FROM images WHERE {condition}"
            ),
            bindings,
        )?;
        Ok(total.map_or(0, |total| total.total))
    }
}

fn create(ctx: &RequestContext<'_>, request: &CreateShareRequest) -> Result<Response, Failure> {
    if ctx.share()?.is_some() {
        return json(&CommitResult::Stale, STALE_STATUS);
    }
    ctx.sql.execute(
        "INSERT INTO share (id, write_verifier, envelope, image_count) VALUES (1, ?, ?, ?)",
        vec![
            request.write_verifier.as_str().into(),
            request.envelope.as_str().into(),
            i64::from(request.image_count).into(),
        ],
    )?;
    Ok(Response::empty()?.with_status(201))
}

fn read(ctx: &RequestContext<'_>) -> Result<Response, Failure> {
    let share = ctx.existing_share()?;
    json(
        &ShareContent {
            envelope: share.envelope,
            image_count: share.image_count,
        },
        200,
    )
}

fn update(ctx: &RequestContext<'_>) -> Result<Response, Failure> {
    ctx.authorized_share()?;
    let content: ShareContent = json_body(&ctx.body, ctx.config)?;
    validate_share_content(&content)?;
    let image_count = i64::from(content.image_count);
    transaction_sync(ctx.state, || -> Result<(), Failure> {
        let kept_bytes = ctx.image_bytes("idx < ?", vec![image_count.into()])?;
        check_share(
            content.image_count,
            byte_length(content.envelope.as_bytes()).saturating_add(kept_bytes),
            ctx.config,
        )?;
        ctx.sql.execute(
            "UPDATE share SET envelope = ?, image_count = ? WHERE id = 1",
            vec![content.envelope.as_str().into(), image_count.into()],
        )?;
        ctx.sql.execute(
            "DELETE FROM images WHERE idx >= ?",
            vec![image_count.into()],
        )?;
        Ok(())
    })?;
    no_content()
}

fn get_image(ctx: &RequestContext<'_>, index: &str) -> Result<Response, Failure> {
    ctx.existing_share()?;
    let index = parse_index(index)?;
    let row = ctx.sql.first_raw(
        "SELECT data FROM images WHERE idx = ?",
        vec![i64::from(index).into()],
    )?;
    match row.and_then(|columns| columns.into_iter().next()) {
        None => Err(ErrorKind::NotFound.into()),
        Some(SqlStorageValue::Blob(data)) => Ok(Response::from_bytes(data)?),
        Some(_) => Err(worker::Error::RustError("image data is not a blob".into()).into()),
    }
}

fn put_image(ctx: &RequestContext<'_>, index: &str) -> Result<Response, Failure> {
    let share = ctx.authorized_share()?;
    let index = parse_index(index)?;
    if index >= share.image_count {
        return Err(ErrorKind::BadRequest.into());
    }
    let data = checked_body(&ctx.body, ctx.config)?;
    let index = i64::from(index);
    let other_images = ctx.image_bytes("idx <> ?", vec![index.into()])?;
    let total = byte_length(share.envelope.as_bytes())
        .saturating_add(other_images)
        .saturating_add(byte_length(data));
    check_share(share.image_count, total, ctx.config)?;
    ctx.sql.execute(
        "INSERT INTO images (idx, data) VALUES (?, ?) \
         ON CONFLICT (idx) DO UPDATE SET data = excluded.data",
        vec![index.into(), SqlStorageValue::Blob(data.to_vec())],
    )?;
    no_content()
}

/// An image index is a decimal integer.
fn parse_index(raw: &str) -> Result<u32, ErrorKind> {
    let digits = !raw.is_empty() && raw.bytes().all(|byte| byte.is_ascii_digit());
    digits
        .then(|| raw.parse().ok())
        .flatten()
        .ok_or(ErrorKind::BadRequest)
}
