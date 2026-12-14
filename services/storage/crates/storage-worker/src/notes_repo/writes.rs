use std::collections::HashSet;

use serde::Deserialize;
use storage_core::api::{
    Change, CommitRequest, CommitResult, CreateNotesRepoRequest, ReplaceHistoryRequest,
};
use storage_core::changes::{validate_commit, validate_create, validate_replace_history};
use storage_core::commit_id::{CommitIdChange, commit_id, root_commit_id_for_tree};
use storage_core::error::ErrorKind;
use storage_core::ids::validate_blob_sha;
use storage_core::quota::{
    blob_row_bytes, check_storage, commit_row_bytes, file_row_bytes, meta_row_bytes,
    path_log_row_bytes, total_bytes,
};
use worker::{Date, Response, SqlStorageValue};

use super::{FileRow, RequestContext, commit_result};
use crate::http::{Failure, checked_body, json_body, no_content};
use crate::runtime_interop::transaction_sync;
use crate::sql::CountingSql;

/// Decodes and validates a creation request, before anything is stored for it.
pub fn parse_create(ctx: &RequestContext<'_>) -> Result<CreateNotesRepoRequest, ErrorKind> {
    let request: CreateNotesRepoRequest = json_body(&ctx.body, ctx.config)?;
    validate_create(&request)?;
    Ok(request)
}

pub fn create(
    ctx: &RequestContext<'_>,
    request: &CreateNotesRepoRequest,
) -> Result<Response, Failure> {
    let result = transaction_sync(ctx.state, || -> Result<CommitResult, Failure> {
        if ctx.meta()?.is_some() {
            return Ok(CommitResult::Stale);
        }
        let blobs = new_inline_blobs(ctx.sql, &request.changes)?;
        let commit = NewCommit {
            id: commit_id("", &request.message, &commit_id_changes(&request.changes)),
            seq: 1,
            parent: "",
            message: &request.message,
        };
        let tree_changes = tree_changes(ctx.sql, &request.changes)?;
        let bytes_used = total_bytes([
            added_bytes(&blobs, &commit, &tree_changes),
            meta_row_bytes(&request.public_parameters, &request.verifier),
        ]);
        check_storage(0, bytes_used, ctx.config.storage_cap_bytes)?;
        insert_blobs(ctx.sql, &blobs)?;
        insert_commit(ctx.sql, &commit)?;
        apply_tree_changes(ctx.sql, &tree_changes, &commit)?;
        ctx.sql.execute(
            "INSERT INTO meta (id, public_parameters, verifier, head, head_seq, bytes_used) \
             VALUES (1, ?, ?, ?, ?, ?)",
            vec![
                request.public_parameters.as_str().into(),
                request.verifier.as_str().into(),
                commit.id.as_str().into(),
                commit.seq.into(),
                sql_integer(bytes_used)?,
            ],
        )?;
        Ok(CommitResult::Ok { head: commit.id })
    })?;
    commit_result(&result, 201)
}

pub fn put_blob(ctx: &RequestContext<'_>, blob_sha: &str) -> Result<Response, Failure> {
    let meta = ctx.authorized_meta()?;
    validate_blob_sha(blob_sha)?;
    let data = checked_body(&ctx.body, ctx.config)?;
    transaction_sync(ctx.state, || -> Result<(), Failure> {
        if blob_exists(ctx.sql, blob_sha)? {
            return Ok(());
        }
        let size = blob_row_bytes(blob_sha, data);
        check_storage(meta.bytes_used, size, ctx.config.storage_cap_bytes)?;
        insert_blobs(
            ctx.sql,
            &[NewBlob {
                sha: blob_sha,
                data,
            }],
        )?;
        set_bytes_used(ctx.sql, meta.bytes_used.saturating_add(size))?;
        Ok(())
    })?;
    no_content()
}

