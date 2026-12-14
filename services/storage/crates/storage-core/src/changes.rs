//! Validation of decoded request bodies. Every function reports a violation as
//! [`ErrorKind::BadRequest`].

use std::collections::HashSet;

use crate::api::{
    Change, CommitRequest, CreateNotesRepoRequest, CreateShareRequest, ReplaceHistoryRequest,
    ShareContent,
};
use crate::error::ErrorKind;
use crate::ids::{
    validate_blob_sha, validate_commit_id, validate_envelope, validate_message,
    validate_notes_repo_id, validate_path, validate_public_parameters, validate_verifier,
};

/// Validates every change and rejects a path that two changes share.
fn validate_changes(changes: &[Change]) -> Result<(), ErrorKind> {
    let mut seen = HashSet::with_capacity(changes.len());
    for change in changes {
        let path = match change {
            Change::Put { path, blob_sha } | Change::PutText { path, blob_sha, .. } => {
                validate_blob_sha(blob_sha)?;
                path
            }
            Change::Delete { path } => path,
        };
        validate_path(path)?;
        if !seen.insert(path.as_str()) {
            return Err(ErrorKind::BadRequest);
        }
    }
    Ok(())
}

/// A new notes repo is created from inline text only, and never from an empty commit.
pub fn validate_create(request: &CreateNotesRepoRequest) -> Result<(), ErrorKind> {
    validate_public_parameters(&request.public_parameters)?;
    validate_verifier(&request.verifier)?;
    validate_message(&request.message)?;
    if request.changes.is_empty()
        || !request
            .changes
            .iter()
            .all(|change| matches!(change, Change::PutText { .. }))
    {
        return Err(ErrorKind::BadRequest);
    }
    validate_changes(&request.changes)
}

pub fn validate_commit(request: &CommitRequest) -> Result<(), ErrorKind> {
    validate_commit_id(&request.parent)?;
    validate_message(&request.message)?;
    match (&request.public_parameters, &request.verifier) {
        (Some(public_parameters), Some(verifier)) => {
            validate_public_parameters(public_parameters)?;
            validate_verifier(verifier)?;
        }
        (None, None) => {}
        _ => return Err(ErrorKind::BadRequest),
    }
    validate_changes(&request.changes)
}

pub fn validate_replace_history(request: &ReplaceHistoryRequest) -> Result<(), ErrorKind> {
    validate_commit_id(&request.head)?;
    validate_message(&request.message)
}

pub fn validate_create_share(request: &CreateShareRequest) -> Result<(), ErrorKind> {
    validate_notes_repo_id(&request.notes_repo_id)?;
    validate_verifier(&request.write_verifier)?;
    validate_envelope(&request.envelope)
}

pub fn validate_share_content(content: &ShareContent) -> Result<(), ErrorKind> {
    validate_envelope(&content.envelope)
}

#[cfg(test)]
mod tests {
    use super::*;

    const BAD: Result<(), ErrorKind> = Err(ErrorKind::BadRequest);
    const SHA: &str = "0123456789abcdef0123456789abcdef01234567";

    fn hex64() -> String {
        "a".repeat(64)
    }

    fn put_text(path: &str) -> Change {
        Change::PutText {
            path: path.to_owned(),
            blob_sha: SHA.to_owned(),
            text: "text".to_owned(),
        }
    }

    fn put(path: &str) -> Change {
        Change::Put {
            path: path.to_owned(),
            blob_sha: SHA.to_owned(),
        }
    }

    fn delete(path: &str) -> Change {
        Change::Delete {
            path: path.to_owned(),
        }
    }

    fn create() -> CreateNotesRepoRequest {
        CreateNotesRepoRequest {
            public_parameters: "params".to_owned(),
            verifier: hex64(),
            message: "init".to_owned(),
            changes: vec![put_text("config.json"), put_text("a/b.md")],
        }
    }

    fn commit() -> CommitRequest {
        CommitRequest {
            parent: hex64(),
            message: "save".to_owned(),
            changes: vec![put("a.md"), put_text("b.md"), delete("c.md")],
            public_parameters: None,
            verifier: None,
        }
    }

    #[test]
    fn create_accepts_a_valid_request() {
        assert_eq!(validate_create(&create()), Ok(()));
    }

    #[test]
    fn create_rejects_invalid_public_parameters_verifier_and_message() {
        let mut request = create();
        request.public_parameters.clear();
        assert_eq!(validate_create(&request), BAD);

        let mut request = create();
        request.public_parameters = "x".repeat(65_537);
        assert_eq!(validate_create(&request), BAD);

        let mut request = create();
        request.verifier = "A".repeat(64);
        assert_eq!(validate_create(&request), BAD);

        let mut request = create();
        request.message = "x".repeat(65_537);
        assert_eq!(validate_create(&request), BAD);
    }

    #[test]
    fn create_rejects_empty_changes() {
        let mut request = create();
        request.changes.clear();
        assert_eq!(validate_create(&request), BAD);
    }

