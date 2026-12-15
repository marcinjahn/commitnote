use serde::{Deserialize, Serialize};

use crate::error::CoreError;
use crate::secret::Secret;
use crate::shapes::{
    LoggedIn, PassphraseStrength, ProviderId, ProviderView, RepositoryListing, RepositoryView,
};

empty_shape!(ProvidersListParams, LoginLastRepositoryParams);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProvidersListResult {
    pub providers: Vec<ProviderView>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginLastRepositoryResult {
    pub repo_url: Option<String>,
    pub provider: Option<ProviderId>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginListRepositoriesParams {
    pub provider: ProviderId,
    pub access_token: Secret,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginListRepositoriesResult {
    pub repositories: Vec<RepositoryListing>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginInspectRepositoryParams {
    pub provider: ProviderId,
    pub access_token: Secret,
    pub repository_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum LoginInspectRepositoryResult {
    NotesRepo {
        repository: RepositoryView,
    },
    Uninitialized {
        repository: RepositoryView,
        set_up_description: String,
    },
    Unusable {
        repository: RepositoryView,
        error: CoreError,
        can_check_again: bool,
        foreign_hint: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PassphraseParams {
    pub passphrase: Secret,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginCreateNotesRepoParams {
    pub provider: ProviderId,
    pub passphrase: Secret,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum LoginCreateNotesRepoResult {
    LoggedIn { notes_repo_id: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginOpenNotesRepoParams {
    pub provider: ProviderId,
    pub notes_repo_id: String,
    pub passphrase: Secret,
}

pub type LoginOpenNotesRepoResult = LoggedIn;

pub type LoginUnlockParams = PassphraseParams;
pub type LoginInitializeParams = PassphraseParams;
pub type LoginUnlockResult = LoggedIn;
pub type LoginInitializeResult = LoggedIn;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PassphraseStrengthParams {
    pub passphrase: Secret,
    pub repository_label: String,
}

pub type PassphraseStrengthResult = PassphraseStrength;

command!(
    ProvidersList,
    "providers.list",
    ProvidersListParams,
    ProvidersListResult
);
command!(
    LoginLastRepository,
    "login.lastRepository",
    LoginLastRepositoryParams,
    LoginLastRepositoryResult
);
command!(
    LoginListRepositories,
    "login.listRepositories",
    LoginListRepositoriesParams,
    LoginListRepositoriesResult
);
command!(
    LoginInspectRepository,
    "login.inspectRepository",
    LoginInspectRepositoryParams,
    LoginInspectRepositoryResult
);
command!(
    LoginUnlock,
    "login.unlock",
    LoginUnlockParams,
    LoginUnlockResult
);
command!(
    LoginInitialize,
    "login.initialize",
    LoginInitializeParams,
    LoginInitializeResult
);
command!(
    LoginCreateNotesRepo,
    "login.createNotesRepo",
    LoginCreateNotesRepoParams,
    LoginCreateNotesRepoResult
);
command!(
    LoginOpenNotesRepo,
    "login.openNotesRepo",
    LoginOpenNotesRepoParams,
    LoginOpenNotesRepoResult
);
command!(
    PassphraseStrengthCheck,
    "passphrase.strength",
    PassphraseStrengthParams,
    PassphraseStrengthResult
);
