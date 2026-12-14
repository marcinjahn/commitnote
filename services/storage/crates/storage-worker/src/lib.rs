#![forbid(unsafe_code)]

use worker::{Context, Env, Request, Response, Result, event};

mod http;
mod notes_repo;
mod object_tables;
mod router;
mod runtime_interop;
mod share;
mod sql;

#[event(fetch)]
async fn fetch(req: Request, env: Env, _ctx: Context) -> Result<Response> {
    router::handle(req, &env).await
}
