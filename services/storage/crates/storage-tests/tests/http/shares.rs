use serde_json::json;
use storage_tests::client::{Method, NotesRepo, Service, Share};

const WRONG_TOKEN: &str = "a-token-nobody-was-issued-at-all";

fn image(index: usize, len: usize) -> Vec<u8> {
    (0..len)
        .map(|offset| u8::try_from((index * 31 + offset) % 251).expect("a byte"))
        .collect()
}

async fn notes_repo(service: &Service) -> NotesRepo {
    let repo = NotesRepo::new(service);
    repo.create_ok(&[("a.md", "text")]).await;
    repo
}

#[tokio::test]
async fn share_lifecycle_with_unauthenticated_reads() {
    let service = Service::from_env();
    let repo = notes_repo(&service).await;

    let (share, reply) = Share::create(&service, &repo, "envelope-1", 3).await;
    let reply = reply.expect(201);
    assert_eq!(share.id.len(), 64, "reply {reply:?}");

    let content = share
        .anonymous(Method::GET, "")
        .send()
        .await
        .expect(200)
        .json();
    assert_eq!(content, json!({"envelope": "envelope-1", "imageCount": 3}));

    let images = [image(0, 3_000_000), image(1, 1000), image(2, 1)];
    for (index, data) in images.iter().enumerate() {
        share
            .call(Method::PUT, &format!("/images/{index}"))
            .bytes(data.clone())
            .send()
            .await
            .expect(204);
    }
    for (index, data) in images.iter().enumerate() {
        let reply = share
            .anonymous(Method::GET, &format!("/images/{index}"))
            .send()
            .await
            .expect(200);
        assert!(reply.body == *data, "image {index} differs");
    }

    share
        .call(Method::PUT, "")
        .json(&json!({"envelope": "envelope-2", "imageCount": 1}))
        .send()
        .await
        .expect(204);
    let content = share
        .anonymous(Method::GET, "")
        .send()
        .await
        .expect(200)
        .json();
    assert_eq!(content, json!({"envelope": "envelope-2", "imageCount": 1}));
    let kept = share
        .anonymous(Method::GET, "/images/0")
        .send()
        .await
        .expect(200);
    assert!(kept.body == images[0]);
    for index in [1, 2] {
        share
            .anonymous(Method::GET, &format!("/images/{index}"))
            .send()
            .await
            .expect_error(404, "not_found");
    }
    share
        .call(Method::PUT, "/images/1")
        .bytes(vec![1])
        .send()
        .await
        .expect_error(400, "bad_request");

    share.call(Method::DELETE, "").send().await.expect(204);
    share
        .anonymous(Method::GET, "")
        .send()
        .await
        .expect_error(404, "not_found");
    share
        .anonymous(Method::GET, "/images/0")
        .send()
        .await
        .expect_error(404, "not_found");

    repo.delete().await.expect(204);
}

#[tokio::test]
async fn share_writes_need_the_right_credentials() {
    let service = Service::from_env();
    let repo = notes_repo(&service).await;

    let (_, reply) = Share::create(&service, &repo.with_token(WRONG_TOKEN), "envelope", 1).await;
    reply.expect_error(401, "unauthorized");

    let unknown_repo = NotesRepo::new(&service);
    let (_, reply) = Share::create(&service, &unknown_repo, "envelope", 1).await;
    reply.expect_error(404, "not_found");

    let (share, reply) = Share::create(&service, &repo, "envelope", 2).await;
    reply.expect(201);

    share
        .anonymous(Method::PUT, "")
        .bearer(WRONG_TOKEN)
        .json(&json!({"envelope": "tampered", "imageCount": 0}))
        .send()
        .await
        .expect_error(401, "unauthorized");
    share
        .anonymous(Method::PUT, "")
        .bearer(repo.token())
        .json(&json!({"envelope": "tampered", "imageCount": 0}))
        .send()
        .await
        .expect_error(401, "unauthorized");
    share
        .anonymous(Method::PUT, "/images/0")
        .bearer(WRONG_TOKEN)
        .bytes(vec![1, 2, 3])
        .send()
        .await
        .expect_error(401, "unauthorized");
    share
        .anonymous(Method::DELETE, "")
        .send()
        .await
        .expect_error(401, "unauthorized");
    share
        .anonymous(Method::DELETE, "")
        .bearer(WRONG_TOKEN)
        .send()
        .await
        .expect_error(401, "unauthorized");

    let content = share
        .anonymous(Method::GET, "")
        .send()
        .await
        .expect(200)
        .json();
    assert_eq!(content, json!({"envelope": "envelope", "imageCount": 2}));

    repo.delete().await.expect(204);
}

#[tokio::test]
async fn a_share_with_too_many_images_is_too_large() {
    let service = Service::from_env();
    let repo = notes_repo(&service).await;

    let (_, reply) = Share::create(&service, &repo, "envelope", 21).await;
    reply.expect_error(413, "too_large");

    let (_, reply) = Share::create(&service, &repo, "envelope", 20).await;
    reply.expect(201);

    repo.delete().await.expect(204);
}

#[tokio::test]
async fn share_reads_with_a_malformed_index_or_identifier() {
    let service = Service::from_env();
    let repo = notes_repo(&service).await;
    let (share, reply) = Share::create(&service, &repo, "envelope", 1).await;
    reply.expect(201);

    share
        .anonymous(Method::GET, "/images/first")
        .send()
        .await
        .expect_error(400, "bad_request");
    share
        .anonymous(Method::GET, "/images/5")
        .send()
        .await
        .expect_error(404, "not_found");
    service
        .request(Method::GET, "/v1/shares/not-a-share-id")
        .send()
        .await
        .expect_error(404, "not_found");

    repo.delete().await.expect(204);
}
