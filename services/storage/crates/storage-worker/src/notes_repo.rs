use worker::{DurableObject, Env, Request, Response, Result, State, durable_object};

#[durable_object]
#[expect(dead_code, reason = "the stub does not use its state yet")]
pub struct NotesRepo {
    state: State,
    env: Env,
}

impl DurableObject for NotesRepo {
    fn new(state: State, env: Env) -> Self {
        Self { state, env }
    }

    async fn fetch(&self, _req: Request) -> Result<Response> {
        Ok(Response::from_json(&serde_json::json!({ "error": "not_found" }))?.with_status(404))
    }
}
