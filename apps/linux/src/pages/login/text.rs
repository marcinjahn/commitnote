use commitnote_core_api::shapes::{LoginMethodView, ProviderId, ProviderView};

use crate::model::TokenError;

pub const BLANK_TOKEN_MESSAGE: &str = "Enter the access token.";
pub const LISTING_MESSAGE: &str = "Loading repositories…";
pub const CHECKING_MESSAGE: &str = "Checking repository…";
pub const NEW_REPOSITORY_NOTE: &str = "No notes repo yet? Create an empty private repository first, then give the token access to it.";
pub const NEW_REPOSITORY_PHRASE: &str = "Create an empty private repository";
pub const FOREIGN_HINT_PHRASE: &str = "create an empty private repository";
pub const CREATING_NOTES_REPO_MESSAGE: &str = "Setting up…";
pub const OPENING_NOTES_REPO_MESSAGE: &str = "Unlocking…";

const FORGE_PROVIDER_LABEL: &str = "Git host";
const STORAGE_PROVIDER_LABEL: &str = "Storage";
const FORGE_TAGLINE: &str = "Encrypted markdown notes in your own git repository.";
const NOTES_REPO_TAGLINE: &str = "Encrypted markdown notes that only you can read.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotesRepoMode {
    Create,
    Open,
}

impl NotesRepoMode {
    pub fn name(self) -> &'static str {
        match self {
            Self::Create => "create",
            Self::Open => "open",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "create" => Some(Self::Create),
            "open" => Some(Self::Open),
            _ => None,
        }
    }

    /// Someone who logged in with this provider before most likely opens their notes repo again.
    pub fn default_for(provider: &str, last_provider: Option<&str>) -> Self {
        if last_provider == Some(provider) {
            Self::Open
        } else {
            Self::Create
        }
    }

    pub fn toggle_label(self) -> &'static str {
        match self {
            Self::Create => "Create a notes repo",
            Self::Open => "Open a notes repo",
        }
    }

    pub fn button_label(self) -> &'static str {
        match self {
            Self::Create => "Create notes repo",
            Self::Open => "Open notes repo",
        }
    }

    pub fn progress_fallback(self) -> &'static str {
        match self {
            Self::Create => CREATING_NOTES_REPO_MESSAGE,
            Self::Open => OPENING_NOTES_REPO_MESSAGE,
        }
    }
}

pub fn uses_notes_repo_id(provider: &ProviderView) -> bool {
    matches!(provider.login_method, LoginMethodView::NotesRepoId)
}

pub fn provider_group_label(providers: &[ProviderView]) -> &'static str {
    if providers.iter().any(uses_notes_repo_id) {
        STORAGE_PROVIDER_LABEL
    } else {
        FORGE_PROVIDER_LABEL
    }
}

pub fn tagline(provider: Option<&ProviderView>) -> &'static str {
    if provider.is_some_and(uses_notes_repo_id) {
        NOTES_REPO_TAGLINE
    } else {
        FORGE_TAGLINE
    }
}

pub fn provider_id(provider: ProviderId) -> &'static str {
    match provider {
        ProviderId::Github => "github",
        ProviderId::Gitlab => "gitlab",
        ProviderId::Native => "native",
    }
}

pub fn token_link_text(provider_name: &str) -> String {
    format!(
        "Create a token on {provider_name} with these settings filled in, then choose the repository there."
    )
}

pub fn token_error_text(error: &TokenError, provider_name: &str) -> String {
    match error {
        TokenError::NoRepositories => format!(
            "This access token has no access to any repository. Edit it on {provider_name} and add your notes repository."
        ),
        TokenError::Message(message) => message.clone(),
    }
}

pub fn is_blank(token: &str) -> bool {
    token.trim().is_empty()
}

pub fn visibility_label(private: bool) -> &'static str {
    if private { "Private" } else { "Public" }
}

pub fn progress_message(message: Option<String>, fallback: &str) -> String {
    message
        .filter(|message| !message.is_empty())
        .unwrap_or_else(|| fallback.to_owned())
}

pub fn preferred_provider_index(ids: &[&str], candidates: [Option<&str>; 2]) -> Option<usize> {
    candidates
        .into_iter()
        .flatten()
        .find_map(|wanted| ids.iter().position(|id| *id == wanted))
}

pub fn draft_token<'a>(
    draft_provider: Option<&str>,
    draft_token: Option<&'a str>,
    provider: &str,
) -> &'a str {
    match (draft_provider, draft_token) {
        (Some(draft_provider), Some(token)) if draft_provider == provider => token,
        _ => "",
    }
}

