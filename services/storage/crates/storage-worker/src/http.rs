//! HTTP concerns shared by the Worker and the Durable Objects: error responses, CORS and the
//! request size limit.

use serde::Serialize;
use serde::de::DeserializeOwned;
use storage_core::api::decode_json;
use storage_core::config::{Config, ConfigError};
use storage_core::cors;
use storage_core::error::{ErrorKind, retry_after_seconds};
use storage_core::quota::check_body_length;
use storage_core::runtime_error::classify;
use worker::{Date, Env, Headers, Request, Response, console_error};

pub const AUTHORIZATION_HEADER: &str = "Authorization";
pub const CONTENT_TYPE_HEADER: &str = "Content-Type";
pub const JSON_CONTENT_TYPE: &str = "application/json";

const CONTENT_LENGTH_HEADER: &str = "Content-Length";
const RETRY_AFTER_HEADER: &str = "Retry-After";
const ORIGIN_HEADER: &str = "Origin";
const VARY_HEADER: &str = "Vary";

/// Reads the configuration from the environment variables of the Worker.
pub fn config(env: &Env) -> Result<Config, ConfigError> {
    Config::from_lookup(|name| env.var(name).ok().map(|value| value.to_string()))
}

/// The length of `data` in bytes as the unsigned type the quota checks use.
pub fn byte_length(data: &[u8]) -> u64 {
    u64::try_from(data.len()).unwrap_or(u64::MAX)
}

/// The body of a request, once its length is within the limit.
pub fn checked_body<'a>(body: &'a [u8], config: &Config) -> Result<&'a [u8], ErrorKind> {
    check_body_length(byte_length(body), config)?;
    Ok(body)
}

/// The JSON value in the body of a request whose length is within the limit.
pub fn json_body<T: DeserializeOwned>(body: &[u8], config: &Config) -> Result<T, ErrorKind> {
    decode_json(checked_body(body, config)?)
}

/// Why a request was not served: a rejection with a known kind, or an error raised by the runtime.
pub enum Failure {
    Rejected(ErrorKind),
    Runtime(worker::Error),
}

impl Failure {
    pub fn kind(&self) -> ErrorKind {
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

/// The error response for `kind`: its JSON body only, never anything about the request.
pub fn error_response(kind: ErrorKind) -> worker::Result<Response> {
    let mut response = Response::ok(kind.body())?.with_status(kind.status());
    let headers = response.headers_mut();
    headers.set(CONTENT_TYPE_HEADER, JSON_CONTENT_TYPE)?;
    if kind == ErrorKind::ServiceLimitReached {
        let retry_after = retry_after_seconds(Date::now().as_millis());
        headers.set(RETRY_AFTER_HEADER, &retry_after.to_string())?;
    }
    Ok(response)
}

/// The error response for `failure`. Persisted logs are off, so a `server_error` is logged for a
/// real-time tail only. The log line is the runtime's error message, never anything taken from the
/// request.
pub fn failure_response(failure: &Failure) -> worker::Result<Response> {
    let kind = failure.kind();
    if let (ErrorKind::ServerError, Failure::Runtime(error)) = (kind, failure) {
        console_error!("request failed: {error}");
    }
    error_response(kind)
}

/// The `server_error` response for an invalid configuration, logged with the variable's name.
pub fn config_error_response(error: &ConfigError) -> worker::Result<Response> {
    console_error!("invalid configuration: {error}");
    error_response(ErrorKind::ServerError)
}

pub fn json<T: Serialize>(value: &T, status: u16) -> Result<Response, Failure> {
    Ok(Response::from_json(value)?.with_status(status))
}

pub fn no_content() -> Result<Response, Failure> {
    Ok(Response::empty()?.with_status(204))
}

/// Rejects a request whose declared body length exceeds the limit, without reading the body.
pub fn check_content_length(req: &Request, config: &Config) -> Result<(), ErrorKind> {
    let Some(declared) = req
        .headers()
        .get(CONTENT_LENGTH_HEADER)
        .map_err(|_| ErrorKind::BadRequest)?
    else {
        return Ok(());
    };
    let length = declared.parse().map_err(|_| ErrorKind::BadRequest)?;
    check_body_length(length, config)
}

/// The value of the `Origin` request header, if any.
pub fn origin(req: &Request) -> worker::Result<Option<String>> {
    req.headers().get(ORIGIN_HEADER)
}

/// The response to an `OPTIONS` request.
pub fn preflight(origin: Option<&str>, config: &Config) -> worker::Result<Response> {
    let mut response = Response::empty()?.with_status(204);
    for (name, value) in cors::preflight_headers(origin, config) {
        response.headers_mut().set(name, &value)?;
    }
    Ok(response)
}

/// Adds the CORS headers to `response`. Responses that come back from a Durable Object have
/// immutable headers, so the response is rebuilt around a copy of them.
pub fn with_cors(
    response: Response,
    origin: Option<&str>,
    config: &Config,
) -> worker::Result<Response> {
    let headers = Headers::new();
    for (name, value) in response.headers().entries() {
        headers.append(&name, &value)?;
    }
    for (name, value) in cors::response_headers(origin, config) {
        if name == VARY_HEADER {
            headers.append(name, &value)?;
        } else {
            headers.set(name, &value)?;
        }
    }
    let (builder, body) = response.into_parts();
    Ok(builder.with_headers(headers).body(body))
}
