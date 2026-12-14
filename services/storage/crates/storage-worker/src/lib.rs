#![forbid(unsafe_code)]

use worker::{Context, Env, Request, Response, Result, event};

mod notes_repo;
mod router;
mod runtime_interop;
mod share;

#[event(fetch)]
async fn fetch(req: Request, env: Env, _ctx: Context) -> Result<Response> {
    router::handle(req, &env).await
}