pub fn linked_markup(text: &str, phrase: &str, url: &str) -> String {
    let span = if phrase.is_empty() || url.is_empty() {
        None
    } else {
        text.find(phrase).map(|start| (start, start + phrase.len()))
    };
    match span {
        Some((start, end)) => format!(
            "{}<a href=\"{}\">{}</a>{}",
            escape(&text[..start]),
            escape(url),
            escape(phrase),
            escape(&text[end..]),
        ),
        None => escape(text),
    }
}

fn escape(text: &str) -> String {
    text.chars()
        .fold(String::with_capacity(text.len()), |mut out, c| {
            match c {
                '&' => out.push_str("&amp;"),
                '<' => out.push_str("&lt;"),
                '>' => out.push_str("&gt;"),
                '"' => out.push_str("&quot;"),
                '\'' => out.push_str("&apos;"),
                c => out.push(c),
            }
            out
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use commitnote_core_api::shapes::{
        AtomicCommits, DataDeletion, ProviderCapabilities, SharingCapability,
    };

    const URL: &str = "https://github.com/new";

    #[test]
    fn links_the_exact_phrase_and_keeps_the_rest_as_text() {
        let markup = linked_markup(NEW_REPOSITORY_NOTE, NEW_REPOSITORY_PHRASE, URL);
        assert_eq!(
            markup,
            "No notes repo yet? <a href=\"https://github.com/new\">Create an empty private repository</a> first, then give the token access to it."
        );
    }

    #[test]
    fn links_only_the_first_occurrence() {
        let markup = linked_markup("make it, then make it again", "make it", URL);
        assert_eq!(
            markup,
            "<a href=\"https://github.com/new\">make it</a>, then make it again"
        );
    }

    #[test]
    fn escapes_markup_characters_in_text_phrase_and_url() {
        let markup = linked_markup(
            "Use <b> & \"quotes\": go there",
            "go there",
            "https://example.com/?a=1&b=<2>",
        );
        assert_eq!(
            markup,
            "Use &lt;b&gt; &amp; &quot;quotes&quot;: <a href=\"https://example.com/?a=1&amp;b=&lt;2&gt;\">go there</a>"
        );
    }

    #[test]
    fn escapes_markup_characters_inside_the_linked_phrase() {
        let markup = linked_markup("see a<b & c now", "a<b & c", URL);
        assert_eq!(
            markup,
            "see <a href=\"https://github.com/new\">a&lt;b &amp; c</a> now"
        );
    }

    #[test]
    fn a_missing_phrase_falls_back_to_plain_escaped_text() {
        let markup = linked_markup("Nothing <to> link & more", "create an empty", URL);
        assert_eq!(markup, "Nothing &lt;to&gt; link &amp; more");
    }

    #[test]
    fn the_phrase_match_is_case_sensitive() {
        let markup = linked_markup(NEW_REPOSITORY_NOTE, FOREIGN_HINT_PHRASE, URL);
        assert!(!markup.contains("<a "));
    }

    #[test]
    fn an_empty_phrase_or_url_gives_plain_text() {
        assert_eq!(linked_markup("a & b", "", URL), "a &amp; b");
        assert_eq!(linked_markup("a & b", "a", ""), "a &amp; b");
    }

    #[test]
    fn the_whole_text_can_be_the_link() {
        let text = token_link_text("Git<Lab>");
        assert_eq!(
            linked_markup(&text, &text, URL),
            "<a href=\"https://github.com/new\">Create a token on Git&lt;Lab&gt; with these settings filled in, then choose the repository there.</a>"
        );
    }

    #[test]
    fn no_repositories_names_the_provider() {
        assert_eq!(
            token_error_text(&TokenError::NoRepositories, "GitLab"),
            "This access token has no access to any repository. Edit it on GitLab and add your notes repository."
        );
    }

    #[test]
    fn core_messages_are_shown_verbatim() {
        let error = TokenError::Message("  The token <was> rejected & expired.  ".to_owned());
        assert_eq!(
            token_error_text(&error, "GitHub"),
            "  The token <was> rejected & expired.  "
        );
    }

    #[test]
    fn blank_tokens_are_detected() {
        assert!(is_blank(""));
        assert!(is_blank(" \t "));
        assert!(!is_blank(" ghp_x "));
    }

    #[test]
    fn progress_falls_back_when_there_is_no_message() {
        assert_eq!(progress_message(None, LISTING_MESSAGE), LISTING_MESSAGE);
        assert_eq!(
            progress_message(Some(String::new()), CHECKING_MESSAGE),
            CHECKING_MESSAGE
        );
        assert_eq!(
            progress_message(Some("Reading".to_owned()), CHECKING_MESSAGE),
            "Reading"
        );
    }

    #[test]
    fn provider_preference_follows_the_candidate_order() {
        let ids = ["github", "gitlab"];
        assert_eq!(
            preferred_provider_index(&ids, [Some("gitlab"), Some("github")]),
            Some(1)
        );
        assert_eq!(
            preferred_provider_index(&ids, [None, Some("gitlab")]),
            Some(1)
        );
        assert_eq!(
            preferred_provider_index(&ids, [Some("bitbucket"), Some("gitlab")]),
            Some(1)
        );
        assert_eq!(preferred_provider_index(&ids, [None, None]), None);
        assert_eq!(preferred_provider_index(&[], [Some("github"), None]), None);
    }

    #[test]
    fn the_draft_token_applies_only_to_its_own_provider() {
        assert_eq!(draft_token(Some("github"), Some("t"), "github"), "t");
        assert_eq!(draft_token(Some("github"), Some("t"), "gitlab"), "");
        assert_eq!(draft_token(Some("github"), None, "github"), "");
        assert_eq!(draft_token(None, Some("t"), "github"), "");
    }

    #[test]
    fn provider_ids_match_the_model() {
        assert_eq!(provider_id(ProviderId::Github), "github");
        assert_eq!(provider_id(ProviderId::Gitlab), "gitlab");
        assert_eq!(provider_id(ProviderId::Native), "native");
    }

    fn provider(id: ProviderId, login_method: LoginMethodView) -> ProviderView {
        ProviderView {
            id,
            name: provider_id(id).to_owned(),
            capabilities: ProviderCapabilities {
                atomic_commits: AtomicCommits::Native,
                history_removal: false,
                blob_pre_upload: false,
                observed_rate_limit: false,
                sharing: SharingCapability {
                    max_images: 0,
                    needs_extra_token_permissions: false,
                },
                repository_link: false,
                data_deletion: DataDeletion::App,
            },
            login_method,
        }
    }

    fn forge(id: ProviderId) -> ProviderView {
        provider(
            id,
            LoginMethodView::AccessTokenAndRepository {
                access_token_hint: String::new(),
                access_token_creation_url: String::new(),
                repository_creation_url: String::new(),
            },
        )
    }

    fn native() -> ProviderView {
        provider(ProviderId::Native, LoginMethodView::NotesRepoId)
    }

    #[test]
    fn the_provider_group_says_storage_when_a_notes_repo_provider_is_listed() {
        assert_eq!(
            provider_group_label(&[native(), forge(ProviderId::Github)]),
            "Storage"
        );
        assert_eq!(provider_group_label(&[native()]), "Storage");
    }

    #[test]
    fn the_provider_group_says_git_host_for_forges_only() {
        assert_eq!(
            provider_group_label(&[forge(ProviderId::Github), forge(ProviderId::Gitlab)]),
            "Git host"
        );
        assert_eq!(provider_group_label(&[]), "Git host");
    }

    #[test]
    fn the_tagline_follows_the_selected_providers_login_method() {
        assert_eq!(
            tagline(Some(&native())),
            "Encrypted markdown notes that only you can read."
        );
        assert_eq!(
            tagline(Some(&forge(ProviderId::Github))),
            "Encrypted markdown notes in your own git repository."
        );
        assert_eq!(
            tagline(None),
            "Encrypted markdown notes in your own git repository."
        );
    }

    #[test]
    fn a_notes_repo_is_opened_by_default_only_for_the_last_used_provider() {
        assert_eq!(
            NotesRepoMode::default_for("native", Some("native")),
            NotesRepoMode::Open
        );
        assert_eq!(
            NotesRepoMode::default_for("native", Some("github")),
            NotesRepoMode::Create
        );
        assert_eq!(
            NotesRepoMode::default_for("native", None),
            NotesRepoMode::Create
        );
    }

    #[test]
    fn notes_repo_modes_round_trip_through_their_names() {
        for mode in [NotesRepoMode::Create, NotesRepoMode::Open] {
            assert_eq!(NotesRepoMode::from_name(mode.name()), Some(mode));
        }
        assert_eq!(NotesRepoMode::from_name("other"), None);
    }

    #[test]
    fn notes_repo_modes_are_labelled_for_the_choice_and_the_button() {
        assert_eq!(NotesRepoMode::Create.toggle_label(), "Create a notes repo");
        assert_eq!(NotesRepoMode::Open.toggle_label(), "Open a notes repo");
        assert_eq!(NotesRepoMode::Create.button_label(), "Create notes repo");
        assert_eq!(NotesRepoMode::Open.button_label(), "Open notes repo");
    }

    #[test]
    fn visibility_labels() {
        assert_eq!(visibility_label(true), "Private");
        assert_eq!(visibility_label(false), "Public");
    }
}
