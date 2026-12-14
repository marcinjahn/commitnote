//! Wall-clock timings of the operations that matter most on the free plan, plus the rows written
//! by each save shape. Wall time on the machine running the server is not CPU time; local
//! `workerd` neither enforces nor reports per-request CPU, so these numbers only show which
//! requests are heavy. Run with `-- --ignored --nocapture` against a local server with a cap of at
//! least 100,000,000 bytes. It uploads 5 MB blobs, so never point it at a deployment.

use std::future::Future;
use std::time::{Duration, Instant};

use serde_json::json;
use storage_tests::client::{
    Method, NotesRepo, Reply, Service, blob_sha, cap_bytes, delete, put, put_text, verifier_of,
};

const REPEATS: usize = 5;
const FILE_COUNT: usize = 1000;
const MINIMUM_CAP_BYTES: u64 = 100_000_000;
const BLOB_BYTES: usize = 5_000_000;
const NEW_TOKEN: &str = "the-token-after-the-passphrase-change";

async fn timed<T>(work: impl Future<Output = T>) -> (T, Duration) {
    let start = Instant::now();
    let value = work.await;
    (value, start.elapsed())
}

fn millis(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.0
}

fn report(label: &str, mut samples: Vec<Duration>) {
    samples.sort();
    let median = samples[samples.len() / 2];
    println!(
        "{label}: median {:.1} ms, min {:.1} ms, max {:.1} ms over {} runs",
        millis(median),
        millis(samples[0]),
        millis(samples[samples.len() - 1]),
        samples.len()
    );
}

fn rows(reply: &Reply) -> u64 {
    reply
        .rows_written()
        .unwrap_or_else(|| panic!("the server does not report rows written: {reply:?}"))
}

fn file_name(index: usize) -> String {
    format!("folder-{}/note-{index:04}.md", index % 20)
}

/// Plausible encrypted note content of `len` bytes that differs per `index` and `round`.
fn note_text(index: usize, round: &str, len: usize) -> String {
    let mut text = format!("{round}-{index}-");
    while text.len() < len {
        text.push_str("0123456789abcdef");
    }
    text.truncate(len);
    text
}

async fn open_notes_repo(repo: &NotesRepo) -> (usize, usize) {
    let head = repo.head().await;
    let (entries, pages) = repo.tree(&head, 1000).await;
    (entries.len(), pages)
}

#[tokio::test]
#[ignore = "timing probe, run on demand"]
async fn measurements() {
    assert!(
        cap_bytes() >= MINIMUM_CAP_BYTES,
        "the probe needs STORAGE_SERVICE_CAP_BYTES of at least {MINIMUM_CAP_BYTES}"
    );
    let service = Service::from_env();

    one_note_save(&service).await;
    blob_upload(&service).await;
    let repo = thousand_file_repo(&service).await;
    passphrase_change(&repo).await;
    rows_written_per_save(&service).await;
}

async fn one_note_save(service: &Service) {
    let repo = NotesRepo::new(service);
    let (head, create_time) = timed(repo.create(&[("first.md", "first note")])).await;
    let create_rows = rows(&head);
    let mut head = head.expect_head(201);
    println!(
        "create with one note (new object, includes table creation): {:.1} ms, {create_rows} rows written",
        millis(create_time)
    );

    let mut samples = Vec::new();
    for index in 0..REPEATS {
        let text = note_text(index, "save", 2000);
        let (reply, elapsed) =
            timed(repo.commit(&head, vec![put_text(&format!("note-{index}.md"), &text)])).await;
        head = reply.expect_head(200);
        samples.push(elapsed);
    }
    report("one-note save (2 KB note)", samples);
}

async fn blob_upload(service: &Service) {
    let repo = NotesRepo::new(service);
    repo.create_ok(&[("first.md", "first note")]).await;
    let mut samples = Vec::new();
    for index in 0..3 {
        let mut data = vec![b'z'; BLOB_BYTES];
        data[..8].copy_from_slice(&u64::try_from(index).expect("a small index").to_le_bytes());
        let sha = blob_sha(&data);
        let (reply, elapsed) = timed(repo.put_blob(&sha, data)).await;
        reply.expect(204);
        samples.push(elapsed);
    }
    report("5 MB blob upload", samples);
}

