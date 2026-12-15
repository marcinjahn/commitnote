use storage_tests::client::{ALLOWED_ORIGIN, Method, NotesRepo, Service};

const FOREIGN_ORIGIN: &str = "https://example.org";

async fn preflight(repo: &NotesRepo, origin: &str) -> storage_tests::client::Reply {
    repo.anonymous(Method::OPTIONS, "/commits")
        .origin(origin)
        .header("Access-Control-Request-Method", "POST")
        .header(
            "Access-Control-Request-Headers",
            "authorization, content-type",
        )
        .send()
        .await
}

#[tokio::test]
async fn preflight_from_the_allowed_origin_is_granted() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);

    let reply = preflight(&repo, ALLOWED_ORIGIN).await.expect(204);

    assert_eq!(
        reply.header("Access-Control-Allow-Origin"),
        Some(ALLOWED_ORIGIN)
    );
    let allowed_headers = reply
        .header("Access-Control-Allow-Headers")
        .expect("allowed headers")
        .to_ascii_lowercase();
    assert!(
        allowed_headers.contains("authorization"),
        "{allowed_headers}"
    );
    let allowed_methods = reply
        .header("Access-Control-Allow-Methods")
        .expect("allowed methods");
    for method in ["GET", "POST", "PUT", "DELETE"] {
        assert!(allowed_methods.contains(method), "{allowed_methods}");
    }
}

#[tokio::test]
async fn preflight_from_another_origin_is_not_granted() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);

    let reply = preflight(&repo, FOREIGN_ORIGIN).await.expect(204);

    assert_eq!(reply.header("Access-Control-Allow-Origin"), None);
    assert_eq!(reply.header("Access-Control-Allow-Methods"), None);
}

#[tokio::test]
async fn responses_carry_the_allowed_origin_only_for_that_origin() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    repo.create_ok(&[("a.md", "text")]).await;

    let allowed = repo
        .anonymous(Method::GET, "/public-parameters")
        .origin(ALLOWED_ORIGIN)
        .send()
        .await
        .expect(200);
    assert_eq!(
        allowed.header("Access-Control-Allow-Origin"),
        Some(ALLOWED_ORIGIN)
    );

    let unknown = NotesRepo::new(&service)
        .anonymous(Method::GET, "/public-parameters")
        .origin(ALLOWED_ORIGIN)
        .send()
        .await
        .expect(404);
    assert_eq!(
        unknown.header("Access-Control-Allow-Origin"),
        Some(ALLOWED_ORIGIN)
    );

    let foreign = repo
        .anonymous(Method::GET, "/public-parameters")
        .origin(FOREIGN_ORIGIN)
        .send()
        .await
        .expect(200);
    assert_eq!(foreign.header("Access-Control-Allow-Origin"), None);

    let none = repo
        .anonymous(Method::GET, "/public-parameters")
        .send()
        .await
        .expect(200);
    assert_eq!(none.header("Access-Control-Allow-Origin"), None);

    repo.delete().await.expect(204);
}
