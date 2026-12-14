//! Storage quota arithmetic and request size limits.
//!
//! A notes repo's stored size (`bytes_used`) is the sum, over every row of its tables, of the byte
//! lengths of the row's client-controlled columns. The `*_row_bytes` functions are that formula
//! per table; the replace-history query computes the same sum in SQL and must stay in step.

use crate::config::Config;
use crate::error::ErrorKind;

/// Stored size of a `blobs` row.
pub fn blob_row_bytes(sha: &str, data: &[u8]) -> u64 {
    row_bytes(&[sha.len(), data.len()])
}

/// Stored size of a `commits` row.
pub fn commit_row_bytes(id: &str, parent: &str, message: &str) -> u64 {
    row_bytes(&[id.len(), parent.len(), message.len()])
}

/// Stored size of a `files` row.
pub fn file_row_bytes(path: &str, blob_sha: &str) -> u64 {
    row_bytes(&[path.len(), blob_sha.len()])
}

/// Stored size of a `path_log` row; a deletion has no blob.
pub fn path_log_row_bytes(path: &str, commit_id: &str, blob_sha: Option<&str>) -> u64 {
    row_bytes(&[path.len(), commit_id.len(), blob_sha.map_or(0, str::len)])
}

/// Stored size of the `meta` row.
pub fn meta_row_bytes(public_parameters: &str, verifier: &str) -> u64 {
    row_bytes(&[public_parameters.len(), verifier.len()])
}

/// Adds up sizes without overflowing: a sum beyond `u64::MAX` saturates, which exceeds every cap.
pub fn total_bytes(sizes: impl IntoIterator<Item = u64>) -> u64 {
    sizes.into_iter().fold(0, u64::saturating_add)
}

fn row_bytes(column_lengths: &[usize]) -> u64 {
    total_bytes(
        column_lengths
            .iter()
            .map(|&length| u64::try_from(length).unwrap_or(u64::MAX)),
    )
}

/// Fails with [`ErrorKind::StorageFull`] when storing `new_bytes` on top of `bytes_used` would
/// exceed `cap`; a sum beyond `u64::MAX` exceeds every cap. Storing nothing always passes.
pub fn check_storage(bytes_used: u64, new_bytes: u64, cap: u64) -> Result<(), ErrorKind> {
    if new_bytes == 0
        || bytes_used
            .checked_add(new_bytes)
            .is_some_and(|total| total <= cap)
    {
        Ok(())
    } else {
        Err(ErrorKind::StorageFull)
    }
}

pub fn check_share(image_count: u32, total_bytes: u64, config: &Config) -> Result<(), ErrorKind> {
    if image_count > config.share_max_images || total_bytes > config.share_max_bytes {
        Err(ErrorKind::TooLarge)
    } else {
        Ok(())
    }
}

pub fn check_body_length(length: u64, config: &Config) -> Result<(), ErrorKind> {
    if length > config.max_request_body_bytes {
        Err(ErrorKind::TooLarge)
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> Config {
        Config {
            share_max_images: 3,
            share_max_bytes: 1000,
            max_request_body_bytes: 500,
            ..Config::default()
        }
    }

    #[test]
    fn storage_passes_up_to_exactly_the_cap() {
        assert_eq!(check_storage(0, 100, 100), Ok(()));
        assert_eq!(check_storage(60, 40, 100), Ok(()));
        assert_eq!(check_storage(60, 41, 100), Err(ErrorKind::StorageFull));
        assert_eq!(check_storage(0, 101, 100), Err(ErrorKind::StorageFull));
    }

    #[test]
    fn storing_nothing_always_passes() {
        assert_eq!(check_storage(0, 0, 0), Ok(()));
        assert_eq!(check_storage(500, 0, 100), Ok(()));
        assert_eq!(check_storage(u64::MAX, 0, 0), Ok(()));
    }

    #[test]
    fn storage_arithmetic_does_not_overflow_near_u64_max() {
        assert_eq!(
            check_storage(u64::MAX, 1, u64::MAX),
            Err(ErrorKind::StorageFull)
        );
        assert_eq!(check_storage(u64::MAX - 1, 1, u64::MAX), Ok(()));
        assert_eq!(
            check_storage(1, u64::MAX, u64::MAX),
            Err(ErrorKind::StorageFull)
        );
        assert_eq!(
            check_storage(u64::MAX, u64::MAX, u64::MAX),
            Err(ErrorKind::StorageFull)
        );
    }

    #[test]
    fn row_sizes_add_the_byte_lengths_of_the_client_controlled_columns() {
        assert_eq!(blob_row_bytes("sha", b"data"), 7);
        assert_eq!(commit_row_bytes("id", "parent", "message"), 15);
        assert_eq!(file_row_bytes("a/b.md", "sha"), 9);
        assert_eq!(path_log_row_bytes("a/b.md", "commit", Some("sha")), 15);
        assert_eq!(meta_row_bytes("parameters", "verifier"), 18);
    }

    #[test]
    fn a_deletion_log_row_has_no_blob_bytes() {
        assert_eq!(path_log_row_bytes("a/b.md", "commit", None), 12);
    }

    #[test]
    fn row_sizes_count_utf8_bytes_not_characters() {
        assert_eq!(commit_row_bytes("", "", "zażółć"), 10);
        assert_eq!(file_row_bytes("ł.md", ""), 5);
    }

    #[test]
    fn empty_columns_make_an_empty_row() {
        assert_eq!(blob_row_bytes("", b""), 0);
        assert_eq!(commit_row_bytes("", "", ""), 0);
    }

    #[test]
    fn total_bytes_saturates_instead_of_overflowing() {
        assert_eq!(total_bytes([]), 0);
        assert_eq!(total_bytes([1, 2, 3]), 6);
        assert_eq!(total_bytes([u64::MAX, 1]), u64::MAX);
        assert_eq!(total_bytes([u64::MAX - 1, 1, 1]), u64::MAX);
    }

    #[test]
    fn share_passes_at_the_limits() {
        assert_eq!(check_share(3, 1000, &config()), Ok(()));
        assert_eq!(check_share(0, 0, &config()), Ok(()));
    }

    #[test]
    fn share_over_either_limit_is_too_large() {
        assert_eq!(check_share(4, 1000, &config()), Err(ErrorKind::TooLarge));
        assert_eq!(check_share(3, 1001, &config()), Err(ErrorKind::TooLarge));
        assert_eq!(check_share(4, 1001, &config()), Err(ErrorKind::TooLarge));
    }

    #[test]
    fn body_length_limit() {
        assert_eq!(check_body_length(0, &config()), Ok(()));
        assert_eq!(check_body_length(500, &config()), Ok(()));
        assert_eq!(check_body_length(501, &config()), Err(ErrorKind::TooLarge));
        assert_eq!(
            check_body_length(u64::MAX, &config()),
            Err(ErrorKind::TooLarge)
        );
    }
}
