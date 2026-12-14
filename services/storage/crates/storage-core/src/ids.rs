//! Validation of identifiers, tokens, paths and free-form strings. Every check works on the raw
//! bytes of the input and reports a violation as [`ErrorKind::BadRequest`].

use crate::error::ErrorKind;

const NOTES_REPO_ID_LEN: std::ops::RangeInclusive<usize> = 20..=64;
const SHARE_ID_LEN: usize = 64;
const BLOB_SHA_LEN: usize = 40;
const COMMIT_ID_LEN: usize = 64;
const VERIFIER_LEN: usize = 64;
const TOKEN_LEN: std::ops::RangeInclusive<usize> = 16..=512;
const PATH_MAX_BYTES: usize = 1024;
const PUBLIC_PARAMETERS_MAX_BYTES: usize = 65_536;
const MESSAGE_MAX_BYTES: usize = 65_536;

fn ensure(condition: bool) -> Result<(), ErrorKind> {
    condition.then_some(()).ok_or(ErrorKind::BadRequest)
}

fn is_lower_hex(byte: u8) -> bool {
    matches!(byte, b'0'..=b'9' | b'a'..=b'f')
}

fn lower_hex_of_length(value: &str, length: usize) -> Result<(), ErrorKind> {
    ensure(value.len() == length && value.bytes().all(is_lower_hex))
}

pub fn validate_notes_repo_id(value: &str) -> Result<(), ErrorKind> {
    ensure(
        NOTES_REPO_ID_LEN.contains(&value.len())
            && value
                .bytes()
                .all(|byte| byte.is_ascii_digit() || byte.is_ascii_lowercase()),
    )
}

pub fn validate_share_id(value: &str) -> Result<(), ErrorKind> {
    lower_hex_of_length(value, SHARE_ID_LEN)
}

pub fn validate_blob_sha(value: &str) -> Result<(), ErrorKind> {
    lower_hex_of_length(value, BLOB_SHA_LEN)
}

pub fn validate_commit_id(value: &str) -> Result<(), ErrorKind> {
    lower_hex_of_length(value, COMMIT_ID_LEN)
}

/// Validates an auth token verifier or a share write verifier.
pub fn validate_verifier(value: &str) -> Result<(), ErrorKind> {
    lower_hex_of_length(value, VERIFIER_LEN)
}

/// Validates an auth token or a share write secret: printable ASCII without spaces.
pub fn validate_token(value: &str) -> Result<(), ErrorKind> {
    ensure(
        TOKEN_LEN.contains(&value.len()) && value.bytes().all(|byte| (0x21..=0x7E).contains(&byte)),
    )
}

/// A path is a `/`-separated sequence of non-empty segments, none of them `.` or `..`.
pub fn validate_path(value: &str) -> Result<(), ErrorKind> {
    ensure(
        (1..=PATH_MAX_BYTES).contains(&value.len())
            && !value.bytes().any(|byte| byte == 0)
            && value
                .split('/')
                .all(|segment| !matches!(segment, "" | "." | "..")),
    )
}

pub fn validate_public_parameters(value: &str) -> Result<(), ErrorKind> {
    ensure((1..=PUBLIC_PARAMETERS_MAX_BYTES).contains(&value.len()))
}

pub fn validate_message(value: &str) -> Result<(), ErrorKind> {
    ensure(value.len() <= MESSAGE_MAX_BYTES)
}