pub fn commit(ctx: &RequestContext<'_>) -> Result<Response, Failure> {
    let meta = ctx.authorized_meta()?;
    let request: CommitRequest = json_body(&ctx.body, ctx.config)?;
    validate_commit(&request)?;
    let result = transaction_sync(ctx.state, || -> Result<CommitResult, Failure> {
        if request.parent != meta.head {
            return Ok(CommitResult::Stale);
        }
        for change in &request.changes {
            if let Change::Put { blob_sha, .. } = change
                && !blob_exists(ctx.sql, blob_sha)?
            {
                return Err(ErrorKind::BadRequest.into());
            }
        }
        let blobs = new_inline_blobs(ctx.sql, &request.changes)?;
        let commit = NewCommit {
            id: commit_id(
                &request.parent,
                &request.message,
                &commit_id_changes(&request.changes),
            ),
            seq: meta.head_seq + 1,
            parent: &request.parent,
            message: &request.message,
        };
        let tree_changes = tree_changes(ctx.sql, &request.changes)?;
        let (replaced_meta, new_meta) = match (&request.public_parameters, &request.verifier) {
            (Some(public_parameters), Some(verifier)) => (
                meta_row_bytes(&meta.public_parameters, &meta.verifier),
                meta_row_bytes(public_parameters, verifier),
            ),
            _ => (0, 0),
        };
        let added = total_bytes([added_bytes(&blobs, &commit, &tree_changes), new_meta]);
        let retained = meta.bytes_used.saturating_sub(replaced_meta);
        check_storage(retained, added, ctx.config.storage_cap_bytes)?;
        insert_blobs(ctx.sql, &blobs)?;
        insert_commit(ctx.sql, &commit)?;
        apply_tree_changes(ctx.sql, &tree_changes, &commit)?;
        ctx.sql.execute(
            "UPDATE meta SET head = ?, head_seq = ?, bytes_used = ?, \
             public_parameters = COALESCE(?, public_parameters), verifier = COALESCE(?, verifier) \
             WHERE id = 1",
            vec![
                commit.id.as_str().into(),
                commit.seq.into(),
                sql_integer(retained.saturating_add(added))?,
                request.public_parameters.as_deref().into(),
                request.verifier.as_deref().into(),
            ],
        )?;
        Ok(CommitResult::Ok { head: commit.id })
    })?;
    commit_result(&result, 200)
}

/// Collapses the history into one root commit holding the current tree and drops every blob the
/// tree no longer refers to. It only ever frees space, so it is never rejected for quota; it
/// recomputes `bytes_used` from every table, which also drops any drift.
pub fn replace_history(ctx: &RequestContext<'_>) -> Result<Response, Failure> {
    let meta = ctx.authorized_meta()?;
    let request: ReplaceHistoryRequest = json_body(&ctx.body, ctx.config)?;
    validate_replace_history(&request)?;
    let result = transaction_sync(ctx.state, || -> Result<CommitResult, Failure> {
        if request.head != meta.head {
            return Ok(CommitResult::Stale);
        }
        let files: Vec<(String, String)> = ctx
            .sql
            .rows::<FileRow>("SELECT path, blob_sha FROM files", Vec::new())?
            .into_iter()
            .map(|file| (file.path, file.blob_sha))
            .collect();
        let commit = NewCommit {
            id: root_commit_id_for_tree(&request.message, &files),
            seq: meta.head_seq + 1,
            parent: "",
            message: &request.message,
        };
        ctx.sql.execute("DELETE FROM path_log", Vec::new())?;
        ctx.sql.execute("DELETE FROM commits", Vec::new())?;
        ctx.sql.execute(
            "DELETE FROM blobs WHERE sha NOT IN (SELECT blob_sha FROM files)",
            Vec::new(),
        )?;
        insert_commit(ctx.sql, &commit)?;
        for (path, blob_sha) in &files {
            insert_path_log(ctx.sql, path, &commit, Some(blob_sha))?;
        }
        let stored: Option<StoredBytes> = ctx.sql.first(STORED_BYTES_QUERY, Vec::new())?;
        ctx.sql.execute(
            "UPDATE meta SET head = ?, head_seq = ?, bytes_used = ? WHERE id = 1",
            vec![
                commit.id.as_str().into(),
                commit.seq.into(),
                sql_integer(stored.map_or(0, |stored| stored.bytes))?,
            ],
        )?;
        Ok(CommitResult::Ok { head: commit.id })
    })?;
    commit_result(&result, 200)
}

