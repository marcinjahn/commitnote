/// The table whose presence marks an object as created.
pub const MARKER_TABLE: &str = "meta";

pub const STATEMENTS: [&str; 5] = [
    "CREATE TABLE IF NOT EXISTS meta (id INTEGER PRIMARY KEY CHECK (id = 1), public_parameters TEXT NOT NULL, verifier TEXT NOT NULL, head TEXT NOT NULL, head_seq INTEGER NOT NULL, bytes_used INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS blobs (sha TEXT PRIMARY KEY, data BLOB NOT NULL) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS commits (id TEXT PRIMARY KEY, seq INTEGER NOT NULL, parent TEXT NOT NULL, message TEXT NOT NULL, committed_at INTEGER NOT NULL) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, blob_sha TEXT NOT NULL) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS path_log (path TEXT NOT NULL, seq INTEGER NOT NULL, commit_id TEXT NOT NULL, blob_sha TEXT, PRIMARY KEY (path, seq)) WITHOUT ROWID",
];
