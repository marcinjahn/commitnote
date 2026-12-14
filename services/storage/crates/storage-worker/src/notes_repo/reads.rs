use serde::Deserialize;
use storage_core::api::{
    CommitSummary, CommitsQuery, CommitsResponse, FileContent, FileQuery, FileResponse,
    HeadResponse, OldestCommitQuery, OldestCommitResponse, PublicParametersResponse, TreeEntry,
    TreeQuery, TreeResponse,
};
use storage_core::error::ErrorKind;
use storage_core::ids::validate_blob_sha;
use worker::{Response, SqlStorageValue};

use super::{FileRow, RequestContext};
use crate::http::{Failure, json};
use crate::sql::CountingSql;

pub fn public_parameters(ctx: &RequestContext<'_>) -> Result<Response, Failure> {
    let meta = ctx.existing_meta()?;
    json(
        &PublicParametersResponse {
            public_parameters: meta.public_parameters,
        },
        200,
    )
}

pub fn head(ctx: &RequestContext<'_>) -> Result<Response, Failure> {
    let meta = ctx.authorized_meta()?;
    json(&HeadResponse { head: meta.head }, 200)
}

pub fn tree(ctx: &RequestContext<'_>, query: &str) -> Result<Response, Failure> {
    let meta = ctx.authorized_meta()?;
    let query = TreeQuery::parse(query)?;
    let seq = commit_seq(ctx.sql, &query.commit)?;
    let after = query.cursor.unwrap_or_default();
    let fetch = i64::from(query.limit) + 1;
    let mut rows: Vec<FileRow> = if seq == meta.head_seq {
        ctx.sql.rows(
            "SELECT path, blob_sha FROM files WHERE path > ? ORDER BY path LIMIT ?",
            vec![after.into(), fetch.into()],
        )?
    } else {
        ctx.sql.rows(
            "SELECT path, blob_sha FROM path_log AS entry \
             WHERE path > ? AND blob_sha IS NOT NULL \
             AND seq = (SELECT MAX(seq) FROM path_log WHERE path = entry.path AND seq <= ?) \
             ORDER BY path LIMIT ?",
            vec![after.into(), seq.into(), fetch.into()],
        )?
    };
    let next_cursor = truncate_page(&mut rows, query.limit, |row| row.path.clone());
    json(
        &TreeResponse {
            entries: rows
                .into_iter()
                .map(|row| TreeEntry {
                    path: row.path,
                    blob_sha: row.blob_sha,
                })
                .collect(),
            next_cursor,
        },
        200,
    )
}

pub fn blob(ctx: &RequestContext<'_>, blob_sha: &str) -> Result<Response, Failure> {
    ctx.authorized_meta()?;
    validate_blob_sha(blob_sha)?;
    let data = blob_data(ctx.sql, blob_sha)?.ok_or(ErrorKind::NotFound)?;
    Ok(Response::from_bytes(data)?)
}

pub fn commits(ctx: &RequestContext<'_>, query: &str) -> Result<Response, Failure> {
    ctx.authorized_meta()?;
    let query = CommitsQuery::parse(query)?;
    let from_seq = commit_seq(ctx.sql, &query.from)?;
    let newest_seq = match query.cursor.as_deref() {
        Some(cursor) => (parse_seq(cursor)? - 1).min(from_seq),
        None => from_seq,
    };
    let mut entries: Vec<LogEntry> = ctx.sql.rows(
        "SELECT entry.seq AS seq, c.id AS id, c.parent AS parent, c.message AS message, \
         c.committed_at AS committed_at \
         FROM path_log AS entry JOIN commits AS c ON c.id = entry.commit_id \
         WHERE entry.path = ? AND entry.seq <= ? ORDER BY entry.seq DESC LIMIT ?",
        vec![
            query.path.into(),
            newest_seq.into(),
            (i64::from(query.limit) + 1).into(),
        ],
    )?;
    let next_cursor = truncate_page(&mut entries, query.limit, |entry| entry.seq.to_string());
    json(
        &CommitsResponse {
            commits: entries.into_iter().map(LogEntry::into_summary).collect(),
            next_cursor,
        },
        200,
    )
}

