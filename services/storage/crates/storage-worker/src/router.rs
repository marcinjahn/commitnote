use storage_core::api::CreateShareResponse;
use storage_core::config::Config;
use storage_core::error::ErrorKind;
use storage_core::ids::{validate_notes_repo_id, validate_share_id};
use worker::{Env, Headers, Method, ObjectNamespace, Request, RequestInit, Response};

use crate::http::{
    self, AUTHORIZATION_HEADER, CONTENT_TYPE_HEADER, Failure, JSON_CONTENT_TYPE,
    config_error_response, failure_response, json,
};
use crate::runtime_interop::{Placement, placed_namespace};
use crate::share::{CREATE_PATH, parse_create_request};

const NOTES_REPOS_PREFIX: &str = "/v1/notes-repos/";
const SHARES_PATH: &str = "/v1/shares";
const SHARES_PREFIX: &str = "/v1/shares/";
const INTERNAL_OPERATION: &str = "/internal";
const NOTES_REPO_BINDING: &str = "NOTES_REPO";
const SHARE_BINDING: &str = "SHARE";

/// Requests to a Durable Object need an absolute URL; the host is never resolved.
const OBJECT_ORIGIN: &str = "https://storage.internal";

/// Local workerd rejects jurisdiction-scoped namespaces ("Jurisdiction restrictions are not
/// implemented in workerd"), so the local `dev` recipe sets this variable to address the unscoped
/// namespace instead. The deployment configuration check rejects it in `wrangler.toml`, so a
/// deployed Worker always places notes repos and shares in the EU.
const LOCAL_UNSCOPED_DURABLE_OBJECTS_VAR: &str = "LOCAL_UNSCOPED_DURABLE_OBJECTS";

/// A request path addressing one notes repo: `/v1/notes-repos/{notes_repo_id}{operation}`, where
/// `operation` is empty or starts with `/`.
pub struct NotesRepoPath<'a> {
    pub notes_repo_id: &'a str,
    pub operation: &'a str,
}

impl<'a> NotesRepoPath<'a> {
    pub fn parse(path: &'a str) -> Option<Self> {
        let (notes_repo_id, operation) = split_id(path.strip_prefix(NOTES_REPOS_PREFIX)?);
        validate_notes_repo_id(notes_repo_id)
            .is_ok()
            .then_some(Self {
                notes_repo_id,
                operation,
            })
    }
}

/// A request path addressing one share: `/v1/shares/{share_id}{operation}`, where `operation` is
/// empty or starts with `/`.
pub struct SharePath<'a> {
    pub share_id: &'a str,
    pub operation: &'a str,
}

impl<'a> SharePath<'a> {
    pub fn parse(path: &'a str) -> Option<Self> {
        let (share_id, operation) = split_id(path.strip_prefix(SHARES_PREFIX)?);
        validate_share_id(share_id).is_ok().then_some(Self {
            share_id,
            operation,
        })
    }
}

fn split_id(rest: &str) -> (&str, &str) {
    rest.find('/').map_or((rest, ""), |at| rest.split_at(at))
}

