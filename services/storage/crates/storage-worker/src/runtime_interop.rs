//! Workers runtime APIs that the `worker` crate does not expose.
//!
//! The crate has no way to scope a Durable Object namespace to a jurisdiction for named objects
//! (`namespace.jurisdiction("eu")`) and no binding for `ctx.storage.transactionSync`. Both are
//! reached here through the raw JavaScript objects the crate hands out, so the rest of the Worker
//! stays on the crate's typed API.

use js_sys::{Function, Reflect};
use wasm_bindgen::{JsCast, JsValue, closure::ScopedClosure};
use worker::{EnvBinding, Error, ObjectNamespace, Result, State};

const EU_JURISDICTION: &str = "eu";

/// Where the Durable Objects of a namespace are placed.
#[derive(Clone, Copy)]
pub enum Placement {
    /// Every object addressed by name is created and kept in the EU.
    Eu,
    /// The namespace as bound, for local workerd, which rejects jurisdictions.
    LocalUnscoped,
}

/// Returns `namespace` with `placement` applied.
///
/// Both placements go through the same conversion back to an [`ObjectNamespace`], so local runs
/// exercise it too; only the object `jurisdiction()` returns is never seen locally. The conversion
/// checks the constructor name, as the crate does for bindings: `dyn_into` would test
/// `instanceof DurableObjectNamespace`, and the runtime has no such global.
pub fn placed_namespace(
    namespace: &ObjectNamespace,
    placement: Placement,
) -> Result<ObjectNamespace> {
    let placed = match placement {
        Placement::Eu => method(namespace.as_ref(), "jurisdiction")?
            .call1(namespace.as_ref(), &JsValue::from_str(EU_JURISDICTION))?,
        Placement::LocalUnscoped => namespace.as_ref().clone(),
    };
    <ObjectNamespace as EnvBinding>::get(placed)
}

/// Runs `body` inside `ctx.storage.transactionSync`, so all SQL statements it executes commit
/// together or not at all.
///
/// The outcome is decided from what `body` returned and what `transactionSync` itself did:
///
/// - `body` failed: the callback threw to roll the transaction back, and the error `body` returned
///   is passed on unchanged, so callers can carry their own rejection type through.
/// - `body` succeeded and `transactionSync` returned normally: the transaction committed and the
///   value is returned.
/// - `body` succeeded but `transactionSync` threw (for example while committing): the runtime
///   rolled the transaction back, so the thrown error is returned instead of the value.
/// - `body` never ran: the thrown error, or a failure when nothing was thrown, is returned.
pub fn transaction_sync<T, E: From<Error>>(
    state: &State,
    body: impl FnOnce() -> std::result::Result<T, E>,
) -> std::result::Result<T, E> {
    let storage = state.storage();
    let storage: &JsValue = storage.as_raw().as_ref();
    let transaction_sync = method(storage, "transactionSync")?;

    let mut outcome: Option<std::result::Result<T, E>> = None;
    let mut body = Some(body);
    let mut callback = || -> std::result::Result<JsValue, JsValue> {
        let body = body
            .take()
            .ok_or_else(|| JsValue::from_str("transaction callback called twice"))?;
        let result = body();
        let rollback = result.is_err();
        outcome = Some(result);
        if rollback {
            Err(js_sys::Error::new("transaction rolled back").into())
        } else {
            Ok(JsValue::UNDEFINED)
        }
    };
    let closure = ScopedClosure::<dyn FnMut() -> std::result::Result<JsValue, JsValue>>::borrow_mut(
        &mut callback,
    );
    let call = transaction_sync.call1(storage, closure.as_js_value());
    drop(closure);

    match (outcome, call) {
        (Some(Ok(value)), Ok(_)) => Ok(value),
        (Some(Ok(_)), Err(thrown)) => Err(Error::from(thrown).into()),
        (Some(Err(error)), _) => Err(error),
        (None, Err(thrown)) => Err(Error::from(thrown).into()),
        (None, Ok(_)) => Err(Error::RustError(
            "transactionSync returned without running the callback".into(),
        )
        .into()),
    }
}

fn method(target: &JsValue, name: &str) -> Result<Function> {
    Reflect::get(target, &JsValue::from_str(name))?
        .dyn_into::<Function>()
        .map_err(|_| Error::RustError(format!("the runtime does not provide {name}()")))
}
