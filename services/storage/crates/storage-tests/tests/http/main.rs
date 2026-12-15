//! HTTP-level tests of the storage service through its public API. They run against the server at
//! `STORAGE_SERVICE_URL`, whatever its configuration: they read no rows-written header and never
//! fill a storage cap. Every test uses its own random notes repo and tokens and deletes the notes repo it
//! created, so the suite can run repeatedly against one server and leaves none behind.

mod api_surface;
mod concurrency;
mod cors;
mod notes_repo_deletion;
mod passphrase_change;
mod shares;