pub fn oldest_commit(ctx: &RequestContext<'_>, query: &str) -> Result<Response, Failure> {
    ctx.authorized_meta()?;
    let query = OldestCommitQuery::parse(query)?;
    let from_seq = commit_seq(ctx.sql, &query.from)?;
    let entry: Option<LogEntry> = ctx.sql.first(
        "SELECT entry.seq AS seq, c.id AS id, c.parent AS parent, c.message AS message, \
         c.committed_at AS committed_at \
         FROM path_log AS entry JOIN commits AS c ON c.id = entry.commit_id \
         WHERE entry.path = ? AND entry.seq <= ? ORDER BY entry.seq ASC LIMIT 1",
        vec![query.path.into(), from_seq.into()],
    )?;
    json(
        &OldestCommitResponse {
            commit: entry.map(LogEntry::into_summary),
        },
        200,
    )
}

pub fn file(ctx: &RequestContext<'_>, query: &str) -> Result<Response, Failure> {
    ctx.authorized_meta()?;
    let query = FileQuery::parse(query)?;
    let seq = commit_seq(ctx.sql, &query.commit)?;
    let entry: Option<PathBlob> = ctx.sql.first(
        "SELECT blob_sha FROM path_log WHERE path = ? AND seq <= ? ORDER BY seq DESC LIMIT 1",
        vec![query.path.into(), seq.into()],
    )?;
    let file = match entry.and_then(|entry| entry.blob_sha) {
        None => None,
        Some(blob_sha) => {
            let data = blob_data(ctx.sql, &blob_sha)?.ok_or_else(|| {
                worker::Error::RustError("a file refers to a missing blob".into())
            })?;
            let text = String::from_utf8(data).map_err(|_| ErrorKind::BadRequest)?;
            Some(FileContent { blob_sha, text })
        }
    };
    json(&FileResponse { file }, 200)
}

#[derive(Deserialize)]
struct CommitSeq {
    seq: i64,
}

#[derive(Deserialize)]
struct PathBlob {
    blob_sha: Option<String>,
}

#[derive(Deserialize)]
struct LogEntry {
    seq: i64,
    id: String,
    parent: String,
    message: String,
    committed_at: u64,
}

impl LogEntry {
    fn into_summary(self) -> CommitSummary {
        CommitSummary {
            id: self.id,
            parents: if self.parent.is_empty() {
                Vec::new()
            } else {
                vec![self.parent]
            },
            message: self.message,
            committed_at: self.committed_at,
        }
    }
}

/// The sequence number of a stored commit; an unknown commit id is not found.
fn commit_seq(sql: &CountingSql, commit_id: &str) -> Result<i64, Failure> {
    let commit: Option<CommitSeq> = sql.first(
        "SELECT seq FROM commits WHERE id = ?",
        vec![commit_id.into()],
    )?;
    Ok(commit.ok_or(ErrorKind::NotFound)?.seq)
}

fn blob_data(sql: &CountingSql, blob_sha: &str) -> worker::Result<Option<Vec<u8>>> {
    let row = sql.first_raw(
        "SELECT data FROM blobs WHERE sha = ?",
        vec![blob_sha.into()],
    )?;
    match row.and_then(|columns| columns.into_iter().next()) {
        None => Ok(None),
        Some(SqlStorageValue::Blob(data)) => Ok(Some(data)),
        Some(_) => Err(worker::Error::RustError("blob data is not a blob".into())),
    }
}

/// A commits cursor is the decimal sequence number of the last commit of the previous page.
fn parse_seq(cursor: &str) -> Result<i64, ErrorKind> {
    if cursor.is_empty() || !cursor.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(ErrorKind::BadRequest);
    }
    cursor.parse().map_err(|_| ErrorKind::BadRequest)
}

/// Pages are fetched one row longer than `limit`; the extra row only signals that more exist.
fn truncate_page<T>(
    rows: &mut Vec<T>,
    limit: u32,
    cursor_of: impl Fn(&T) -> String,
) -> Option<String> {
    let limit = usize::try_from(limit).unwrap_or(usize::MAX);
    if rows.len() > limit {
        rows.truncate(limit);
        rows.last().map(cursor_of)
    } else {
        None
    }
}
