use serde_json::json;
use storage_tests::client::{Method, NotesRepo, Service, put_text, unknown_commit_id, verifier_of};

const NEW_TOKEN: &str = "a-new-token-after-the-passphrase-change";
const FILES: [(&str, &str); 3] = [
    ("config.md", "first"),
    ("notes/a.md", "second"),
    ("notes/b.md", "third"),
];

fn commit_body(parent: &str, public_parameters: &str, verifier: &str) -> serde_json::Value {
    let changes: Vec<_> = FILES
        .iter()
        .map(|(path, text)| put_text(path, &format!("re-encrypted {text}")))
        .collect();
    json!({
        "parent": parent,
        "message": "change passphrase",
        "changes": changes,
        "publicParameters": public_parameters,
        "verifier": verifier,
    })
}

#[tokio::test]
async fn passphrase_change_swaps_files_parameters_and_verifier_atomically() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    let head = repo.create_ok(&FILES).await;
    let new_verifier = verifier_of(NEW_TOKEN);

    repo.call(Method::POST, "/commits")
        .json(&commit_body(
            &unknown_commit_id(),
            "new-parameters",
            &new_verifier,
        ))
        .send()
        .await
        .expect_stale();
    assert_eq!(repo.head().await, head);
    assert_eq!(repo.public_parameters().await, "initial-parameters");
    let (entries, _) = repo.tree(&head, 100).await;
    assert_eq!(entries.len(), FILES.len());
    assert_eq!(
        repo.file_text(&head, "config.md").await.as_deref(),
        Some("first")
    );

    let new_head = repo
        .call(Method::POST, "/commits")
        .json(&commit_body(&head, "new-parameters", &new_verifier))
        .send()
        .await
        .expect_head(200);

    repo.call(Method::GET, "/head")
        .send()
        .await
        .expect_error(401, "unauthorized");
    let renewed = repo.with_token(NEW_TOKEN);
    assert_eq!(renewed.head().await, new_head);
    assert_eq!(repo.public_parameters().await, "new-parameters");

    let (entries, _) = renewed.tree(&new_head, 100).await;
    let paths: Vec<&str> = entries.iter().map(|(path, _)| path.as_str()).collect();
    assert_eq!(paths, ["config.md", "notes/a.md", "notes/b.md"]);
    for (path, text) in FILES {
        let expected = format!("re-encrypted {text}");
        assert_eq!(
            renewed.file_text(&new_head, path).await.as_deref(),
            Some(expected.as_str())
        );
    }

    renewed.delete().await.expect(204);
}

#[tokio::test]
async fn a_commit_with_only_one_of_parameters_and_verifier_is_rejected() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    let head = repo.create_ok(&FILES).await;

    repo.call(Method::POST, "/commits")
        .json(&json!({
            "parent": head,
            "message": "half a passphrase change",
            "changes": [put_text("config.md", "x")],
            "verifier": verifier_of(NEW_TOKEN),
        }))
        .send()
        .await
        .expect_error(400, "bad_request");

    assert_eq!(repo.head().await, head);
    repo.delete().await.expect(204);
}