/// The stored size of a notes repo, the same per-row formula as the `quota` row sizes: byte lengths
/// of the client-controlled columns, with a deletion's missing blob counted as zero. Text columns
/// are cast to blobs because `length` counts characters for text.
const STORED_BYTES_QUERY: &str = "SELECT \
    (SELECT COALESCE(SUM(length(CAST(sha AS BLOB)) + length(data)), 0) FROM blobs) \
    + (SELECT COALESCE(SUM(length(CAST(id AS BLOB)) + length(CAST(parent AS BLOB)) \
        + length(CAST(message AS BLOB))), 0) FROM commits) \
    + (SELECT COALESCE(SUM(length(CAST(path AS BLOB)) + length(CAST(blob_sha AS BLOB))), 0) \
        FROM files) \
    + (SELECT COALESCE(SUM(length(CAST(path AS BLOB)) + length(CAST(commit_id AS BLOB)) \
        + COALESCE(length(CAST(blob_sha AS BLOB)), 0)), 0) FROM path_log) \
    + (SELECT COALESCE(SUM(length(CAST(public_parameters AS BLOB)) \
        + length(CAST(verifier AS BLOB))), 0) FROM meta) \
    AS bytes";

struct NewCommit<'a> {
    id: String,
    seq: i64,
    parent: &'a str,
    message: &'a str,
}

struct NewBlob<'a> {
    sha: &'a str,
    data: &'a [u8],
}

/// A change that alters the current tree.
struct TreeChange<'a> {
    path: &'a str,
    /// The blob the path points to afterwards; `None` deletes it.
    blob_sha: Option<&'a str>,
    /// Whether the path has no `files` row yet.
    path_is_new: bool,
}

#[derive(Deserialize)]
struct CurrentBlob {
    blob_sha: String,
}

#[derive(Deserialize)]
struct StoredBytes {
    bytes: u64,
}

fn commit_id_changes(changes: &[Change]) -> Vec<CommitIdChange<'_>> {
    changes
        .iter()
        .map(|change| match change {
            Change::Put { path, blob_sha } | Change::PutText { path, blob_sha, .. } => {
                CommitIdChange::Put { path, blob_sha }
            }
            Change::Delete { path } => CommitIdChange::Delete { path },
        })
        .collect()
}

/// The inline blobs of `changes` that are not stored yet, each blob sha once.
fn new_inline_blobs<'a>(
    sql: &CountingSql,
    changes: &'a [Change],
) -> worker::Result<Vec<NewBlob<'a>>> {
    let mut seen = HashSet::new();
    let mut blobs = Vec::new();
    for change in changes {
        if let Change::PutText { blob_sha, text, .. } = change
            && seen.insert(blob_sha.as_str())
            && !blob_exists(sql, blob_sha)?
        {
            blobs.push(NewBlob {
                sha: blob_sha,
                data: text.as_bytes(),
            });
        }
    }
    Ok(blobs)
}

