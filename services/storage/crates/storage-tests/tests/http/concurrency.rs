use storage_tests::client::{
    Method, NotesRepo, Reply, Service, create_body, put_text, random_string, verifier_of,
};

const ATTEMPTS: usize = 10;

fn token() -> String {
    random_string(b"0123456789abcdef", 32)
}

#[tokio::test(flavor = "multi_thread")]
async fn concurrent_creates_of_one_id_have_exactly_one_winner() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    let tokens: Vec<String> = (0..ATTEMPTS).map(|_| token()).collect();

    let attempts: Vec<_> = tokens
        .iter()
        .map(|token| {
            let repo = repo.clone();
            let body = create_body(&verifier_of(token), "parameters", &[("a.md", "text")]);
            tokio::spawn(async move { repo.anonymous(Method::POST, "").json(&body).send().await })
        })
        .collect();
    let mut replies = Vec::new();
    for attempt in attempts {
        replies.push(attempt.await.expect("the request task finishes"));
    }

    let created: Vec<usize> = (0..ATTEMPTS)
        .filter(|&index| replies[index].status == 201)
        .collect();
    assert_eq!(created.len(), 1, "replies {replies:?}");
    let winner = created[0];
    for (index, reply) in replies.into_iter().enumerate() {
        if index != winner {
            reply.expect_stale();
        }
    }

    for (index, token) in tokens.iter().enumerate() {
        let reply = repo
            .anonymous(Method::GET, "/head")
            .bearer(token)
            .send()
            .await;
        reply.expect(if index == winner { 200 } else { 401 });
    }

    repo.with_token(&tokens[winner]).delete().await.expect(204);
}

#[tokio::test(flavor = "multi_thread")]
async fn concurrent_commits_on_one_parent_have_exactly_one_winner() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    let parent = repo.create_ok(&[("a.md", "text")]).await;

    let attempts: Vec<_> = (0..ATTEMPTS)
        .map(|index| {
            let repo = repo.clone();
            let parent = parent.clone();
            tokio::spawn(async move {
                let path = format!("note-{index}.md");
                repo.commit(&parent, vec![put_text(&path, &format!("text {index}"))])
                    .await
            })
        })
        .collect();
    let mut replies: Vec<Reply> = Vec::new();
    for attempt in attempts {
        replies.push(attempt.await.expect("the request task finishes"));
    }

    let winners: Vec<usize> = (0..ATTEMPTS)
        .filter(|&index| replies[index].status == 200)
        .collect();
    assert_eq!(winners.len(), 1, "replies {replies:?}");
    let winner = winners[0];
    let mut winning_head = String::new();
    for (index, reply) in replies.into_iter().enumerate() {
        if index == winner {
            winning_head = reply.expect_head(200);
        } else {
            reply.expect_stale();
        }
    }

    assert_eq!(repo.head().await, winning_head);
    let (entries, _) = repo.tree(&winning_head, 100).await;
    let paths: Vec<&str> = entries.iter().map(|(path, _)| path.as_str()).collect();
    let winning_path = format!("note-{winner}.md");
    assert_eq!(paths, ["a.md", winning_path.as_str()]);
    repo.delete().await.expect(204);
}

#[tokio::test]
async fn a_replayed_create_is_stale_and_keeps_the_original_content() {
    let service = Service::from_env();
    let repo = NotesRepo::new(&service);
    let head = repo.create_ok(&[("a.md", "original")]).await;

    repo.create(&[("a.md", "replacement")]).await.expect_stale();

    assert_eq!(repo.head().await, head);
    assert_eq!(
        repo.file_text(&head, "a.md").await.as_deref(),
        Some("original")
    );
    assert_eq!(repo.public_parameters().await, "initial-parameters");
    repo.delete().await.expect(204);
}