enum Route<'a> {
    NotesRepo(NotesRepoPath<'a>),
    CreateShare,
    Share(SharePath<'a>),
}

impl<'a> Route<'a> {
    /// A public path whose operation is `/internal` or starts with `/internal/` is not a route:
    /// those operations belong to the Worker's own requests to a Durable Object, which never pass
    /// through here. Any other path that does not address a notes repo or a share is not a route
    /// either.
    fn parse(method: &Method, path: &'a str) -> Option<Self> {
        if path == SHARES_PATH {
            return matches!(method, Method::Post).then_some(Self::CreateShare);
        }
        NotesRepoPath::parse(path)
            .filter(|target| !is_internal(target.operation))
            .map(Self::NotesRepo)
            .or_else(|| {
                SharePath::parse(path)
                    .filter(|target| !is_internal(target.operation))
                    .map(Self::Share)
            })
    }
}

fn is_internal(operation: &str) -> bool {
    operation == INTERNAL_OPERATION
        || operation
            .strip_prefix(INTERNAL_OPERATION)
            .is_some_and(|rest| rest.starts_with('/'))
}

pub async fn handle(req: Request, env: &Env) -> worker::Result<Response> {
    let config = match http::config(env) {
        Ok(config) => config,
        Err(error) => return config_error_response(&error),
    };
    let origin = http::origin(&req)?;
    if req.method() == Method::Options {
        return http::preflight(origin.as_deref(), &config);
    }
    let response = match dispatch(req, env, &config).await {
        Ok(response) => response,
        Err(failure) => failure_response(&failure)?,
    };
    http::with_cors(response, origin.as_deref(), &config)
}

async fn dispatch(req: Request, env: &Env, config: &Config) -> Result<Response, Failure> {
    let path = req.path();
    let route = Route::parse(&req.method(), &path).ok_or(ErrorKind::NotFound)?;
    http::check_content_length(&req, config)?;
    match route {
        Route::NotesRepo(target) => forward_to_notes_repo(req, env, target.notes_repo_id).await,
        Route::CreateShare => create_share(req, env, config).await,
        Route::Share(target) => forward_to_share(req, env, target.share_id).await,
    }
}

async fn forward_to_notes_repo(
    req: Request,
    env: &Env,
    notes_repo_id: &str,
) -> Result<Response, Failure> {
    let namespace = durable_object_namespace(env, NOTES_REPO_BINDING)?;
    let stub = namespace.id_from_name(notes_repo_id)?.get_stub()?;
    Ok(stub.fetch_with_request(req).await?)
}

async fn forward_to_share(req: Request, env: &Env, share_id: &str) -> Result<Response, Failure> {
    let namespace = durable_object_namespace(env, SHARE_BINDING)?;
    let id = namespace
        .id_from_string(share_id)
        .map_err(|_| ErrorKind::NotFound)?;
    Ok(id.get_stub()?.fetch_with_request(req).await?)
}

/// The only request body the Worker reads: the small JSON body of a share creation. The bearer
/// token must be the auth token of the notes repo the body names; the notes repo answers a
/// failed check, which is passed on as it is.
async fn create_share(mut req: Request, env: &Env, config: &Config) -> Result<Response, Failure> {
    let body = req.bytes().await?;
    let request = parse_create_request(&body, config)?;

    let notes_repos = durable_object_namespace(env, NOTES_REPO_BINDING)?;
    let notes_repo = notes_repos
        .id_from_name(&request.notes_repo_id)?
        .get_stub()?;
    let authorize = object_request(
        &format!(
            "{NOTES_REPOS_PREFIX}{}/internal/authorize",
            request.notes_repo_id
        ),
        req.headers().get(AUTHORIZATION_HEADER)?,
        None,
    )?;
    let authorized = notes_repo.fetch_with_request(authorize).await?;
    if authorized.status_code() != 204 {
        return Ok(authorized);
    }

    let shares = durable_object_namespace(env, SHARE_BINDING)?;
    let id = shares.unique_id()?;
    let create = object_request(CREATE_PATH, None, Some(&body))?;
    let created = id.get_stub()?.fetch_with_request(create).await?;
    if created.status_code() != 201 {
        return Ok(created);
    }
    json(
        &CreateShareResponse {
            share_id: id.to_string(),
        },
        201,
    )
}

/// A `POST` from the Worker to a Durable Object.
fn object_request(
    path: &str,
    authorization: Option<String>,
    body: Option<&[u8]>,
) -> worker::Result<Request> {
    let headers = Headers::new();
    if let Some(authorization) = authorization {
        headers.set(AUTHORIZATION_HEADER, &authorization)?;
    }
    let mut init = RequestInit::new();
    init.with_method(Method::Post);
    if let Some(body) = body {
        headers.set(CONTENT_TYPE_HEADER, JSON_CONTENT_TYPE)?;
        init.with_body(Some(js_sys::Uint8Array::from(body).into()));
    }
    init.with_headers(headers);
    Request::new_with_init(&format!("{OBJECT_ORIGIN}{path}"), &init)
}

fn durable_object_namespace(env: &Env, binding: &str) -> worker::Result<ObjectNamespace> {
    let placement = if local_unscoped_durable_objects(env) {
        Placement::LocalUnscoped
    } else {
        Placement::Eu
    };
    placed_namespace(&env.durable_object(binding)?, placement)
}

fn local_unscoped_durable_objects(env: &Env) -> bool {
    env.var(LOCAL_UNSCOPED_DURABLE_OBJECTS_VAR)
        .is_ok_and(|value| value.to_string() == "true")
}
