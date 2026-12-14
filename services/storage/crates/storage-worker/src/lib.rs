#![forbid(unsafe_code)]

use worker::{Context, Env, Request, Response, Result, event};

mod notes_repo;
mod share;

#[event(fetch)]
async fn fetch(_req: Request, _env: Env, _ctx: Context) -> Result<Response> {
    Ok(Response::from_json(&serde_json::json!({ "error": "not_found" }))?.with_status(404))
}
