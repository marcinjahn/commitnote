use serde_json::json;
use storage_tests::client::{
    MAX_REQUEST_BODY_BYTES, Method, NotesRepo, Service, Share, blob_sha, delete, put, put_text,
    verifier_of,
};

const WRONG_TOKEN: &str = "a-token-nobody-was-issued-at-all";

#[tokio::test]
async fn an_unknown_notes_repo_is_not_found() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);

    repo.anonymous(Method::GET, "/public-parameters")
        .send()
        .await
        .expect_error(404, "not_found");
    repo.call(Method::GET, "/head")
        .send()
        .await
        .expect_error(404, "not_found");
}

#[tokio::test]
async fn authenticated_routes_reject_a_missing_or_wrong_bearer_token() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    let head = repo.create_ok(&[("a.md", "text")]).await;
    let sha = blob_sha(b"text");
    let routes = [
        (Method::GET, "/head".to_owned()),
        (Method::GET, format!("/tree?commit={head}")),
        (Method::GET, format!("/blobs/{sha}")),
        (Method::PUT, format!("/blobs/{sha}")),
        (Method::POST, "/commits".to_owned()),
        (Method::GET, format!("/commits?from={head}&path=a.md")),
        (
            Method::GET,
            format!("/commits/oldest?from={head}&path=a.md"),
        ),
        (Method::GET, format!("/files?commit={head}&path=a.md")),
        (Method::POST, "/replace-history".to_owned()),
        (Method::DELETE, String::new()),
    ];
    for (method, operation) in routes {
        let label = format!("{method} {operation}");
        let missing = repo.anonymous(method.clone(), &operation).send().await;
        assert_eq!(missing.status, 401, "{label} without a token: {missing:?}");
        let wrong = repo
            .anonymous(method.clone(), &operation)
            .bearer(WRONG_TOKEN)
            .send()
            .await;
        assert_eq!(wrong.status, 401, "{label} with a wrong token: {wrong:?}");
        let short = repo
            .anonymous(method, &operation)
            .bearer("short")
            .send()
            .await;
        assert_eq!(
            short.status, 401,
            "{label} with a malformed token: {short:?}"
        );
    }
    assert_eq!(repo.head().await, head);
    repo.delete().await.expect(204);
}

#[tokio::test]
async fn tree_paging_returns_every_entry_once_in_path_order() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    let head = repo
        .create_ok(&[
            ("e.md", "5"),
            ("b/a.md", "2"),
            ("a.md", "1"),
            ("d.md", "4"),
            ("b/c.md", "3"),
        ])
        .await;

    let (entries, pages) = repo.tree(&head, 2).await;

    let paths: Vec<&str> = entries.iter().map(|(path, _)| path.as_str()).collect();
    assert_eq!(paths, ["a.md", "b/a.md", "b/c.md", "d.md", "e.md"]);
    assert_eq!(pages, 3);
    for (path, sha) in &entries {
        let text = match path.as_str() {
            "a.md" => "1",
            "b/a.md" => "2",
            "b/c.md" => "3",
            "d.md" => "4",
            _ => "5",
        };
        assert_eq!(sha, &blob_sha(text.as_bytes()));
    }

    let (all, pages) = repo.tree(&head, 1000).await;
    assert_eq!(all, entries);
    assert_eq!(pages, 1);
    repo.delete().await.expect(204);
}

#[tokio::test]
async fn a_tree_at_an_older_commit_shows_the_older_files() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    let first = repo.create_ok(&[("a.md", "one"), ("b.md", "two")]).await;
    let second = repo
        .commit_ok(&first, vec![delete("a.md"), put_text("c.md", "three")])
        .await;

    let (older, _) = repo.tree(&first, 100).await;
    let (newer, _) = repo.tree(&second, 100).await;

    let older: Vec<&str> = older.iter().map(|(path, _)| path.as_str()).collect();
    let newer: Vec<&str> = newer.iter().map(|(path, _)| path.as_str()).collect();
    assert_eq!(older, ["a.md", "b.md"]);
    assert_eq!(newer, ["b.md", "c.md"]);
    repo.delete().await.expect(204);
}

#[tokio::test]
async fn blobs_round_trip_as_raw_bytes_and_commits_can_reference_them() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    let head = repo.create_ok(&[("a.md", "text")]).await;
    let data: Vec<u8> = (0..=255).cycle().take(10_000).collect();
    let sha = blob_sha(&data);

    repo.get_blob(&sha).await.expect_error(404, "not_found");
    repo.commit(&head, vec![put("image.bin", &sha)])
        .await
        .expect_error(400, "bad_request");
    repo.put_blob(&sha, data.clone()).await.expect(204);
    repo.put_blob(&sha, data.clone()).await.expect(204);
    let stored = repo.get_blob(&sha).await.expect(200);
    assert!(stored.body == data);

    let new_head = repo.commit_ok(&head, vec![put("image.bin", &sha)]).await;
    let (entries, _) = repo.tree(&new_head, 100).await;
    assert!(entries.contains(&("image.bin".to_owned(), sha)));
    repo.delete().await.expect(204);
}

