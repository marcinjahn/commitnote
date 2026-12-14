use std::fmt;

/// Status of a stale result: a result, not an error, so it has no [`ErrorKind`].
pub const STALE_STATUS: u16 = 409;

const MILLIS_PER_DAY: u64 = 86_400_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorKind {
    BadRequest,
    Unauthorized,
    NotFound,
    TooLarge,
    StorageFull,
    ServiceLimitReached,
    ServerError,
}

impl ErrorKind {
    pub fn status(&self) -> u16 {
        match self {
            Self::BadRequest => 400,
            Self::Unauthorized => 401,
            Self::NotFound => 404,
            Self::TooLarge => 413,
            Self::StorageFull => 507,
            Self::ServiceLimitReached => 503,
            Self::ServerError => 500,
        }
    }

    pub fn code(&self) -> &'static str {
        match self {
            Self::BadRequest => "bad_request",
            Self::Unauthorized => "unauthorized",
            Self::NotFound => "not_found",
            Self::TooLarge => "too_large",
            Self::StorageFull => "storage_full",
            Self::ServiceLimitReached => "service_limit_reached",
            Self::ServerError => "server_error",
        }
    }

    /// The JSON response body. It carries the kind only, never any request content.
    pub fn body(&self) -> String {
        format!(r#"{{"error":"{}"}}"#, self.code())
    }
}

impl fmt::Display for ErrorKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}

impl std::error::Error for ErrorKind {}

pub fn stale_body() -> String {
    r#"{"result":"stale"}"#.to_owned()
}

/// Whole seconds from `now_ms` (milliseconds since the Unix epoch) until the next 00:00 UTC,
/// rounded up and never less than 1.
pub fn retry_after_seconds(now_ms: u64) -> u64 {
    let remaining_ms = MILLIS_PER_DAY - now_ms % MILLIS_PER_DAY;
    remaining_ms.div_ceil(1000).max(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::CommitResult;

    const ALL: [(ErrorKind, u16, &str); 7] = [
        (ErrorKind::BadRequest, 400, "bad_request"),
        (ErrorKind::Unauthorized, 401, "unauthorized"),
        (ErrorKind::NotFound, 404, "not_found"),
        (ErrorKind::TooLarge, 413, "too_large"),
        (ErrorKind::StorageFull, 507, "storage_full"),
        (ErrorKind::ServiceLimitReached, 503, "service_limit_reached"),
        (ErrorKind::ServerError, 500, "server_error"),
    ];

    #[test]
    fn every_kind_has_its_status_code_and_body() {
        for (kind, status, code) in ALL {
            assert_eq!(kind.status(), status);
            assert_eq!(kind.code(), code);
            assert_eq!(kind.body(), format!(r#"{{"error":"{code}"}}"#));
            assert_eq!(kind.to_string(), code);
        }
    }

    #[test]
    fn error_body_is_valid_json_with_only_the_code() {
        for (kind, _, code) in ALL {
            let value: serde_json::Value = serde_json::from_str(&kind.body()).unwrap();
            assert_eq!(value, serde_json::json!({ "error": code }));
        }
    }

    #[test]
    fn stale_is_a_conflict_result_body() {
        assert_eq!(STALE_STATUS, 409);
        assert_eq!(stale_body(), r#"{"result":"stale"}"#);
        assert_eq!(
            stale_body(),
            serde_json::to_string(&CommitResult::Stale).unwrap()
        );
    }

    #[test]
    fn retry_after_at_midnight_is_a_full_day() {
        assert_eq!(retry_after_seconds(0), 86_400);
        assert_eq!(retry_after_seconds(3 * MILLIS_PER_DAY), 86_400);
    }

    #[test]
    fn retry_after_at_noon_is_half_a_day() {
        assert_eq!(retry_after_seconds(12 * 3_600_000), 43_200);
        assert_eq!(
            retry_after_seconds(5 * MILLIS_PER_DAY + 12 * 3_600_000),
            43_200
        );
    }

    #[test]
    fn retry_after_last_millisecond_is_one_second() {
        assert_eq!(retry_after_seconds(MILLIS_PER_DAY - 1), 1);
        assert_eq!(retry_after_seconds(7 * MILLIS_PER_DAY + 86_399_999), 1);
    }

    #[test]
    fn retry_after_rounds_partial_seconds_up() {
        assert_eq!(retry_after_seconds(MILLIS_PER_DAY - 1_001), 2);
        assert_eq!(retry_after_seconds(MILLIS_PER_DAY - 1_000), 1);
    }
}