/// The size of every row a write adds: new blobs, the commit, a log row per tree change and a
/// `files` row per path the tree does not have yet. Deleted `files` rows subtract nothing.
fn added_bytes(
    blobs: &[NewBlob<'_>],
    commit: &NewCommit<'_>,
    tree_changes: &[TreeChange<'_>],
) -> u64 {
    let blob_rows = blobs.iter().map(|blob| blob_row_bytes(blob.sha, blob.data));
    let tree_rows = tree_changes.iter().map(|change| {
        let log_row = path_log_row_bytes(change.path, &commit.id, change.blob_sha);
        match change.blob_sha {
            Some(blob_sha) if change.path_is_new => {
                total_bytes([log_row, file_row_bytes(change.path, blob_sha)])
            }
            _ => log_row,
        }
    });
    total_bytes(blob_rows.chain(tree_rows).chain([commit_row_bytes(
        &commit.id,
        commit.parent,
        commit.message,
    )]))
}

fn blob_exists(sql: &CountingSql, blob_sha: &str) -> worker::Result<bool> {
    Ok(sql
        .first_raw("SELECT 1 FROM blobs WHERE sha = ?", vec![blob_sha.into()])?
        .is_some())
}

fn insert_blobs(sql: &CountingSql, blobs: &[NewBlob<'_>]) -> worker::Result<()> {
    for blob in blobs {
        sql.execute(
            "INSERT INTO blobs (sha, data) VALUES (?, ?)",
            vec![blob.sha.into(), SqlStorageValue::Blob(blob.data.to_vec())],
        )?;
    }
    Ok(())
}

fn insert_commit(sql: &CountingSql, commit: &NewCommit<'_>) -> worker::Result<()> {
    let committed_at = sql_integer(Date::now().as_millis())?;
    sql.execute(
        "INSERT INTO commits (id, seq, parent, message, committed_at) VALUES (?, ?, ?, ?, ?)",
        vec![
            commit.id.as_str().into(),
            commit.seq.into(),
            commit.parent.into(),
            commit.message.into(),
            committed_at,
        ],
    )?;
    Ok(())
}

/// The changes that alter the current tree: deleting an absent path, or putting the blob a path
/// already has, changes nothing.
fn tree_changes<'a>(
    sql: &CountingSql,
    changes: &'a [Change],
) -> worker::Result<Vec<TreeChange<'a>>> {
    let mut tree_changes = Vec::new();
    for change in changes {
        let (path, blob_sha) = match change {
            Change::Put { path, blob_sha } | Change::PutText { path, blob_sha, .. } => {
                (path.as_str(), Some(blob_sha.as_str()))
            }
            Change::Delete { path } => (path.as_str(), None),
        };
        let current: Option<CurrentBlob> = sql.first(
            "SELECT blob_sha FROM files WHERE path = ?",
            vec![path.into()],
        )?;
        if current.as_ref().map(|current| current.blob_sha.as_str()) != blob_sha {
            tree_changes.push(TreeChange {
                path,
                blob_sha,
                path_is_new: current.is_none(),
            });
        }
    }
    Ok(tree_changes)
}

fn apply_tree_changes(
    sql: &CountingSql,
    tree_changes: &[TreeChange<'_>],
    commit: &NewCommit<'_>,
) -> worker::Result<()> {
    for TreeChange { path, blob_sha, .. } in tree_changes {
        match blob_sha {
            Some(blob_sha) => sql.execute(
                "INSERT INTO files (path, blob_sha) VALUES (?, ?) \
                 ON CONFLICT (path) DO UPDATE SET blob_sha = excluded.blob_sha",
                vec![(*path).into(), (*blob_sha).into()],
            )?,
            None => sql.execute("DELETE FROM files WHERE path = ?", vec![(*path).into()])?,
        };
        insert_path_log(sql, path, commit, *blob_sha)?;
    }
    Ok(())
}

fn insert_path_log(
    sql: &CountingSql,
    path: &str,
    commit: &NewCommit<'_>,
    blob_sha: Option<&str>,
) -> worker::Result<()> {
    sql.execute(
        "INSERT INTO path_log (path, seq, commit_id, blob_sha) VALUES (?, ?, ?, ?)",
        vec![
            path.into(),
            commit.seq.into(),
            commit.id.as_str().into(),
            blob_sha.into(),
        ],
    )?;
    Ok(())
}

fn set_bytes_used(sql: &CountingSql, bytes_used: u64) -> worker::Result<()> {
    sql.execute(
        "UPDATE meta SET bytes_used = ? WHERE id = 1",
        vec![sql_integer(bytes_used)?],
    )?;
    Ok(())
}

fn sql_integer(value: u64) -> worker::Result<SqlStorageValue> {
    i64::try_from(value)
        .map(SqlStorageValue::from)
        .map_err(|_| worker::Error::RustError("integer out of range".into()))
}
