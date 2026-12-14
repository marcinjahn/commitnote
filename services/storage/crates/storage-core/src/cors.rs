use crate::config::Config;

type Headers = Vec<(&'static str, String)>;

const VARY: (&str, &str) = ("Vary", "Origin");

fn allowed<'a>(origin: Option<&'a str>, config: &Config) -> Option<&'a str> {
    origin.filter(|origin| {
        config
            .allowed_origins
            .iter()
            .any(|allowed| allowed == origin)
    })
}

fn vary() -> (&'static str, String) {
    (VARY.0, VARY.1.to_owned())
}

/// Headers for an `OPTIONS` preflight response. Only an exactly matching origin is granted
/// access; the `Vary` header is always present.
pub fn preflight_headers(origin: Option<&str>, config: &Config) -> Headers {
    match allowed(origin, config) {
        Some(origin) => vec![
            ("Access-Control-Allow-Origin", origin.to_owned()),
            (
                "Access-Control-Allow-Methods",
                "GET, POST, PUT, DELETE".to_owned(),
            ),
            (
                "Access-Control-Allow-Headers",
                "Authorization, Content-Type".to_owned(),
            ),
            ("Access-Control-Max-Age", "86400".to_owned()),
            vary(),
        ],
        None => vec![vary()],
    }
}

/// Headers added to every non-preflight response. Requests without an `Origin` header (native
/// apps) get only `Vary`.
pub fn response_headers(origin: Option<&str>, config: &Config) -> Headers {
    match allowed(origin, config) {
        Some(origin) => vec![
            ("Access-Control-Allow-Origin", origin.to_owned()),
            (
                "Access-Control-Expose-Headers",
                "Retry-After, Commitnote-Rows-Written".to_owned(),
            ),
            vary(),
        ],
        None => vec![vary()],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> Config {
        Config {
            allowed_origins: vec![
                "https://commitnote.eu".into(),
                "http://localhost:5173".into(),
            ],
            ..Config::default()
        }
    }

    fn header<'a>(headers: &'a Headers, name: &str) -> Option<&'a str> {
        headers
            .iter()
            .find(|(header, _)| *header == name)
            .map(|(_, value)| value.as_str())
    }

    #[test]
    fn preflight_for_an_allowed_origin_grants_access() {
        let headers = preflight_headers(Some("http://localhost:5173"), &config());
        assert_eq!(
            headers,
            vec![
                (
                    "Access-Control-Allow-Origin",
                    "http://localhost:5173".to_owned()
                ),
                (
                    "Access-Control-Allow-Methods",
                    "GET, POST, PUT, DELETE".to_owned()
                ),
                (
                    "Access-Control-Allow-Headers",
                    "Authorization, Content-Type".to_owned()
                ),
                ("Access-Control-Max-Age", "86400".to_owned()),
                ("Vary", "Origin".to_owned()),
            ]
        );
    }

    #[test]
    fn preflight_for_a_disallowed_origin_only_varies() {
        let expected = vec![("Vary", "Origin".to_owned())];
        assert_eq!(
            preflight_headers(Some("https://evil.example"), &config()),
            expected
        );
        assert_eq!(
            preflight_headers(Some("https://commitnote.eu/"), &config()),
            expected
        );
        assert_eq!(
            preflight_headers(Some("HTTPS://COMMITNOTE.EU"), &config()),
            expected
        );
        assert_eq!(preflight_headers(Some(""), &config()), expected);
    }

    #[test]
    fn preflight_without_an_origin_only_varies() {
        assert_eq!(
            preflight_headers(None, &config()),
            vec![("Vary", "Origin".to_owned())]
        );
    }

    #[test]
    fn response_for_an_allowed_origin_grants_access_and_exposes_headers() {
        let headers = response_headers(Some("https://commitnote.eu"), &config());
        assert_eq!(
            headers,
            vec![
                (
                    "Access-Control-Allow-Origin",
                    "https://commitnote.eu".to_owned()
                ),
                (
                    "Access-Control-Expose-Headers",
                    "Retry-After, Commitnote-Rows-Written".to_owned()
                ),
                ("Vary", "Origin".to_owned()),
            ]
        );
    }

    #[test]
    fn response_for_a_disallowed_or_absent_origin_only_varies() {
        let expected = vec![("Vary", "Origin".to_owned())];
        assert_eq!(
            response_headers(Some("https://evil.example"), &config()),
            expected
        );
        assert_eq!(response_headers(None, &config()), expected);
    }

    #[test]
    fn no_allowed_origins_never_grants_access() {
        let config = Config {
            allowed_origins: Vec::new(),
            ..Config::default()
        };
        let headers = response_headers(Some("https://commitnote.eu"), &config);
        assert_eq!(header(&headers, "Access-Control-Allow-Origin"), None);
        assert_eq!(header(&headers, "Vary"), Some("Origin"));
    }
}
