use serde::{Deserialize, Serialize};

use crate::error::CoreError;
use crate::shapes::LogoutOutcome;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionResumeParams {
    pub from_cache: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SessionResumeResult {
    None,
    Resumed,
    Failed { error: CoreError, can_retry: bool },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionLogoutParams {
    pub anyway: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionLogoutResult {
    pub outcome: LogoutOutcome,
}

empty_shape!(
    SessionNotesRepoIdParams,
    SessionRemoveLocalDataParams,
    SessionRemoveLocalDataResult,
);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionNotesRepoIdResult {
    pub notes_repo_id: Option<String>,
}

command!(
    SessionResume,
    "session.resume",
    SessionResumeParams,
    SessionResumeResult
);
command!(
    SessionLogout,
    "session.logout",
    SessionLogoutParams,
    SessionLogoutResult
);
command!(
    SessionNotesRepoId,
    "session.notesRepoId",
    SessionNotesRepoIdParams,
    SessionNotesRepoIdResult
);
command!(
    SessionRemoveLocalData,
    "session.removeLocalData",
    SessionRemoveLocalDataParams,
    SessionRemoveLocalDataResult
);
