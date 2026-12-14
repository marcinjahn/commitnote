use std::collections::BTreeMap;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::error::ErrorKind;

pub const TREE_DEFAULT_LIMIT: u32 = 1000;
pub const TREE_MAX_LIMIT: u32 = 1000;
pub const COMMITS_DEFAULT_LIMIT: u32 = 100;
pub const COMMITS_MAX_LIMIT: u32 = 100;

/// Decodes a JSON request body; any failure (syntax, unknown field, missing field, wrong type)
/// is a bad request.
pub fn decode_json<T: DeserializeOwned>(body: &[u8]) -> Result<T, ErrorKind> {
    serde_json::from_slice(body).map_err(|_| ErrorKind::BadRequest)
}

/// One change of a commit, tagged by `kind`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Change {
    /// References a blob that is already stored.
    Put {
        path: String,
        blob_sha: String,
    },
    /// Carries inline text whose UTF-8 bytes are the blob.
    PutText {
        path: String,
        blob_sha: String,
        text: String,
    },
    Delete {
        path: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateNotesRepoRequest {
    pub public_parameters: String,
    pub verifier: String,
    pub message: String,
    pub changes: Vec<Change>,
}

/// `public_parameters` and `verifier` are both present only when the commit changes the passphrase.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CommitRequest {
    pub parent: String,
    pub message: String,
    pub changes: Vec<Change>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub public_parameters: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verifier: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReplaceHistoryRequest {
    pub head: String,
    pub message: String,
}

/// Outcome of an operation that moves the head: stale is a result, not an error.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "result", rename_all = "lowercase")]
pub enum CommitResult {
    Ok { head: String },
    Stale,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicParametersResponse {
    pub public_parameters: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeadResponse {
    pub head: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeEntry {
    pub path: String,
    pub blob_sha: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeResponse {
    pub entries: Vec<TreeEntry>,
    pub next_cursor: Option<String>,
}

/// Timestamps are milliseconds since the Unix epoch; `parents` is empty for a root commit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitSummary {
    pub id: String,
    pub parents: Vec<String>,
    pub message: String,
    pub committed_at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitsResponse {
    pub commits: Vec<CommitSummary>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OldestCommitResponse {
    pub commit: Option<CommitSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    pub blob_sha: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileResponse {
    pub file: Option<FileContent>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateShareRequest {
    pub notes_repo_id: String,
    pub write_verifier: String,
    pub envelope: String,
    pub image_count: u32,
}

/// Body of a share update and of a share read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShareContent {
    pub envelope: String,
    pub image_count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateShareResponse {
    pub share_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeQuery {
    pub commit: String,
    pub cursor: Option<String>,
    pub limit: u32,
}

impl TreeQuery {
    pub fn parse(query: &str) -> Result<Self, ErrorKind> {
        let mut params = Params::parse(query, &["commit", "cursor", "limit"])?;
        Ok(Self {
            commit: params.required("commit")?,
            cursor: params.optional("cursor"),
            limit: params.limit(TREE_DEFAULT_LIMIT, TREE_MAX_LIMIT)?,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitsQuery {
    pub from: String,
    pub path: String,
    pub cursor: Option<String>,
    pub limit: u32,
}

impl CommitsQuery {
    pub fn parse(query: &str) -> Result<Self, ErrorKind> {
        let mut params = Params::parse(query, &["from", "path", "cursor", "limit"])?;
        Ok(Self {
            from: params.required("from")?,
            path: params.required("path")?,
            cursor: params.optional("cursor"),
            limit: params.limit(COMMITS_DEFAULT_LIMIT, COMMITS_MAX_LIMIT)?,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OldestCommitQuery {
    pub from: String,
    pub path: String,
}

impl OldestCommitQuery {
    pub fn parse(query: &str) -> Result<Self, ErrorKind> {
        let mut params = Params::parse(query, &["from", "path"])?;
        Ok(Self {
            from: params.required("from")?,
            path: params.required("path")?,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileQuery {
    pub commit: String,
    pub path: String,
}

impl FileQuery {
    pub fn parse(query: &str) -> Result<Self, ErrorKind> {
        let mut params = Params::parse(query, &["commit", "path"])?;
        Ok(Self {
            commit: params.required("commit")?,
            path: params.required("path")?,
        })
    }
}

/// Percent-decoded query parameters, already checked against the allowed names and for duplicates.
struct Params(BTreeMap<String, String>);

impl Params {
    fn parse(query: &str, allowed: &[&str]) -> Result<Self, ErrorKind> {
        let mut values = BTreeMap::new();
        for (name, value) in form_urlencoded::parse(query.as_bytes()) {
            if !allowed.contains(&name.as_ref()) {
                return Err(ErrorKind::BadRequest);
            }
            if values
                .insert(name.into_owned(), value.into_owned())
                .is_some()
            {
                return Err(ErrorKind::BadRequest);
            }
        }
        Ok(Self(values))
    }

    fn required(&mut self, name: &str) -> Result<String, ErrorKind> {
        self.0.remove(name).ok_or(ErrorKind::BadRequest)
    }

    fn optional(&mut self, name: &str) -> Option<String> {
        self.0.remove(name)
    }

    fn limit(&mut self, default: u32, max: u32) -> Result<u32, ErrorKind> {
        let Some(value) = self.optional("limit") else {
            return Ok(default);
        };
        if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(ErrorKind::BadRequest);
        }
        match value.parse::<u32>() {
            Ok(limit) if (1..=max).contains(&limit) => Ok(limit),
            _ => Err(ErrorKind::BadRequest),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn put() -> Change {
        Change::Put {
            path: "a/b".into(),
            blob_sha: "sha".into(),
        }
    }

    fn assert_round_trip<T>(value: &T, expected: serde_json::Value)
    where
        T: Serialize + DeserializeOwned + PartialEq + std::fmt::Debug,
    {
        assert_eq!(serde_json::to_value(value).unwrap(), expected);
        let body = serde_json::to_vec(&expected).unwrap();
        assert_eq!(&decode_json::<T>(&body).unwrap(), value);
    }

    fn assert_bad_request<T: DeserializeOwned + std::fmt::Debug>(body: serde_json::Value) {
        let bytes = serde_json::to_vec(&body).unwrap();
        assert_eq!(decode_json::<T>(&bytes).unwrap_err(), ErrorKind::BadRequest);
    }

    #[test]
    fn change_round_trips_each_kind() {
        assert_round_trip(
            &put(),
            json!({"kind": "put", "path": "a/b", "blobSha": "sha"}),
        );
        assert_round_trip(
            &Change::PutText {
                path: "a".into(),
                blob_sha: "sha".into(),
                text: "hello".into(),
            },
            json!({"kind": "put-text", "path": "a", "blobSha": "sha", "text": "hello"}),
        );
        assert_round_trip(
            &Change::Delete { path: "a".into() },
            json!({"kind": "delete", "path": "a"}),
        );
    }

    #[test]
    fn change_rejects_wrong_kind_missing_field_and_unknown_field() {
        assert_bad_request::<Change>(json!({"kind": "rename", "path": "a"}));
        assert_bad_request::<Change>(json!({"path": "a"}));
        assert_bad_request::<Change>(json!({"kind": "put", "path": "a"}));
        assert_bad_request::<Change>(json!({"kind": "put-text", "path": "a", "blobSha": "s"}));
        assert_bad_request::<Change>(json!({"kind": "delete"}));
        assert_bad_request::<Change>(json!({"kind": "delete", "path": "a", "extra": 1}));
        assert_bad_request::<Change>(json!({"kind": "put", "path": "a", "blob_sha": "s"}));
    }

    #[test]
    fn create_notes_repo_request_round_trips_and_rejects() {
        let request = CreateNotesRepoRequest {
            public_parameters: "pp".into(),
            verifier: "v".into(),
            message: "m".into(),
            changes: vec![put()],
        };
        let body = json!({
            "publicParameters": "pp",
            "verifier": "v",
            "message": "m",
            "changes": [{"kind": "put", "path": "a/b", "blobSha": "sha"}],
        });
        assert_round_trip(&request, body.clone());

        let mut unknown = body.clone();
        unknown["extra"] = json!(true);
        assert_bad_request::<CreateNotesRepoRequest>(unknown);
        let mut missing = body;
        missing.as_object_mut().unwrap().remove("verifier");
        assert_bad_request::<CreateNotesRepoRequest>(missing);
    }

    #[test]
    fn commit_request_optional_fields_default_to_none() {
        let body = json!({"parent": "p", "message": "m", "changes": []});
        let request: CommitRequest = decode_json(body.to_string().as_bytes()).unwrap();
        assert_eq!(request.public_parameters, None);
        assert_eq!(request.verifier, None);
        assert_round_trip(&request, body);
    }

    #[test]
    fn commit_request_round_trips_with_passphrase_change() {
        let request = CommitRequest {
            parent: "p".into(),
            message: "m".into(),
            changes: vec![Change::Delete { path: "x".into() }],
            public_parameters: Some("pp".into()),
            verifier: Some("v".into()),
        };
        assert_round_trip(
            &request,
            json!({
                "parent": "p",
                "message": "m",
                "changes": [{"kind": "delete", "path": "x"}],
                "publicParameters": "pp",
                "verifier": "v",
            }),
        );
    }

    #[test]
    fn commit_request_rejects_unknown_and_missing_fields() {
        assert_bad_request::<CommitRequest>(
            json!({"parent": "p", "message": "m", "changes": [], "extra": 1}),
        );
        assert_bad_request::<CommitRequest>(json!({"message": "m", "changes": []}));
        assert_bad_request::<CommitRequest>(json!({"parent": "p", "message": "m"}));
        assert_bad_request::<CommitRequest>(
            json!({"parent": "p", "message": "m", "changes": [{"kind": "nope"}]}),
        );
    }

    #[test]
    fn replace_history_request_round_trips_and_rejects() {
        assert_round_trip(
            &ReplaceHistoryRequest {
                head: "h".into(),
                message: "m".into(),
            },
            json!({"head": "h", "message": "m"}),
        );
        assert_bad_request::<ReplaceHistoryRequest>(json!({"head": "h"}));
        assert_bad_request::<ReplaceHistoryRequest>(
            json!({"head": "h", "message": "m", "extra": 1}),
        );
    }

    #[test]
    fn share_requests_round_trip_and_reject() {
        assert_round_trip(
            &CreateShareRequest {
                notes_repo_id: "r".into(),
                write_verifier: "w".into(),
                envelope: "e".into(),
                image_count: 2,
            },
            json!({"notesRepoId": "r", "writeVerifier": "w", "envelope": "e", "imageCount": 2}),
        );
        assert_bad_request::<CreateShareRequest>(
            json!({"notesRepoId": "r", "writeVerifier": "w", "envelope": "e"}),
        );
        assert_bad_request::<CreateShareRequest>(
            json!({"notesRepoId": "r", "writeVerifier": "w", "envelope": "e", "imageCount": -1}),
        );
        assert_bad_request::<CreateShareRequest>(json!({
            "notesRepoId": "r", "writeVerifier": "w", "envelope": "e", "imageCount": 1, "x": 0
        }));

        assert_round_trip(
            &ShareContent {
                envelope: "e".into(),
                image_count: 0,
            },
            json!({"envelope": "e", "imageCount": 0}),
        );
        assert_bad_request::<ShareContent>(json!({"envelope": "e"}));
        assert_bad_request::<ShareContent>(json!({"envelope": "e", "imageCount": 0, "x": 0}));
    }

    #[test]
    fn commit_result_serializes_both_variants() {
        assert_round_trip(
            &CommitResult::Ok { head: "h".into() },
            json!({"result": "ok", "head": "h"}),
        );
        assert_round_trip(&CommitResult::Stale, json!({"result": "stale"}));
        assert_eq!(
            serde_json::to_string(&CommitResult::Stale).unwrap(),
            r#"{"result":"stale"}"#
        );
    }

    #[test]
    fn responses_use_camel_case_and_explicit_nulls() {
        assert_round_trip(
            &PublicParametersResponse {
                public_parameters: "pp".into(),
            },
            json!({"publicParameters": "pp"}),
        );
        assert_round_trip(&HeadResponse { head: "h".into() }, json!({"head": "h"}));
        assert_round_trip(
            &TreeResponse {
                entries: vec![TreeEntry {
                    path: "a".into(),
                    blob_sha: "s".into(),
                }],
                next_cursor: None,
            },
            json!({"entries": [{"path": "a", "blobSha": "s"}], "nextCursor": null}),
        );
        let summary = CommitSummary {
            id: "c".into(),
            parents: vec![],
            message: "m".into(),
            committed_at: 1_700_000_000_000,
        };
        let summary_json =
            json!({"id": "c", "parents": [], "message": "m", "committedAt": 1_700_000_000_000u64});
        assert_round_trip(
            &CommitsResponse {
                commits: vec![summary.clone()],
                next_cursor: Some("n".into()),
            },
            json!({"commits": [summary_json.clone()], "nextCursor": "n"}),
        );
        assert_round_trip(
            &OldestCommitResponse {
                commit: Some(summary),
            },
            json!({"commit": summary_json}),
        );
        assert_round_trip(
            &OldestCommitResponse { commit: None },
            json!({"commit": null}),
        );
        assert_round_trip(
            &FileResponse {
                file: Some(FileContent {
                    blob_sha: "s".into(),
                    text: "t".into(),
                }),
            },
            json!({"file": {"blobSha": "s", "text": "t"}}),
        );
        assert_round_trip(&FileResponse { file: None }, json!({"file": null}));
        assert_round_trip(
            &CreateShareResponse {
                share_id: "id".into(),
            },
            json!({"shareId": "id"}),
        );
    }

    #[test]
    fn decode_json_rejects_malformed_bodies() {
        assert_eq!(
            decode_json::<HeadResponse>(b"not json").unwrap_err(),
            ErrorKind::BadRequest
        );
        assert_eq!(
            decode_json::<HeadResponse>(b"").unwrap_err(),
            ErrorKind::BadRequest
        );
        assert_eq!(
            decode_json::<HeadResponse>(&[0xff, 0xfe]).unwrap_err(),
            ErrorKind::BadRequest
        );
    }

    #[test]
    fn tree_query_applies_defaults() {
        assert_eq!(
            TreeQuery::parse("commit=abc").unwrap(),
            TreeQuery {
                commit: "abc".into(),
                cursor: None,
                limit: 1000,
            }
        );
    }

    #[test]
    fn tree_query_reads_all_parameters_in_any_order() {
        assert_eq!(
            TreeQuery::parse("limit=5&cursor=next&commit=abc").unwrap(),
            TreeQuery {
                commit: "abc".into(),
                cursor: Some("next".into()),
                limit: 5,
            }
        );
    }

    #[test]
    fn tree_query_limit_bounds() {
        assert_eq!(TreeQuery::parse("commit=c&limit=1").unwrap().limit, 1);
        assert_eq!(TreeQuery::parse("commit=c&limit=1000").unwrap().limit, 1000);
        for limit in [
            "0",
            "1001",
            "-1",
            "abc",
            "",
            "1.5",
            "+5",
            "99999999999",
            " 5",
        ] {
            assert_eq!(
                TreeQuery::parse(&format!("commit=c&limit={limit}")).unwrap_err(),
                ErrorKind::BadRequest,
                "limit {limit:?}"
            );
        }
    }

    #[test]
    fn commits_query_defaults_and_bounds() {
        let query = CommitsQuery::parse("from=h&path=a").unwrap();
        assert_eq!(
            query,
            CommitsQuery {
                from: "h".into(),
                path: "a".into(),
                cursor: None,
                limit: 100,
            }
        );
        assert_eq!(
            CommitsQuery::parse("from=h&path=a&limit=100")
                .unwrap()
                .limit,
            100
        );
        assert_eq!(
            CommitsQuery::parse("from=h&path=a&limit=1").unwrap().limit,
            1
        );
        assert_eq!(
            CommitsQuery::parse("from=h&path=a&limit=101").unwrap_err(),
            ErrorKind::BadRequest
        );
        assert_eq!(
            CommitsQuery::parse("from=h&path=a&limit=0").unwrap_err(),
            ErrorKind::BadRequest
        );
        assert_eq!(
            CommitsQuery::parse("from=h&path=a&cursor=c")
                .unwrap()
                .cursor,
            Some("c".into())
        );
    }

    #[test]
    fn oldest_commit_and_file_queries_parse() {
        assert_eq!(
            OldestCommitQuery::parse("from=h&path=a").unwrap(),
            OldestCommitQuery {
                from: "h".into(),
                path: "a".into(),
            }
        );
        assert_eq!(
            FileQuery::parse("path=a&commit=c").unwrap(),
            FileQuery {
                commit: "c".into(),
                path: "a".into(),
            }
        );
    }

    #[test]
    fn queries_reject_missing_required_parameters() {
        assert_eq!(TreeQuery::parse("").unwrap_err(), ErrorKind::BadRequest);
        assert_eq!(
            TreeQuery::parse("limit=5").unwrap_err(),
            ErrorKind::BadRequest
        );
        assert_eq!(
            CommitsQuery::parse("from=h").unwrap_err(),
            ErrorKind::BadRequest
        );
        assert_eq!(
            CommitsQuery::parse("path=a").unwrap_err(),
            ErrorKind::BadRequest
        );
        assert_eq!(
            OldestCommitQuery::parse("from=h").unwrap_err(),
            ErrorKind::BadRequest
        );
        assert_eq!(
            FileQuery::parse("commit=c").unwrap_err(),
            ErrorKind::BadRequest
        );
    }

    #[test]
    fn queries_reject_duplicate_parameters() {
        assert_eq!(
            TreeQuery::parse("commit=a&commit=b").unwrap_err(),
            ErrorKind::BadRequest
        );
        assert_eq!(
            TreeQuery::parse("commit=a&limit=1&limit=2").unwrap_err(),
            ErrorKind::BadRequest
        );
        assert_eq!(
            FileQuery::parse("commit=a&path=b&path=b").unwrap_err(),
            ErrorKind::BadRequest
        );
    }

    #[test]
    fn queries_reject_unknown_parameters() {
        assert_eq!(
            TreeQuery::parse("commit=a&extra=1").unwrap_err(),
            ErrorKind::BadRequest
        );
        assert_eq!(
            OldestCommitQuery::parse("from=h&path=a&limit=5").unwrap_err(),
            ErrorKind::BadRequest
        );
        assert_eq!(
            FileQuery::parse("commit=a&path=b&cursor=c").unwrap_err(),
            ErrorKind::BadRequest
        );
    }

    #[test]
    fn queries_percent_decode_paths_with_slashes_and_spaces() {
        let query = FileQuery::parse("commit=c&path=notes%2Fmy%20folder%2Fa%20b.md").unwrap();
        assert_eq!(query.path, "notes/my folder/a b.md");
        let query = CommitsQuery::parse("from=h&path=a%2Fb%20c%2B%26%3D").unwrap();
        assert_eq!(query.path, "a/b c+&=");
        let query = OldestCommitQuery::parse("from=h&path=%C5%BC%C3%B3%C5%82w").unwrap();
        assert_eq!(query.path, "żółw");
    }
}
