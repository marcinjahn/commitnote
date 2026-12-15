//! Classification of errors raised by the storage runtime.

use crate::error::ErrorKind;

/// Maps the message of a runtime storage error to an error kind.
///
/// A message is [`ErrorKind::ServiceLimitReached`] when it contains `SQLITE_FULL` or when its
/// lowercase form contains `exceeded` together with `limit`, `quota` or `allowance`. A message
/// containing `SQLITE_TOOBIG` (a single row, string or blob beyond the per-value size limit of the
/// object's SQLite database) is [`ErrorKind::TooLarge`]. Anything else is
/// [`ErrorKind::ServerError`].
///
/// Cloudflare documents `SQLITE_FULL` for an object whose storage reached the per-object limit. The
/// notes repo storage cap keeps an object far below that limit, so through the API that case is not
/// expected. It is still treated as a service limit, because any full storage the service could
/// meet is a platform limit, not the notes repo's own cap.
///
/// No message is documented for the account-wide storage total or for the free daily allowances.
/// The `exceeded` patterns are a guess that has not been confirmed, and a message matching none of
/// the patterns answers [`ErrorKind::ServerError`].
pub fn classify(message: &str) -> ErrorKind {
    let lowercase = message.to_lowercase();
    let limit_exceeded = lowercase.contains("exceeded")
        && ["limit", "quota", "allowance"]
            .iter()
            .any(|word| lowercase.contains(word));
    if message.contains("SQLITE_FULL") || limit_exceeded {
        ErrorKind::ServiceLimitReached
    } else if message.contains("SQLITE_TOOBIG") {
        ErrorKind::TooLarge
    } else {
        ErrorKind::ServerError
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_database_is_a_service_limit() {
        assert_eq!(
            classify("database or disk is full: SQLITE_FULL"),
            ErrorKind::ServiceLimitReached
        );
    }

    #[test]
    fn exceeded_limit_messages_are_a_service_limit() {
        assert_eq!(
            classify("Exceeded daily rows written limit"),
            ErrorKind::ServiceLimitReached
        );
        assert_eq!(classify("quota exceeded"), ErrorKind::ServiceLimitReached);
        assert_eq!(
            classify("Free allowance has been EXCEEDED"),
            ErrorKind::ServiceLimitReached
        );
    }

    #[test]
    fn oversized_value_is_too_large() {
        assert_eq!(
            classify("string or blob too big: SQLITE_TOOBIG"),
            ErrorKind::TooLarge
        );
    }

    #[test]
    fn exceeded_without_a_limit_word_is_a_server_error() {
        assert_eq!(
            classify("Exceeded the expected size"),
            ErrorKind::ServerError
        );
        assert_eq!(classify("the limit is 5"), ErrorKind::ServerError);
    }

    #[test]
    fn other_messages_are_a_server_error() {
        assert_eq!(classify("no such table: commits"), ErrorKind::ServerError);
        assert_eq!(classify(""), ErrorKind::ServerError);
    }
}
