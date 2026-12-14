use std::fmt;

pub const STORAGE_CAP_BYTES_VAR: &str = "NOTES_REPO_STORAGE_CAP_BYTES";
pub const SHARE_MAX_IMAGES_VAR: &str = "SHARE_MAX_IMAGES";
pub const SHARE_MAX_BYTES_VAR: &str = "SHARE_MAX_BYTES";
pub const MAX_REQUEST_BODY_BYTES_VAR: &str = "MAX_REQUEST_BODY_BYTES";
pub const ALLOWED_ORIGINS_VAR: &str = "ALLOWED_ORIGINS";
pub const REPORT_ROWS_WRITTEN_VAR: &str = "REPORT_ROWS_WRITTEN";

const DEFAULT_ORIGIN: &str = "https://commitnote.eu";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    pub storage_cap_bytes: u64,
    pub share_max_images: u32,
    pub share_max_bytes: u64,
    pub max_request_body_bytes: u64,
    pub allowed_origins: Vec<String>,
    pub report_rows_written: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            storage_cap_bytes: 200_000_000,
            share_max_images: 20,
            share_max_bytes: 50_000_000,
            max_request_body_bytes: 7_340_032,
            allowed_origins: vec![DEFAULT_ORIGIN.to_owned()],
            report_rows_written: false,
        }
    }
}

/// A configuration variable holds an unparsable value. It names the variable only, never the value.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConfigError {
    pub variable: &'static str,
}

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "invalid value for configuration variable {}",
            self.variable
        )
    }
}

impl std::error::Error for ConfigError {}

impl Config {
    /// Builds the configuration from variable lookups. A missing variable takes its default; a
    /// present but unparsable one is an error.
    pub fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Result<Config, ConfigError> {
        let defaults = Config::default();
        Ok(Config {
            storage_cap_bytes: parsed(&lookup, STORAGE_CAP_BYTES_VAR, defaults.storage_cap_bytes)?,
            share_max_images: parsed(&lookup, SHARE_MAX_IMAGES_VAR, defaults.share_max_images)?,
            share_max_bytes: parsed(&lookup, SHARE_MAX_BYTES_VAR, defaults.share_max_bytes)?,
            max_request_body_bytes: parsed(
                &lookup,
                MAX_REQUEST_BODY_BYTES_VAR,
                defaults.max_request_body_bytes,
            )?,
            allowed_origins: lookup(ALLOWED_ORIGINS_VAR)
                .map(|value| split_origins(&value))
                .unwrap_or(defaults.allowed_origins),
            report_rows_written: match lookup(REPORT_ROWS_WRITTEN_VAR).as_deref() {
                None => defaults.report_rows_written,
                Some("true") => true,
                Some("false") => false,
                Some(_) => {
                    return Err(ConfigError {
                        variable: REPORT_ROWS_WRITTEN_VAR,
                    });
                }
            },
        })
    }
}

fn parsed<T: std::str::FromStr>(
    lookup: &impl Fn(&str) -> Option<String>,
    variable: &'static str,
    default: T,
) -> Result<T, ConfigError> {
    match lookup(variable) {
        None => Ok(default),
        Some(value) => value.parse().map_err(|_| ConfigError { variable }),
    }
}

fn split_origins(value: &str) -> Vec<String> {
    value
        .split(',')
        .map(str::trim)
        .filter(|origin| !origin.is_empty())
        .map(str::to_owned)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn load(pairs: &[(&str, &str)]) -> Result<Config, ConfigError> {
        let vars: HashMap<String, String> = pairs
            .iter()
            .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
            .collect();
        Config::from_lookup(|name| vars.get(name).cloned())
    }

    #[test]
    fn missing_variables_take_defaults() {
        let config = load(&[]).unwrap();
        assert_eq!(config, Config::default());
        assert_eq!(config.storage_cap_bytes, 200_000_000);
        assert_eq!(config.share_max_images, 20);
        assert_eq!(config.share_max_bytes, 50_000_000);
        assert_eq!(config.max_request_body_bytes, 7_340_032);
        assert_eq!(config.allowed_origins, vec!["https://commitnote.eu"]);
        assert!(!config.report_rows_written);
    }

    #[test]
    fn every_variable_can_be_overridden() {
        let config = load(&[
            (STORAGE_CAP_BYTES_VAR, "1000"),
            (SHARE_MAX_IMAGES_VAR, "3"),
            (SHARE_MAX_BYTES_VAR, "2000"),
            (MAX_REQUEST_BODY_BYTES_VAR, "4000"),
            (
                ALLOWED_ORIGINS_VAR,
                "https://a.example,http://localhost:5173",
            ),
            (REPORT_ROWS_WRITTEN_VAR, "true"),
        ])
        .unwrap();
        assert_eq!(
            config,
            Config {
                storage_cap_bytes: 1000,
                share_max_images: 3,
                share_max_bytes: 2000,
                max_request_body_bytes: 4000,
                allowed_origins: vec!["https://a.example".into(), "http://localhost:5173".into()],
                report_rows_written: true,
            }
        );
    }

    #[test]
    fn report_rows_written_false_is_accepted() {
        assert!(
            !load(&[(REPORT_ROWS_WRITTEN_VAR, "false")])
                .unwrap()
                .report_rows_written
        );
    }

    #[test]
    fn allowed_origins_are_trimmed_and_empty_entries_dropped() {
        let config = load(&[(
            ALLOWED_ORIGINS_VAR,
            " https://a.example , ,https://b.example,, ",
        )])
        .unwrap();
        assert_eq!(
            config.allowed_origins,
            vec!["https://a.example", "https://b.example"]
        );
    }

    #[test]
    fn blank_allowed_origins_allow_no_origin() {
        assert!(
            load(&[(ALLOWED_ORIGINS_VAR, " , ")])
                .unwrap()
                .allowed_origins
                .is_empty()
        );
        assert!(
            load(&[(ALLOWED_ORIGINS_VAR, "")])
                .unwrap()
                .allowed_origins
                .is_empty()
        );
    }

    #[test]
    fn unparsable_values_name_the_variable_only() {
        let cases = [
            (STORAGE_CAP_BYTES_VAR, "lots"),
            (STORAGE_CAP_BYTES_VAR, "-1"),
            (STORAGE_CAP_BYTES_VAR, ""),
            (SHARE_MAX_IMAGES_VAR, "1.5"),
            (SHARE_MAX_IMAGES_VAR, "4294967296"),
            (SHARE_MAX_BYTES_VAR, "50 MB"),
            (MAX_REQUEST_BODY_BYTES_VAR, "0x10"),
            (REPORT_ROWS_WRITTEN_VAR, "yes"),
            (REPORT_ROWS_WRITTEN_VAR, "TRUE"),
            (REPORT_ROWS_WRITTEN_VAR, "1"),
            (REPORT_ROWS_WRITTEN_VAR, ""),
        ];
        for (variable, value) in cases {
            let error = load(&[(variable, value)]).unwrap_err();
            assert_eq!(error.variable, variable, "value {value:?}");
            let message = error.to_string();
            assert!(message.contains(variable));
            assert!(value.is_empty() || !message.contains(value));
        }
    }

    #[test]
    fn one_bad_variable_fails_the_whole_configuration() {
        let error = load(&[(SHARE_MAX_IMAGES_VAR, "5"), (SHARE_MAX_BYTES_VAR, "x")]).unwrap_err();
        assert_eq!(error.variable, SHARE_MAX_BYTES_VAR);
    }
}