#[tokio::test]
async fn history_across_a_rename_is_kept_per_path() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    let first = repo.create_ok(&[("old.md", "original")]).await;
    let original_sha = blob_sha(b"original");
    let renamed = repo
        .commit_ok(&first, vec![delete("old.md"), put("new.md", &original_sha)])
        .await;
    let edited = repo
        .commit_ok(&renamed, vec![put_text("new.md", "edited")])
        .await;

    let old_log = repo.commits(&edited, "old.md", None, 100).await;
    let old_ids: Vec<&str> = old_log["commits"]
        .as_array()
        .expect("commits")
        .iter()
        .map(|commit| commit["id"].as_str().expect("id"))
        .collect();
    assert_eq!(old_ids, [renamed.as_str(), first.as_str()]);
    assert_eq!(old_log["nextCursor"], json!(null));

    let new_log = repo.commits(&edited, "new.md", None, 100).await;
    let new_commits = new_log["commits"].as_array().expect("commits");
    let new_ids: Vec<&str> = new_commits
        .iter()
        .map(|commit| commit["id"].as_str().expect("id"))
        .collect();
    assert_eq!(new_ids, [edited.as_str(), renamed.as_str()]);
    assert_eq!(new_commits[0]["parents"], json!([renamed]));
    assert_eq!(new_commits[0]["message"], "save");
    assert!(new_commits[0]["committedAt"].as_u64().expect("a timestamp") > 0);

    let from_rename = repo.commits(&renamed, "new.md", None, 100).await;
    assert_eq!(from_rename["commits"].as_array().expect("commits").len(), 1);

    let root = repo.oldest_commit(&edited, "old.md").await;
    assert_eq!(root["id"], first);
    assert_eq!(root["parents"], json!([]));
    assert_eq!(repo.oldest_commit(&edited, "new.md").await["id"], renamed);
    assert_eq!(repo.oldest_commit(&first, "new.md").await, json!(null));
    assert_eq!(repo.oldest_commit(&edited, "never.md").await, json!(null));

    let first_page = repo.commits(&edited, "old.md", None, 1).await;
    assert_eq!(first_page["commits"][0]["id"], renamed);
    let cursor = first_page["nextCursor"].as_str().expect("a next cursor");
    let second_page = repo.commits(&edited, "old.md", Some(cursor), 1).await;
    assert_eq!(second_page["commits"][0]["id"], first);
    assert_eq!(second_page["nextCursor"], json!(null));
    repo.delete().await.expect(204);
}

#[tokio::test]
async fn files_at_an_older_commit_return_the_older_text() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    let first = repo.create_ok(&[("a.md", "older text")]).await;
    let second = repo
        .commit_ok(&first, vec![put_text("a.md", "newer text")])
        .await;
    let third = repo.commit_ok(&second, vec![delete("a.md")]).await;

    assert_eq!(
        repo.file_text(&first, "a.md").await.as_deref(),
        Some("older text")
    );
    assert_eq!(
        repo.file_text(&second, "a.md").await.as_deref(),
        Some("newer text")
    );
    assert_eq!(repo.file_text(&third, "a.md").await, None);
    assert_eq!(repo.file_text(&first, "missing.md").await, None);

    repo.call(
        Method::GET,
        &format!("/files?commit={}&path=a.md", "c".repeat(64)),
    )
    .send()
    .await
    .expect_error(404, "not_found");

    repo.delete().await.expect(204);
}

#[tokio::test]
async fn a_request_body_over_the_limit_is_too_large() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    let head = repo.create_ok(&[("a.md", "text")]).await;

    let oversized = vec![0u8; MAX_REQUEST_BODY_BYTES + 1];
    repo.put_blob(&blob_sha(&oversized), oversized)
        .await
        .expect_error(413, "too_large");
    repo.call(Method::POST, "/commits")
        .bytes(vec![b' '; MAX_REQUEST_BODY_BYTES + 1])
        .send()
        .await
        .expect_error(413, "too_large");

    assert_eq!(repo.head().await, head);
    repo.delete().await.expect(204);
}

#[tokio::test]
async fn malformed_requests_are_bad_requests() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    let head = repo.create_ok(&[("a.md", "text")]).await;

    repo.call(Method::POST, "/commits")
        .bytes(b"not json".to_vec())
        .send()
        .await
        .expect_error(400, "bad_request");
    repo.call(Method::GET, "/tree")
        .send()
        .await
        .expect_error(400, "bad_request");
    repo.commit(&head, vec![put_text("../escape.md", "x")])
        .await
        .expect_error(400, "bad_request");
    repo.call(Method::PUT, "/blobs/not-a-sha")
        .bytes(vec![1])
        .send()
        .await
        .expect_error(400, "bad_request");
    assert_eq!(repo.head().await, head);
    repo.delete().await.expect(204);
}

#[tokio::test]
async fn internal_operations_are_not_reachable_from_outside() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    repo.create_ok(&[("a.md", "text")]).await;
    let (share, reply) = Share::create(&service, &repo, "envelope", 1).await;
    reply.expect(201);

    repo.call(Method::POST, "/internal/authorize")
        .send()
        .await
        .expect_error(404, "not_found");
    share
        .anonymous(Method::POST, "/internal/create")
        .json(&json!({
            "notesRepoId": repo.id(),
            "writeVerifier": verifier_of(&share.write_secret),
            "envelope": "overwritten",
            "imageCount": 1,
        }))
        .send()
        .await
        .expect_error(404, "not_found");

    repo.delete().await.expect(204);
}
