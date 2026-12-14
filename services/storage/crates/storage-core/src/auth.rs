//! Bearer token parsing and verifier matching. The service stores only the verifier of an auth
//! token, the lowercase hex SHA-256 of the token.

use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

use crate::error::ErrorKind;
use crate::ids::validate_token;

const BEARER_PREFIX_LEN: usize = "Bearer ".len();

/// Extracts the token from an `Authorization` header of the form `Bearer <token>`.
pub fn parse_bearer(header: Option<&str>) -> Result<&str, ErrorKind> {
    let header = header.ok_or(ErrorKind::Unauthorized)?;
    let (scheme, token) = header
        .split_at_checked(BEARER_PREFIX_LEN)
        .ok_or(ErrorKind::Unauthorized)?;
    if !scheme.eq_ignore_ascii_case("Bearer ") {
        return Err(ErrorKind::Unauthorized);
    }
    validate_token(token).map_err(|_| ErrorKind::Unauthorized)?;
    Ok(token)
}

pub fn verifier_for(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

/// Compares in constant time, so the response time reveals nothing about the stored verifier.
pub fn token_matches(token: &str, verifier: &str) -> bool {
    let computed = verifier_for(token);
    computed.as_bytes().ct_eq(verifier.as_bytes()).into()
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "0123456789abcdef";

    #[test]
    fn parses_a_bearer_header() {
        assert_eq!(parse_bearer(Some("Bearer 0123456789abcdef")), Ok(TOKEN));
    }

    #[test]
    fn scheme_is_case_insensitive() {
        assert_eq!(parse_bearer(Some("bearer 0123456789abcdef")), Ok(TOKEN));
        assert_eq!(parse_bearer(Some("BEARER 0123456789abcdef")), Ok(TOKEN));
    }

    #[test]
    fn rejects_malformed_headers() {
        let unauthorized = Err(ErrorKind::Unauthorized);
        assert_eq!(parse_bearer(None), unauthorized);
        assert_eq!(parse_bearer(Some("")), unauthorized);
        assert_eq!(parse_bearer(Some("Bearer")), unauthorized);
        assert_eq!(parse_bearer(Some("Bearer ")), unauthorized);
        assert_eq!(parse_bearer(Some("Basic 0123456789abcdef")), unauthorized);
        assert_eq!(parse_bearer(Some("Bearer0123456789abcdef")), unauthorized);
        assert_eq!(parse_bearer(Some("0123456789abcdef")), unauthorized);
        assert_eq!(parse_bearer(Some("Bearer  0123456789abcdef")), unauthorized);
        assert_eq!(parse_bearer(Some("Bearer 0123456789abcdef ")), unauthorized);
    }

    #[test]
    fn rejects_invalid_tokens() {
        let unauthorized = Err(ErrorKind::Unauthorized);
        assert_eq!(parse_bearer(Some("Bearer 0123456789abcde")), unauthorized);
        assert_eq!(
            parse_bearer(Some("Bearer 0123456789abcde\u{1}")),
            unauthorized
        );
        assert_eq!(parse_bearer(Some("Bearer 0123456789abcdeé")), unauthorized);
        let too_long = format!("Bearer {}", "a".repeat(513));
        assert_eq!(parse_bearer(Some(&too_long)), unauthorized);
        let longest = format!("Bearer {}", "a".repeat(512));
        assert!(parse_bearer(Some(&longest)).is_ok());
    }

    #[test]
    fn multibyte_header_prefix_is_rejected_without_panicking() {
        assert_eq!(
            parse_bearer(Some("Beareé 0123456789abcdef")),
            Err(ErrorKind::Unauthorized)
        );
        assert_eq!(
            parse_bearer(Some("日本語日本語")),
            Err(ErrorKind::Unauthorized)
        );
    }

    #[test]
    fn verifier_is_the_lowercase_hex_sha256_of_the_token() {
        // printf '%s' abc | sha256sum
        assert_eq!(
            verifier_for("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn token_matches_its_own_verifier() {
        assert!(token_matches(TOKEN, &verifier_for(TOKEN)));
    }

    #[test]
    fn token_does_not_match_another_verifier() {
        assert!(!token_matches(TOKEN, &verifier_for("fedcba9876543210")));
    }

    #[test]
    fn malformed_verifiers_never_match() {
        let verifier = verifier_for(TOKEN);
        assert!(!token_matches(TOKEN, ""));
        assert!(!token_matches(TOKEN, &verifier[..63]));
        assert!(!token_matches(TOKEN, &format!("{verifier}0")));
        assert!(!token_matches(TOKEN, &verifier.to_uppercase()));
    }
}