async fn thousand_file_repo(service: &Service) -> NotesRepo {
    let repo = NotesRepo::new(service);
    let texts: Vec<(String, String)> = (0..FILE_COUNT)
        .map(|index| (file_name(index), note_text(index, "original", 400)))
        .collect();
    let files: Vec<(&str, &str)> = texts
        .iter()
        .map(|(path, text)| (path.as_str(), text.as_str()))
        .collect();
    let (reply, elapsed) = timed(repo.create(&files)).await;
    let created_rows = rows(&reply);
    reply.expect_head(201);
    println!(
        "create with {FILE_COUNT} files in one request: {:.1} ms, {created_rows} rows written",
        millis(elapsed)
    );

    let mut samples = Vec::new();
    let mut shape = (0, 0);
    for _ in 0..REPEATS {
        let (opened, elapsed) = timed(open_notes_repo(&repo)).await;
        shape = opened;
        samples.push(elapsed);
    }
    assert_eq!(shape.0, FILE_COUNT);
    report(
        &format!(
            "open a {FILE_COUNT}-file notes repo (head + {} tree page)",
            shape.1
        ),
        samples,
    );
    repo
}

async fn passphrase_change(repo: &NotesRepo) {
    let start = Instant::now();
    let head = repo.head().await;
    let mut changes = Vec::with_capacity(FILE_COUNT);
    let (_, uploads) = timed(async {
        for index in 0..FILE_COUNT {
            let data = note_text(index, "rekeyed", 400).into_bytes();
            let sha = blob_sha(&data);
            repo.put_blob(&sha, data).await.expect(204);
            changes.push(put(&file_name(index), &sha));
        }
    })
    .await;
    let (reply, commit) = timed(
        repo.call(Method::POST, "/commits")
            .json(&json!({
                "parent": head,
                "message": "change passphrase",
                "changes": changes,
                "publicParameters": "new-parameters",
                "verifier": verifier_of(NEW_TOKEN),
            }))
            .send(),
    )
    .await;
    let commit_rows = rows(&reply);
    reply.expect_head(200);
    println!(
        "{FILE_COUNT}-file passphrase change: {:.1} ms in total; {FILE_COUNT} sequential blob uploads {:.1} ms \
         ({:.2} ms each), then one commit of {FILE_COUNT} puts {:.1} ms ({commit_rows} rows written)",
        millis(start.elapsed()),
        millis(uploads),
        millis(uploads) / FILE_COUNT as f64,
        millis(commit)
    );
}

async fn rows_written_per_save(service: &Service) {
    let repo = NotesRepo::new(service);
    let created = repo.create(&[("first.md", "first note")]).await;
    println!(
        "rows written, create with one note (new object): {}",
        rows(&created)
    );
    let head = created.expect_head(201);

    let save = repo
        .commit(&head, vec![put_text("second.md", "a second note")])
        .await;
    println!("rows written, one-note save: {}", rows(&save));
    let head = save.expect_head(200);

    let renamed = repo
        .commit(
            &head,
            vec![
                delete("second.md"),
                put("renamed.md", &blob_sha(b"a second note")),
            ],
        )
        .await;
    println!(
        "rows written, rename (delete + put of an existing blob): {}",
        rows(&renamed)
    );
    let head = renamed.expect_head(200);

    let image = vec![7u8; 100_000];
    let sha = blob_sha(&image);
    let upload = repo.put_blob(&sha, image).await.expect(204);
    let attach = repo.commit(&head, vec![put("image.bin", &sha)]).await;
    println!(
        "rows written, image save: {} for the blob upload + {} for the commit",
        rows(&upload),
        rows(&attach)
    );
    attach.expect_head(200);
}