/// The upper bound of an envelope is the share byte limit, which the quota checks enforce.
pub fn validate_envelope(value: &str) -> Result<(), ErrorKind> {
    ensure(!value.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    const BAD: Result<(), ErrorKind> = Err(ErrorKind::BadRequest);

    fn repeat(character: char, count: usize) -> String {
        character.to_string().repeat(count)
    }

    #[test]
    fn notes_repo_id_length_bounds() {
        assert_eq!(validate_notes_repo_id(&repeat('a', 19)), BAD);
        assert_eq!(validate_notes_repo_id(&repeat('a', 20)), Ok(()));
        assert_eq!(validate_notes_repo_id(&repeat('0', 64)), Ok(()));
        assert_eq!(validate_notes_repo_id(&repeat('a', 65)), BAD);
        assert_eq!(validate_notes_repo_id(""), BAD);
    }

    #[test]
    fn notes_repo_id_accepts_digits_and_lowercase_letters_only() {
        assert_eq!(
            validate_notes_repo_id("0123456789abcdefghijklmnopqrstuvwxyz"),
            Ok(())
        );
        assert_eq!(
            validate_notes_repo_id(&format!("{}A", repeat('a', 19))),
            BAD
        );
        assert_eq!(
            validate_notes_repo_id(&format!("{}-", repeat('a', 19))),
            BAD
        );
        assert_eq!(
            validate_notes_repo_id(&format!("{}é", repeat('a', 19))),
            BAD
        );
    }

    #[test]
    fn hex_identifiers_have_an_exact_length() {
        type Validator = fn(&str) -> Result<(), ErrorKind>;
        let cases: [(Validator, usize); 4] = [
            (validate_share_id, 64),
            (validate_blob_sha, 40),
            (validate_commit_id, 64),
            (validate_verifier, 64),
        ];
        for (validate, length) in cases {
            assert_eq!(validate(&repeat('a', length)), Ok(()));
            assert_eq!(validate(&repeat('0', length)), Ok(()));
            assert_eq!(validate(&repeat('f', length - 1)), BAD);
            assert_eq!(validate(&repeat('f', length + 1)), BAD);
            assert_eq!(validate(""), BAD);
        }
    }

    #[test]
    fn hex_identifiers_reject_uppercase_and_non_hex() {
        type Validator = fn(&str) -> Result<(), ErrorKind>;
        let cases: [(Validator, usize); 4] = [
            (validate_share_id, 64),
            (validate_blob_sha, 40),
            (validate_commit_id, 64),
            (validate_verifier, 64),
        ];
        for (validate, length) in cases {
            assert_eq!(validate(&format!("{}A", repeat('a', length - 1))), BAD);
            assert_eq!(validate(&format!("{}g", repeat('a', length - 1))), BAD);
            assert_eq!(validate(&format!("{} ", repeat('a', length - 1))), BAD);
        }
    }

    #[test]
    fn token_length_bounds() {
        assert_eq!(validate_token(&repeat('a', 15)), BAD);
        assert_eq!(validate_token(&repeat('a', 16)), Ok(()));
        assert_eq!(validate_token(&repeat('a', 512)), Ok(()));
        assert_eq!(validate_token(&repeat('a', 513)), BAD);
        assert_eq!(validate_token(""), BAD);
    }

    #[test]
    fn token_bytes_must_be_printable_ascii_without_space() {
        assert_eq!(validate_token(&format!("{}!", repeat('a', 15))), Ok(()));
        assert_eq!(validate_token(&format!("{}~", repeat('a', 15))), Ok(()));
        assert_eq!(validate_token(&format!("{} ", repeat('a', 15))), BAD);
        assert_eq!(validate_token(&format!("{}\x7f", repeat('a', 15))), BAD);
        assert_eq!(validate_token(&format!("{}\n", repeat('a', 15))), BAD);
        assert_eq!(validate_token(&format!("{}\0", repeat('a', 15))), BAD);
        assert_eq!(validate_token(&format!("{}é", repeat('a', 15))), BAD);
    }

    #[test]
    fn path_accepts_ordinary_paths() {
        for path in [
            "a",
            "config.json",
            "dir/file.md",
            "a/b/c",
            ".hidden",
            "a/.b",
            "a..b",
            "..a",
        ] {
            assert_eq!(validate_path(path), Ok(()), "{path}");
        }
    }

    #[test]
    fn path_rejects_empty_and_slash_edges() {
        for path in ["", "/", "/a", "a/", "/a/", "a//b", "//"] {
            assert_eq!(validate_path(path), BAD, "{path:?}");
        }
    }

    #[test]
    fn path_rejects_dot_segments() {
        for path in [".", "..", "./a", "a/.", "a/./b", "../a", "a/..", "a/../b"] {
            assert_eq!(validate_path(path), BAD, "{path}");
        }
    }

    #[test]
    fn path_rejects_nul() {
        assert_eq!(validate_path("a\0b"), BAD);
        assert_eq!(validate_path("\0"), BAD);
    }

    #[test]
    fn path_length_is_counted_in_bytes() {
        assert_eq!(validate_path(&repeat('a', 1024)), Ok(()));
        assert_eq!(validate_path(&repeat('a', 1025)), BAD);
        assert_eq!(validate_path(&repeat('é', 512)), Ok(()));
        assert_eq!(validate_path(&repeat('é', 513)), BAD);
    }

    #[test]
    fn path_accepts_non_ascii_utf8() {
        assert_eq!(validate_path("notatki/zażółć gęślą jaźń.md"), Ok(()));
        assert_eq!(validate_path("日本語/メモ.txt"), Ok(()));
    }

    #[test]
    fn public_parameters_length_bounds() {
        assert_eq!(validate_public_parameters(""), BAD);
        assert_eq!(validate_public_parameters("x"), Ok(()));
        assert_eq!(validate_public_parameters(&repeat('x', 65_536)), Ok(()));
        assert_eq!(validate_public_parameters(&repeat('x', 65_537)), BAD);
    }

    #[test]
    fn message_length_bounds() {
        assert_eq!(validate_message(""), Ok(()));
        assert_eq!(validate_message(&repeat('x', 65_536)), Ok(()));
        assert_eq!(validate_message(&repeat('x', 65_537)), BAD);
        assert_eq!(validate_message(&repeat('é', 32_768)), Ok(()));
        assert_eq!(validate_message(&repeat('é', 32_769)), BAD);
    }

    #[test]
    fn envelope_must_not_be_empty() {
        assert_eq!(validate_envelope(""), BAD);
        assert_eq!(validate_envelope("x"), Ok(()));
    }
}
