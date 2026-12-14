//! Derivation of commit ids. A commit id is a SHA-256 over a length-prefixed encoding of the
//! parent, the message and the changes, so equal inputs always give equal ids and no two different
//! inputs share an encoding.

use sha2::{Digest, Sha256};

const DOMAIN: &[u8] = b"commitnote-commit-v1\0";

/// A change as it takes part in the commit id: inline text and stored blobs are both a `Put`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommitIdChange<'a> {
    Put { path: &'a str, blob_sha: &'a str },
    Delete { path: &'a str },
}

fn update_field(hasher: &mut Sha256, value: &str) {
    hasher.update((value.len() as u64).to_be_bytes());
    hasher.update(value.as_bytes());
}

/// `parent` is the empty string for a root commit.
pub fn commit_id(parent: &str, message: &str, changes: &[CommitIdChange]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(DOMAIN);
    update_field(&mut hasher, parent);
    update_field(&mut hasher, message);
    hasher.update((changes.len() as u64).to_be_bytes());
    for change in changes {
        match change {
            CommitIdChange::Put { path, blob_sha } => {
                update_field(&mut hasher, "put");
                update_field(&mut hasher, path);
                update_field(&mut hasher, blob_sha);
            }
            CommitIdChange::Delete { path } => {
                update_field(&mut hasher, "delete");
                update_field(&mut hasher, path);
                update_field(&mut hasher, "");
            }
        }
    }
    hex::encode(hasher.finalize())
}

/// The id of the root commit that replace history creates: every `(path, blob sha)` pair is a
/// `Put`, in bytewise path order, so the id does not depend on the order of `files`.
pub fn root_commit_id_for_tree(message: &str, files: &[(String, String)]) -> String {
    let mut sorted: Vec<(&str, &str)> = files
        .iter()
        .map(|(path, blob_sha)| (path.as_str(), blob_sha.as_str()))
        .collect();
    sorted.sort_unstable();
    let changes: Vec<CommitIdChange> = sorted
        .into_iter()
        .map(|(path, blob_sha)| CommitIdChange::Put { path, blob_sha })
        .collect();
    commit_id("", message, &changes)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHA: &str = "0123456789abcdef0123456789abcdef01234567";
    const OTHER_SHA: &str = "fedcba9876543210fedcba9876543210fedcba98";

    #[test]
    fn matches_the_golden_vector() {
        // Computed independently of this code with:
        //   { printf 'commitnote-commit-v1\x00'
        //     printf '\x00\x00\x00\x00\x00\x00\x00\x00'
        //     printf '\x00\x00\x00\x00\x00\x00\x00\x04init'
        //     printf '\x00\x00\x00\x00\x00\x00\x00\x02'
        //     printf '\x00\x00\x00\x00\x00\x00\x00\x03put'
        //     printf '\x00\x00\x00\x00\x00\x00\x00\x0bconfig.json'
        //     printf '\x00\x00\x00\x00\x00\x00\x00\x280123456789abcdef0123456789abcdef01234567'
        //     printf '\x00\x00\x00\x00\x00\x00\x00\x06delete'
        //     printf '\x00\x00\x00\x00\x00\x00\x00\x03old'
        //     printf '\x00\x00\x00\x00\x00\x00\x00\x00'
        //   } | sha256sum
        let id = commit_id(
            "",
            "init",
            &[
                CommitIdChange::Put {
                    path: "config.json",
                    blob_sha: SHA,
                },
                CommitIdChange::Delete { path: "old" },
            ],
        );
        assert_eq!(
            id,
            "afb083c296275d220719d3f897dad31044e6c8fdf3638560e48fa3e7f6024fce"
        );
    }

    #[test]
    fn id_is_deterministic_lowercase_hex() {
        let first = commit_id("", "m", &[]);
        assert_eq!(first, commit_id("", "m", &[]));
        assert_eq!(first.len(), 64);
        assert!(
            first
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        );
    }

    #[test]
    fn change_order_matters() {
        let a = CommitIdChange::Put {
            path: "a",
            blob_sha: SHA,
        };
        let b = CommitIdChange::Put {
            path: "b",
            blob_sha: SHA,
        };
        assert_ne!(commit_id("", "m", &[a, b]), commit_id("", "m", &[b, a]));
    }

    #[test]
    fn put_and_delete_of_the_same_path_differ() {
        let put = CommitIdChange::Put {
            path: "a",
            blob_sha: SHA,
        };
        let delete = CommitIdChange::Delete { path: "a" };
        assert_ne!(commit_id("", "m", &[put]), commit_id("", "m", &[delete]));
    }

    #[test]
    fn parent_message_and_blob_sha_all_take_part() {
        let put = CommitIdChange::Put {
            path: "a",
            blob_sha: SHA,
        };
        let other = CommitIdChange::Put {
            path: "a",
            blob_sha: OTHER_SHA,
        };
        let base = commit_id("", "m", &[put]);
        assert_ne!(base, commit_id(&"b".repeat(64), "m", &[put]));
        assert_ne!(base, commit_id("", "n", &[put]));
        assert_ne!(base, commit_id("", "m", &[other]));
        assert_ne!(base, commit_id("", "m", &[]));
    }

    #[test]
    fn length_prefixes_separate_adjacent_fields() {
        assert_ne!(commit_id("", "ab", &[]), commit_id("a", "b", &[]));
        let ab_c = [
            CommitIdChange::Delete { path: "ab" },
            CommitIdChange::Delete { path: "c" },
        ];
        let a_bc = [
            CommitIdChange::Delete { path: "a" },
            CommitIdChange::Delete { path: "bc" },
        ];
        assert_ne!(commit_id("", "m", &ab_c), commit_id("", "m", &a_bc));
    }

    #[test]
    fn root_commit_id_does_not_depend_on_input_order() {
        let files = vec![
            ("b.md".to_owned(), SHA.to_owned()),
            ("a/z.md".to_owned(), OTHER_SHA.to_owned()),
            ("a.md".to_owned(), SHA.to_owned()),
        ];
        let mut reversed = files.clone();
        reversed.reverse();
        assert_eq!(
            root_commit_id_for_tree("replace", &files),
            root_commit_id_for_tree("replace", &reversed)
        );
    }

    #[test]
    fn root_commit_id_sorts_paths_bytewise_into_puts() {
        let files = vec![
            ("b".to_owned(), SHA.to_owned()),
            ("a/z".to_owned(), OTHER_SHA.to_owned()),
            ("a.md".to_owned(), SHA.to_owned()),
        ];
        // '.' (0x2e) sorts before '/' (0x2f).
        let expected = commit_id(
            "",
            "replace",
            &[
                CommitIdChange::Put {
                    path: "a.md",
                    blob_sha: SHA,
                },
                CommitIdChange::Put {
                    path: "a/z",
                    blob_sha: OTHER_SHA,
                },
                CommitIdChange::Put {
                    path: "b",
                    blob_sha: SHA,
                },
            ],
        );
        assert_eq!(root_commit_id_for_tree("replace", &files), expected);
    }

    #[test]
    fn root_commit_id_of_an_empty_tree_has_no_changes() {
        assert_eq!(root_commit_id_for_tree("m", &[]), commit_id("", "m", &[]));
    }
}
