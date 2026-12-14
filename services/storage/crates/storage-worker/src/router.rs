use worker::{Env, ObjectNamespace, Request, Response, Result};

use crate::runtime_interop::eu_namespace;

const NOTES_REPOS_PREFIX: &str = "/v1/notes-repos/";
const NOTES_REPO_BINDING: &str = "NOTES_REPO";

/// Local workerd rejects jurisdiction-scoped namespaces ("Jurisdiction restrictions are not
/// implemented in workerd"), so the local `dev` recipe sets this variable to address the unscoped
/// namespace instead. The deployment configuration check rejects it in `wrangler.toml`, so a
/// deployed Worker always places notes repos in the EU.
const LOCAL_UNSCOPED_DURABLE_OBJECTS_VAR: &str = "LOCAL_UNSCOPED_DURABLE_OBJECTS";

/// A request path addressing one notes repo: `/v1/notes-repos/{notes_repo_id}{operation}`, where
/// `operation` is empty or starts with `/`.
pub struct NotesRepoPath<'a> {
    pub notes_repo_id: &'a str,
    pub operation: &'a str,
}

impl<'a> NotesRepoPath<'a> {
    pub fn parse(path: &'a str) -> Option<Self> {
        let rest = path.strip_prefix(NOTES_REPOS_PREFIX)?;
        let (notes_repo_id, operation) = rest.find('/').map_or((rest, ""), |at| rest.split_at(at));
        is_notes_repo_id(notes_repo_id).then_some(Self {
            notes_repo_id,
            operation,
        })
    }
}

pub async fn handle(req: Request, env: &Env) -> Result<Response> {
    let path = req.path();
    match NotesRepoPath::parse(&path) {
        Some(target) => forward_to_notes_repo(req, env, target.notes_repo_id).await,
        None => not_found(),
    }
}

fn is_notes_repo_id(id: &str) -> bool {
    (20..=64).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_digit() || byte.is_ascii_lowercase())
}

async fn forward_to_notes_repo(req: Request, env: &Env, notes_repo_id: &str) -> Result<Response> {
    let namespace = durable_object_namespace(env, NOTES_REPO_BINDING)?;
    let stub = namespace.id_from_name(notes_repo_id)?.get_stub()?;
    stub.fetch_with_request(req).await
}

fn durable_object_namespace(env: &Env, binding: &str) -> Result<ObjectNamespace> {
    let namespace = env.durable_object(binding)?;
    if local_unscoped_durable_objects(env) {
        Ok(namespace)
    } else {
        eu_namespace(&namespace)
    }
}

fn local_unscoped_durable_objects(env: &Env) -> bool {
    env.var(LOCAL_UNSCOPED_DURABLE_OBJECTS_VAR)
        .is_ok_and(|value| value.to_string() == "true")
}

pub fn not_found() -> Result<Response> {
    Ok(Response::from_json(&serde_json::json!({ "error": "not_found" }))?.with_status(404))
}
