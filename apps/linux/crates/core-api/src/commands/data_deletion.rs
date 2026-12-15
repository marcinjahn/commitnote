use serde::{Deserialize, Serialize};

use crate::secret::Secret;

empty_shape!(
    DataDeletionFormParams,
    DataDeletionContinueParams,
    DataDeletionCancelParams,
    DataDeletionCancelResult,
);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataDeletionConfirmationCopy {
    pub title: String,
    pub body: Vec<String>,
    pub warning: String,
    pub export_label: String,
    pub passphrase_prompt: String,
    pub passphrase_label: String,
    pub cancel_label: String,
    pub confirm_label: String,
    pub working_label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataDeletionMessageCopy {
    pub title: String,
    pub body: Vec<String>,
    pub close_label: String,
    pub log_out_label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DataDeletionFormView {
    ByApp { copy: DataDeletionConfirmationCopy },
    ByUser { copy: DataDeletionMessageCopy },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataDeletionFormResult {
    pub form: DataDeletionFormView,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataDeletionStartParams {
    pub passphrase: Secret,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DataDeletionOutcome {
    Deleted,
    Failed {
        message: String,
        clear_passphrase: bool,
    },
    Retry {
        message: String,
        retry_label: String,
        cancel_label: String,
    },
    ConfirmAnyway {
        message: String,
        confirm_label: String,
        cancel_label: String,
    },
    Stopped,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataDeletionOutcomeResult {
    pub outcome: DataDeletionOutcome,
}

pub type DataDeletionStartResult = DataDeletionOutcomeResult;
pub type DataDeletionContinueResult = DataDeletionOutcomeResult;

command!(
    DataDeletionForm,
    "dataDeletion.form",
    DataDeletionFormParams,
    DataDeletionFormResult
);
command!(
    DataDeletionStart,
    "dataDeletion.start",
    DataDeletionStartParams,
    DataDeletionStartResult
);
command!(
    DataDeletionContinue,
    "dataDeletion.continue",
    DataDeletionContinueParams,
    DataDeletionContinueResult
);
command!(
    DataDeletionCancel,
    "dataDeletion.cancel",
    DataDeletionCancelParams,
    DataDeletionCancelResult
);

#[cfg(test)]
mod tests {
    use serde::de::DeserializeOwned;
    use serde_json::{Value, json};

    use super::*;

    fn round_trip<T: Serialize + DeserializeOwned + PartialEq + std::fmt::Debug>(
        value: &T,
    ) -> Value {
        let json = serde_json::to_value(value).unwrap();
        assert_eq!(&serde_json::from_value::<T>(json.clone()).unwrap(), value);
        json
    }

    #[test]
    fn forms_are_tagged_and_keep_paragraph_order() {
        let by_app = DataDeletionFormView::ByApp {
            copy: DataDeletionConfirmationCopy {
                title: "Delete all data".into(),
                body: vec!["First.".into(), "Second.".into()],
                warning: "w".into(),
                export_label: "Export notes".into(),
                passphrase_prompt: "p".into(),
                passphrase_label: "Passphrase".into(),
                cancel_label: "Cancel".into(),
                confirm_label: "Delete everything".into(),
                working_label: "Deleting".into(),
            },
        };
        assert_eq!(
            round_trip(&by_app),
            json!({"kind":"byApp","copy":{"title":"Delete all data","body":["First.","Second."],"warning":"w","exportLabel":"Export notes","passphrasePrompt":"p","passphraseLabel":"Passphrase","cancelLabel":"Cancel","confirmLabel":"Delete everything","workingLabel":"Deleting"}})
        );
        let by_user = DataDeletionFormView::ByUser {
            copy: DataDeletionMessageCopy {
                title: "Delete all data".into(),
                body: vec!["Only.".into()],
                close_label: "Close".into(),
                log_out_label: "Log out".into(),
            },
        };
        assert_eq!(
            round_trip(&DataDeletionFormResult { form: by_user }),
            json!({"form":{"kind":"byUser","copy":{"title":"Delete all data","body":["Only."],"closeLabel":"Close","logOutLabel":"Log out"}}})
        );
    }

    #[test]
    fn outcomes_use_kind_tags() {
        assert_eq!(
            round_trip(&DataDeletionOutcome::Deleted),
            json!({"kind":"deleted"})
        );
        assert_eq!(
            round_trip(&DataDeletionOutcome::Failed {
                message: "m".into(),
                clear_passphrase: true,
            }),
            json!({"kind":"failed","message":"m","clearPassphrase":true})
        );
        assert_eq!(
            round_trip(&DataDeletionOutcome::Retry {
                message: "m".into(),
                retry_label: "Try again".into(),
                cancel_label: "Cancel".into(),
            }),
            json!({"kind":"retry","message":"m","retryLabel":"Try again","cancelLabel":"Cancel"})
        );
        assert_eq!(
            round_trip(&DataDeletionOutcome::ConfirmAnyway {
                message: "m".into(),
                confirm_label: "Delete notes repo anyway".into(),
                cancel_label: "Cancel".into(),
            }),
            json!({"kind":"confirmAnyway","message":"m","confirmLabel":"Delete notes repo anyway","cancelLabel":"Cancel"})
        );
        assert_eq!(
            round_trip(&DataDeletionOutcomeResult {
                outcome: DataDeletionOutcome::Stopped
            }),
            json!({"outcome":{"kind":"stopped"}})
        );
    }

    #[test]
    fn the_start_params_carry_the_passphrase_and_hide_it_from_debug() {
        let params = DataDeletionStartParams {
            passphrase: Secret::new("hunter2-current".to_owned()),
        };
        assert_eq!(
            serde_json::to_value(&params).unwrap(),
            json!({"passphrase":"hunter2-current"})
        );
        assert!(!format!("{params:?}").contains("hunter2"));
    }
}
