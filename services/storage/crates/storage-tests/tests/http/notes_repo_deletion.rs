use storage_tests::client::{Method, NotesRepo, Service, Share, blob_sha};

const WRONG_TOKEN: &str = "a-token-nobody-was-issued-at-all";
const NEW_TOKEN: &str = "another-token-for-the-recreated-repo";

#[tokio::test]
async fn deleting_a_notes_repo_removes_it_and_frees_its_id() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    let head = repo.create_ok(&[("a.md", "text")]).await;
    let (share, reply) = Share::create(&service, &repo, "envelope", 1).await;
    reply.expect(201);

    repo.anonymous(Method::DELETE, "")
        .send()
        .await
        .expect_error(401, "unauthorized");
    repo.anonymous(Method::DELETE, "")
        .bearer(WRONG_TOKEN)
        .send()
        .await
        .expect_error(401, "unauthorized");
    assert_eq!(repo.head().await, head);

    let deleted = repo.delete().await.expect(204);
    assert!(deleted.body.is_empty(), "reply {deleted:?}");

    let sha = blob_sha(b"text");
    repo.anonymous(Method::GET, "/public-parameters")
        .send()
        .await
        .expect_error(404, "not_found");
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
    ];
    for (method, operation) in routes {
        let label = format!("{method} {operation}");
        let reply = repo.call(method, &operation).send().await;
        assert_eq!(reply.status, 404, "{label} after the deletion: {reply:?}");
        reply.expect_error(404, "not_found");
    }
    repo.delete().await.expect_error(404, "not_found");

    share.anonymous(Method::GET, "").send().await.expect(200);

    let recreated = repo.with_token(NEW_TOKEN);
    recreated
        .create(&[("b.md", "other")])
        .await
        .expect_head(201);
    repo.call(Method::GET, "/head")
        .send()
        .await
        .expect_error(401, "unauthorized");

    recreated.delete().await.expect(204);
    share.call(Method::DELETE, "").send().await.expect(204);
}

#[tokio::test]
async fn deleting_an_unknown_notes_repo_is_not_found() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);

    repo.delete().await.expect_error(404, "not_found");
}