    #[test]
    fn create_accepts_only_put_text() {
        let mut request = create();
        request.changes.push(put("c.md"));
        assert_eq!(validate_create(&request), BAD);

        let mut request = create();
        request.changes.push(delete("c.md"));
        assert_eq!(validate_create(&request), BAD);
    }

    #[test]
    fn create_rejects_invalid_change_fields_and_duplicate_paths() {
        let mut request = create();
        request.changes.push(put_text("/c.md"));
        assert_eq!(validate_create(&request), BAD);

        let mut request = create();
        request.changes.push(Change::PutText {
            path: "c.md".to_owned(),
            blob_sha: SHA.to_uppercase(),
            text: String::new(),
        });
        assert_eq!(validate_create(&request), BAD);

        let mut request = create();
        request.changes.push(put_text("config.json"));
        assert_eq!(validate_create(&request), BAD);
    }

    #[test]
    fn commit_accepts_a_valid_request() {
        assert_eq!(validate_commit(&commit()), Ok(()));
    }

    #[test]
    fn commit_accepts_empty_changes() {
        let mut request = commit();
        request.changes.clear();
        assert_eq!(validate_commit(&request), Ok(()));
    }

    #[test]
    fn commit_rejects_invalid_parent_and_message() {
        let mut request = commit();
        request.parent = "a".repeat(63);
        assert_eq!(validate_commit(&request), BAD);

        let mut request = commit();
        request.parent.clear();
        assert_eq!(validate_commit(&request), BAD);

        let mut request = commit();
        request.message = "x".repeat(65_537);
        assert_eq!(validate_commit(&request), BAD);
    }

    #[test]
    fn commit_rejects_invalid_change_fields() {
        for change in [
            put(".."),
            put_text("a//b"),
            delete(""),
            Change::Put {
                path: "d.md".to_owned(),
                blob_sha: "xyz".to_owned(),
            },
        ] {
            let mut request = commit();
            request.changes.push(change);
            assert_eq!(validate_commit(&request), BAD);
        }
    }

    #[test]
    fn commit_rejects_a_path_changed_twice_whatever_the_kinds() {
        for change in [put("a.md"), put_text("a.md"), delete("a.md")] {
            let mut request = commit();
            request.changes.push(change);
            assert_eq!(validate_commit(&request), BAD);
        }
    }

    #[test]
    fn commit_passphrase_change_needs_both_fields() {
        let mut request = commit();
        request.public_parameters = Some("params".to_owned());
        request.verifier = Some(hex64());
        assert_eq!(validate_commit(&request), Ok(()));

        let mut request = commit();
        request.public_parameters = Some("params".to_owned());
        assert_eq!(validate_commit(&request), BAD);

        let mut request = commit();
        request.verifier = Some(hex64());
        assert_eq!(validate_commit(&request), BAD);
    }

    #[test]
    fn commit_validates_passphrase_change_fields_when_present() {
        let mut request = commit();
        request.public_parameters = Some(String::new());
        request.verifier = Some(hex64());
        assert_eq!(validate_commit(&request), BAD);

        let mut request = commit();
        request.public_parameters = Some("params".to_owned());
        request.verifier = Some("short".to_owned());
        assert_eq!(validate_commit(&request), BAD);
    }

    #[test]
    fn replace_history_validates_head_and_message() {
        let request = ReplaceHistoryRequest {
            head: hex64(),
            message: "replace".to_owned(),
        };
        assert_eq!(validate_replace_history(&request), Ok(()));

        let invalid_head = ReplaceHistoryRequest {
            head: "A".repeat(64),
            ..request.clone()
        };
        assert_eq!(validate_replace_history(&invalid_head), BAD);

        let invalid_message = ReplaceHistoryRequest {
            message: "x".repeat(65_537),
            ..request
        };
        assert_eq!(validate_replace_history(&invalid_message), BAD);
    }

    fn create_share() -> CreateShareRequest {
        CreateShareRequest {
            notes_repo_id: "a".repeat(20),
            write_verifier: hex64(),
            envelope: "sealed".to_owned(),
            image_count: 0,
        }
    }

    #[test]
    fn create_share_accepts_a_valid_request() {
        assert_eq!(validate_create_share(&create_share()), Ok(()));
    }

    #[test]
    fn create_share_rejects_each_invalid_field() {
        let mut request = create_share();
        request.notes_repo_id = "a".repeat(19);
        assert_eq!(validate_create_share(&request), BAD);

        let mut request = create_share();
        request.write_verifier = "a".repeat(63);
        assert_eq!(validate_create_share(&request), BAD);

        let mut request = create_share();
        request.envelope.clear();
        assert_eq!(validate_create_share(&request), BAD);
    }

    #[test]
    fn share_content_needs_a_non_empty_envelope() {
        let content = ShareContent {
            envelope: "sealed".to_owned(),
            image_count: 2,
        };
        assert_eq!(validate_share_content(&content), Ok(()));

        let empty = ShareContent {
            envelope: String::new(),
            image_count: 2,
        };
        assert_eq!(validate_share_content(&empty), BAD);
    }
}
