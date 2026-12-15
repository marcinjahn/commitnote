use serde::{Deserialize, Serialize};

use crate::error::CoreError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ColorTag {
    Red,
    Orange,
    Yellow,
    Green,
    Blue,
    Purple,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProviderId {
    Github,
    Gitlab,
    Native,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum TreeNode {
    Folder {
        name: String,
        path: Vec<String>,
        note_count: u32,
        children: Vec<TreeNode>,
    },
    Note {
        name: String,
        path: Vec<String>,
        color_tag: Option<ColorTag>,
        shared: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum OpenNote {
    Loading {
        path: Vec<String>,
    },
    Loaded {
        path: Vec<String>,
        content: String,
        conflict: Option<OpenNoteConflict>,
        color_tag: Option<ColorTag>,
        shared: bool,
    },
    Missing {
        path: Vec<String>,
        message: String,
    },
    Trashed {
        path: Vec<String>,
        message: String,
    },
    Failed {
        path: Vec<String>,
        message: String,
        error: CoreError,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenNoteConflict {
    pub other_device: Option<String>,
    pub heading: String,
    pub text: String,
    pub keep_this_label: String,
    pub keep_other_label: String,
    pub edit_merged_label: String,
    pub edit_hint: String,
    pub merged: String,
    pub editing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryView {
    pub label: String,
    pub url: String,
    pub private: bool,
    pub public_warning: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryListing {
    pub url: String,
    pub label: String,
    pub private: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderView {
    pub id: ProviderId,
    pub name: String,
    pub capabilities: ProviderCapabilities,
    pub login_method: LoginMethodView,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AtomicCommits {
    Native,
    AfterSetup,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharingCapability {
    pub max_images: u32,
    pub needs_extra_token_permissions: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "by", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum DataDeletion {
    App,
    User {
        share_noun: String,
        repository_delete_hint: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCapabilities {
    pub atomic_commits: AtomicCommits,
    pub history_removal: bool,
    pub blob_pre_upload: bool,
    pub observed_rate_limit: bool,
    pub sharing: SharingCapability,
    pub repository_link: bool,
    pub data_deletion: DataDeletion,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum LoginMethodView {
    AccessTokenAndRepository {
        access_token_hint: String,
        access_token_creation_url: String,
        repository_creation_url: String,
    },
    NotesRepoId,
}

/// The hint and URLs of the token-and-repository login flow.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AccessTokenLogin<'a> {
    pub access_token_hint: &'a str,
    pub access_token_creation_url: &'a str,
    pub repository_creation_url: &'a str,
}

impl ProviderView {
    /// The token-based login details, or `None` for a provider that signs in differently.
    pub fn access_token_login(&self) -> Option<AccessTokenLogin<'_>> {
        match &self.login_method {
            LoginMethodView::AccessTokenAndRepository {
                access_token_hint,
                access_token_creation_url,
                repository_creation_url,
            } => Some(AccessTokenLogin {
                access_token_hint,
                access_token_creation_url,
                repository_creation_url,
            }),
            LoginMethodView::NotesRepoId => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LoggedIn {
    LoggedIn,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum LogoutOutcome {
    LoggedOut,
    Unsaved { count: u32, message: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PassphraseStrength {
    pub score: u8,
    pub label: String,
    pub filled_segments: u8,
    pub weak: bool,
    pub warning: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LoadingStep {
    ListingRepositories,
    CheckingRepository,
    DerivingKeys,
    Initializing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OutOfSyncReason {
    Pending,
    Failed,
    Conflict,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind")]
pub enum SyncState {
    #[serde(rename = "synced")]
    Synced,
    #[serde(rename = "syncing")]
    Syncing,
    #[serde(rename = "out-of-sync")]
    OutOfSync { reason: OutOfSyncReason },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatusMenuItem {
    pub id: String,
    pub label: String,
    pub path: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TagOptionView {
    pub tag: ColorTag,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteTextEdit {
    pub from: u32,
    pub to: u32,
    pub insert: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NoticeTone {
    Info,
    Warning,
    Error,
    Success,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum NoticeAction {
    OpenNote { label: String, path: Vec<String> },
    Undo { label: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionEndReason {
    LoggedOut,
    DataDeleted,
    RemovedFromDevice,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TrashItemKind {
    Note,
    Folder,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashItemView {
    pub kind: TrashItemKind,
    pub name: String,
    pub sub_path: Vec<String>,
    pub children: Vec<TrashItemView>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashEntryView {
    pub id: String,
    pub kind: TrashItemKind,
    pub name: String,
    pub original_folder: String,
    pub days_left: String,
    pub color_tag: Option<ColorTag>,
    pub children: Vec<TrashItemView>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashConfirmationText {
    pub title: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LastViewState {
    pub note: Option<Vec<String>>,
    pub folders: Vec<Vec<String>>,
}
