//! HTTP-level tests of the rows written by requests. They read the `Commitnote-Rows-Written`
//! header, so they run only against a server started with `REPORT_ROWS_WRITTEN=true`.

use serde_json::json;
use storage_tests::client::{
    Method, NotesRepo, ROWS_WRITTEN_HEADER, Service, Share, blob_sha, put_text,
};

#[tokio::test]
async fn requests_to_an_unknown_notes_repo_write_nothing() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);

    let public_parameters = repo
        .anonymous(Method::GET, "/public-parameters")
        .send()
        .await
        .expect_error(404, "not_found");
    assert_eq!(public_parameters.rows_written(), Some(0));
    let head = repo
        .call(Method::GET, "/head")
        .send()
        .await
        .expect_error(404, "not_found");
    assert_eq!(head.rows_written(), Some(0));
    let rejected_create = repo
        .anonymous(Method::POST, "")
        .json(&json!({"publicParameters": "initial-parameters"}))
        .send()
        .await
        .expect_error(400, "bad_request");
    assert_eq!(rejected_create.rows_written(), Some(0));

    let again = repo
        .anonymous(Method::GET, "/public-parameters")
        .send()
        .await
        .expect_error(404, "not_found");
    assert_eq!(again.rows_written(), Some(0));
}

#[tokio::test]
async fn creating_a_notes_repo_writes_at_most_fifteen_rows() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);

    let reply = repo.create(&[("a.md", "first")]).await.expect(201);

    let rows = reply
        .rows_written()
        .unwrap_or_else(|| panic!("no {ROWS_WRITTEN_HEADER} header in {reply:?}"));
    assert!((1..=15).contains(&rows), "a create wrote {rows} rows");
}

#[tokio::test]
async fn a_one_note_save_writes_at_most_five_rows() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    let head = repo.create_ok(&[("a.md", "first")]).await;

    let reply = repo
        .commit(&head, vec![put_text("b.md", "a new note")])
        .await
        .expect(200);

    let rows = reply
        .rows_written()
        .unwrap_or_else(|| panic!("no {ROWS_WRITTEN_HEADER} header in {reply:?}"));
    assert!((1..=5).contains(&rows), "a one-note save wrote {rows} rows");
}

#[tokio::test]
async fn creating_a_share_for_an_unknown_notes_repo_writes_nothing() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);

    let (_, reply) = Share::create(&service, &repo, "envelope", 1).await;

    let reply = reply.expect_error(404, "not_found");
    assert_eq!(reply.rows_written(), Some(0));
}

#[tokio::test]
async fn requests_for_a_deleted_notes_repo_write_nothing() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    let head = repo.create_ok(&[("a.md", "text")]).await;

    let deleted = repo.delete().await.expect(204);
    assert_eq!(deleted.rows_written(), Some(0));

    let replies = [
        repo.anonymous(Method::GET, "/public-parameters")
            .send()
            .await,
        repo.call(Method::GET, "/head").send().await,
        repo.put_blob(&blob_sha(b"text"), b"text".to_vec()).await,
        repo.commit(&head, vec![put_text("b.md", "more")]).await,
        repo.delete().await,
    ];
    for reply in replies {
        let reply = reply.expect_error(404, "not_found");
        assert_eq!(reply.rows_written(), Some(0), "reply {reply:?}");
    }
}

#[tokio::test]
async fn reading_a_deleted_share_writes_nothing() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    repo.create_ok(&[("a.md", "text")]).await;
    let (share, reply) = Share::create(&service, &repo, "envelope", 1).await;
    reply.expect(201);
    share.call(Method::DELETE, "").send().await.expect(204);

    let reply = share
        .anonymous(Method::GET, "")
        .send()
        .await
        .expect_error(404, "not_found");

    assert_eq!(reply.rows_written(), Some(0));
}
