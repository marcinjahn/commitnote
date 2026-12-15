//! Tests of the per-notes-repo storage cap. They upload until the cap answers 507, so they run
//! only against a server with a small cap (`STORAGE_SERVICE_CAP_BYTES`). Chunks stay below any
//! per-value limit, and each test ends by replacing the history of its notes repo, which frees the
//! uploaded data, or by deleting the notes repo.

use storage_tests::client::{
    Method, NotesRepo, Service, blob_sha, cap_bytes, delete, put, put_text,
};

const MAX_CHUNK_BYTES: u64 = 1_000_000;
const MAX_UPLOADS: u64 = 200;
const MESSAGE_BYTES: u64 = 60_000;
const PATH_BYTES: usize = 1000;

fn chunk_bytes() -> usize {
    usize::try_from((cap_bytes() / 4).min(MAX_CHUNK_BYTES)).expect("a chunk fits in memory")
}

fn chunk(index: usize) -> Vec<u8> {
    let mut data = vec![b'x'; chunk_bytes()];
    let label = index.to_string();
    data[..label.len()].copy_from_slice(label.as_bytes());
    data
}

/// Uploads chunks until the server answers 507 and returns the blob identifiers it stored.
async fn upload_until_full(repo: &NotesRepo) -> Vec<String> {
    let mut stored = Vec::new();
    for index in 0..usize::try_from(MAX_UPLOADS).expect("a small count") {
        let data = chunk(index);
        let sha = blob_sha(&data);
        let reply = repo.put_blob(&sha, data).await;
        if reply.status == 507 {
            reply.expect_error(507, "storage_full");
            return stored;
        }
        reply.expect(204);
        stored.push(sha);
    }
    panic!(
        "{MAX_UPLOADS} uploads of {} bytes never filled the cap",
        chunk_bytes()
    );
}

#[tokio::test]
async fn replacing_history_frees_the_space_held_by_deleted_files() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    let first_head = repo.create_ok(&[("keep.md", "kept text")]).await;

    let stored = upload_until_full(&repo).await;
    assert!(
        stored.len() >= 3,
        "the cap holds only {} chunks",
        stored.len()
    );
    assert_eq!(repo.head().await, first_head);

    let rejected_data = chunk(stored.len());
    let rejected_sha = blob_sha(&rejected_data);
    repo.get_blob(&rejected_sha)
        .await
        .expect_error(404, "not_found");

    let paths: Vec<String> = (0..stored.len())
        .map(|index| format!("big/{index}.bin"))
        .collect();
    let puts = paths
        .iter()
        .zip(&stored)
        .map(|(path, sha)| put(path, sha))
        .collect();
    let with_files = repo.commit_ok(&first_head, puts).await;
    let without_files = repo
        .commit_ok(&with_files, paths.iter().map(|path| delete(path)).collect())
        .await;

    repo.put_blob(&rejected_sha, rejected_data.clone())
        .await
        .expect_error(507, "storage_full");

    let new_head = repo.replace_history(&without_files).await.expect_head(200);
    assert_ne!(new_head, without_files);
    assert_eq!(repo.head().await, new_head);

    repo.put_blob(&rejected_sha, rejected_data)
        .await
        .expect(204);
    repo.get_blob(&stored[0])
        .await
        .expect_error(404, "not_found");

    let commits = repo.commits(&new_head, "keep.md", None, 10).await;
    let commits = commits["commits"].as_array().expect("commits");
    assert_eq!(commits.len(), 1, "commits {commits:?}");
    assert_eq!(commits[0]["id"], new_head);
    assert_eq!(commits[0]["parents"], serde_json::json!([]));
    assert_eq!(
        repo.file_text(&new_head, "keep.md").await.as_deref(),
        Some("kept text")
    );
    let (entries, _) = repo.tree(&new_head, 100).await;
    assert_eq!(entries.len(), 1);

    repo.replace_history(&new_head).await.expect_head(200);
}

#[tokio::test]
async fn a_notes_repo_filled_to_the_cap_is_deleted() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    repo.create_ok(&[("keep.md", "kept text")]).await;
    upload_until_full(&repo).await;

    repo.delete().await.expect(204);
    repo.anonymous(Method::GET, "/public-parameters")
        .send()
        .await
        .expect_error(404, "not_found");

    repo.create_ok(&[("keep.md", "kept text")]).await;
    let data = chunk(0);
    repo.put_blob(&blob_sha(&data), data).await.expect(204);

    repo.delete().await.expect(204);
}

#[tokio::test]
async fn replacing_a_stale_head_changes_nothing() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    let first_head = repo.create_ok(&[("a.md", "one")]).await;
    let second_head = repo
        .commit_ok(&first_head, vec![put_text("a.md", "two")])
        .await;

    repo.replace_history(&first_head).await.expect_stale();

    assert_eq!(repo.head().await, second_head);
    let commits = repo.commits(&second_head, "a.md", None, 10).await;
    assert_eq!(commits["commits"].as_array().expect("commits").len(), 2);

    repo.replace_history(&second_head).await.expect_head(200);
}

#[tokio::test]
async fn a_commit_over_the_cap_is_rejected_and_leaves_the_head_alone() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    let head = repo.create_ok(&[("keep.md", "kept text")]).await;
    upload_until_full(&repo).await;

    let oversized = "y".repeat(chunk_bytes());
    repo.commit(&head, vec![put_text("big.md", &oversized)])
        .await
        .expect_error(507, "storage_full");

    assert_eq!(repo.head().await, head);
    let (entries, _) = repo.tree(&head, 100).await;
    assert_eq!(entries.len(), 1);
    assert_eq!(repo.file_text(&head, "big.md").await, None);
    repo.get_blob(&blob_sha(oversized.as_bytes()))
        .await
        .expect_error(404, "not_found");

    repo.replace_history(&head).await.expect_head(200);
}

#[tokio::test]
async fn commit_messages_count_toward_the_cap() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    let mut head = repo.create_ok(&[("keep.md", "kept text")]).await;
    let message = "m".repeat(usize::try_from((cap_bytes() / 4).min(MESSAGE_BYTES)).expect("small"));
    let message_bytes = u64::try_from(message.len()).expect("small");

    let mut accepted = 0;
    loop {
        assert!(
            accepted * message_bytes <= cap_bytes(),
            "{accepted} messages of {message_bytes} bytes did not fill the cap"
        );
        let reply = repo.commit_with_message(&head, &message, Vec::new()).await;
        if reply.status == 507 {
            reply.expect_error(507, "storage_full");
            break;
        }
        head = reply.expect_head(200);
        accepted += 1;
    }

    assert!(accepted > 0, "not even one message fits the cap");
    assert_eq!(repo.head().await, head);

    repo.replace_history(&head).await.expect_head(200);
}

#[tokio::test]
async fn paths_of_new_files_count_toward_the_cap() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    let head = repo.create_ok(&[("keep.md", "kept text")]).await;
    let stored = upload_until_full(&repo).await;

    let path_count = chunk_bytes() / PATH_BYTES + 2;
    let changes = (0..path_count)
        .map(|index| {
            let stem = format!("n{index:06}-");
            put(
                &format!("{stem}{}", "p".repeat(PATH_BYTES - stem.len())),
                &stored[0],
            )
        })
        .collect();
    repo.commit(&head, changes)
        .await
        .expect_error(507, "storage_full");

    assert_eq!(repo.head().await, head);
    let (entries, _) = repo.tree(&head, 100).await;
    assert_eq!(entries.len(), 1);

    repo.replace_history(&head).await.expect_head(200);
}
