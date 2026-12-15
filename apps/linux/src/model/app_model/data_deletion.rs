use std::rc::Rc;

use commitnote_core_api::commands::{
    DataDeletionCancel, DataDeletionCancelParams, DataDeletionContinue, DataDeletionContinueParams,
    DataDeletionForm, DataDeletionFormParams, DataDeletionFormView, DataDeletionOutcome,
    DataDeletionOutcomeResult, DataDeletionStart, DataDeletionStartParams,
};
use commitnote_core_api::{Command, Secret};
use glib::prelude::*;

use super::organise::failed;
use super::{AppModel, UserError, warn};

const CHANGED_SIGNAL: &str = "data-deletion-changed";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DataDeletionStage {
    Form,
    Working,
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
    Done,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DataDeletionState {
    pub form: Rc<DataDeletionFormView>,
    pub stage: DataDeletionStage,
    pub error: Option<String>,
    pub clear_passphrase_requested: bool,
    submitted: bool,
}

impl DataDeletionState {
    fn new(form: DataDeletionFormView) -> Self {
        Self {
            form: Rc::new(form),
            stage: DataDeletionStage::Form,
            error: None,
            clear_passphrase_requested: false,
            submitted: false,
        }
    }

    pub fn can_close(&self) -> bool {
        self.stage != DataDeletionStage::Working
    }

    /// Whether the core still holds a deletion the user is walking away from.
    fn needs_cancel(&self) -> bool {
        self.submitted && self.stage != DataDeletionStage::Done
    }

    fn begin_start(&mut self) -> Option<()> {
        if self.stage != DataDeletionStage::Form {
            return None;
        }
        self.submitted = true;
        self.begin_work();
        Some(())
    }

    /// Returns the stage to go back to if the request fails.
    fn begin_continue(&mut self) -> Option<DataDeletionStage> {
        if !matches!(
            self.stage,
            DataDeletionStage::Retry { .. } | DataDeletionStage::ConfirmAnyway { .. }
        ) {
            return None;
        }
        let previous = self.stage.clone();
        self.begin_work();
        Some(previous)
    }

    fn begin_work(&mut self) {
        self.error = None;
        self.clear_passphrase_requested = false;
        self.stage = DataDeletionStage::Working;
    }

    fn restore(&mut self, previous: DataDeletionStage, message: String) {
        self.stage = previous;
        self.error = Some(message);
    }

    fn apply_outcome(&mut self, outcome: DataDeletionOutcome) {
        self.error = None;
        self.stage = match outcome {
            DataDeletionOutcome::Deleted | DataDeletionOutcome::Stopped => DataDeletionStage::Done,
            DataDeletionOutcome::Failed {
                message,
                clear_passphrase,
            } => {
                self.error = Some(message);
                self.clear_passphrase_requested = clear_passphrase;
                DataDeletionStage::Form
            }
            DataDeletionOutcome::Retry {
                message,
                retry_label,
                cancel_label,
            } => DataDeletionStage::Retry {
                message,
                retry_label,
                cancel_label,
            },
            DataDeletionOutcome::ConfirmAnyway {
                message,
                confirm_label,
                cancel_label,
            } => DataDeletionStage::ConfirmAnyway {
                message,
                confirm_label,
                cancel_label,
            },
        };
    }

    fn acknowledge_clear_passphrase(&mut self) -> Option<()> {
        std::mem::take(&mut self.clear_passphrase_requested).then_some(())
    }
}

impl AppModel {
    pub fn data_deletion(&self) -> Option<DataDeletionState> {
        self.state().data_deletion.clone()
    }

    pub fn connect_data_deletion_changed<F: Fn(&Self) + 'static>(
        &self,
        f: F,
    ) -> glib::SignalHandlerId {
        self.connect_unit_signal(CHANGED_SIGNAL, f)
    }

    /// Loads the form, unless a deletion is already open.
    pub async fn open_data_deletion(&self) -> Result<(), UserError> {
        self.leave_draft().await;
        if self.state().data_deletion.is_some() {
            return Ok(());
        }
        let Some(result) = self
            .request_in_session::<DataDeletionForm>(DataDeletionFormParams {})
            .await
        else {
            return Ok(());
        };
        let result = result.map_err(|error| failed("could not open the data deletion", error))?;
        if self.state().data_deletion.is_none() {
            self.state_mut().data_deletion = Some(DataDeletionState::new(result.form));
            self.emit_by_name::<()>(CHANGED_SIGNAL, &[]);
        }
        Ok(())
    }

    pub async fn start_data_deletion(&self, passphrase: Secret) {
        if self
            .update_data_deletion(DataDeletionState::begin_start)
            .is_none()
        {
            return;
        }
        self.run_data_deletion_outcome::<DataDeletionStart>(
            DataDeletionStage::Form,
            DataDeletionStartParams { passphrase },
        )
        .await;
    }

    /// Sends the retry or the confirmation the core asked for.
    pub async fn continue_data_deletion(&self) {
        let Some(previous) = self.update_data_deletion(DataDeletionState::begin_continue) else {
            return;
        };
        self.run_data_deletion_outcome::<DataDeletionContinue>(
            previous,
            DataDeletionContinueParams {},
        )
        .await;
    }

    /// Forgets the deletion unless a request is running; returns whether it was forgotten.
    pub fn dismiss_data_deletion(&self) -> bool {
        let cancel = {
            let mut state = self.state_mut();
            let Some(deletion) = state.data_deletion.as_ref() else {
                return true;
            };
            if !deletion.can_close() {
                return false;
            }
            let cancel = deletion.needs_cancel();
            state.data_deletion = None;
            cancel
        };
        if cancel {
            let request = self.request::<DataDeletionCancel>(DataDeletionCancelParams {});
            self.spawn(async move {
                if let Err(error) = request.await {
                    warn("could not cancel the data deletion", &error);
                }
            });
        }
        self.emit_by_name::<()>(CHANGED_SIGNAL, &[]);
        true
    }

    pub fn acknowledge_clear_data_deletion_passphrase(&self) {
        self.update_data_deletion(DataDeletionState::acknowledge_clear_passphrase);
    }

    pub(super) fn emit_data_deletion_cleared(&self) {
        self.emit_by_name::<()>(CHANGED_SIGNAL, &[]);
    }

    /// Emits only when `change` reports that it changed something.
    fn update_data_deletion<R>(
        &self,
        change: impl FnOnce(&mut DataDeletionState) -> Option<R>,
    ) -> Option<R> {
        let result = self.state_mut().data_deletion.as_mut().and_then(change);
        if result.is_some() {
            self.emit_by_name::<()>(CHANGED_SIGNAL, &[]);
        }
        result
    }

    async fn run_data_deletion_outcome<C>(&self, previous: DataDeletionStage, params: C::Params)
    where
        C: Command<Result = DataDeletionOutcomeResult>,
    {
        let Some(result) = self.request_in_session::<C>(params).await else {
            return;
        };
        match result {
            Ok(result) => {
                self.update_data_deletion(|deletion| {
                    deletion.apply_outcome(result.outcome);
                    Some(())
                });
            }
            Err(error) => {
                let error = failed("could not delete all data", error);
                self.update_data_deletion(|deletion| {
                    deletion.restore(previous, error.message);
                    Some(())
                });
            }
        }
    }
}

#[cfg(test)]
mod state_tests {
    use commitnote_core_api::commands::DataDeletionMessageCopy;

    use super::*;

    fn state() -> DataDeletionState {
        DataDeletionState::new(DataDeletionFormView::ByUser {
            copy: DataDeletionMessageCopy {
                title: "title".to_owned(),
                body: vec!["body".to_owned()],
                close_label: "Close".to_owned(),
                log_out_label: "Log out".to_owned(),
            },
        })
    }

    fn retry() -> DataDeletionOutcome {
        DataDeletionOutcome::Retry {
            message: "m".to_owned(),
            retry_label: "r".to_owned(),
            cancel_label: "c".to_owned(),
        }
    }

    #[test]
    fn a_failed_start_returns_to_the_form_and_may_ask_to_clear_the_passphrase() {
        let mut state = state();
        assert_eq!(state.begin_start(), Some(()));
        assert!(!state.can_close());
        assert_eq!(state.begin_start(), None);

        state.apply_outcome(DataDeletionOutcome::Failed {
            message: "Wrong passphrase.".to_owned(),
            clear_passphrase: true,
        });
        assert_eq!(state.stage, DataDeletionStage::Form);
        assert_eq!(state.error.as_deref(), Some("Wrong passphrase."));
        assert!(state.can_close());
        assert_eq!(state.acknowledge_clear_passphrase(), Some(()));
        assert_eq!(state.acknowledge_clear_passphrase(), None);
    }

    #[test]
    fn a_retry_works_again_and_a_failed_request_goes_back_to_it() {
        let mut state = state();
        state.begin_start();
        state.apply_outcome(retry());
        let expected = state.stage.clone();
        assert!(matches!(expected, DataDeletionStage::Retry { .. }));

        let previous = state.begin_continue().expect("a retry can be sent");
        assert_eq!(previous, expected);
        assert_eq!(state.stage, DataDeletionStage::Working);
        state.restore(previous, "Offline.".to_owned());
        assert_eq!(state.stage, expected);
        assert_eq!(state.error.as_deref(), Some("Offline."));
    }

    #[test]
    fn nothing_is_continued_from_the_form_or_after_the_end() {
        let mut state = state();
        assert_eq!(state.begin_continue(), None);
        state.begin_start();
        state.apply_outcome(DataDeletionOutcome::Stopped);
        assert_eq!(state.stage, DataDeletionStage::Done);
        assert_eq!(state.begin_continue(), None);
        assert_eq!(state.begin_start(), None);
    }

    #[test]
    fn deleted_ends_the_deletion() {
        let mut state = state();
        state.begin_start();
        state.apply_outcome(DataDeletionOutcome::Deleted);
        assert_eq!(state.stage, DataDeletionStage::Done);
    }
}

#[cfg(all(test, feature = "testing"))]
mod tests {
    use super::super::tests::{PASSPHRASE, Session, fake_bundle, run};
    use super::super::{LogOutResult, Route};
    use super::*;

    const DELETED_NOTICE: &str =
        "Your notes repo and its shared links were deleted, and removed from this device.";

    #[test]
    fn a_forge_session_gets_a_message_and_logging_out_leaves_no_notice() {
        run(|| async {
            let session = Session::start(fake_bundle());
            session.log_in().await;
            assert!(
                session
                    .model
                    .settings_view()
                    .is_some_and(|view| view.can_delete_all_data)
            );

            session
                .model
                .open_data_deletion()
                .await
                .expect("the form opens");
            let deletion = session.model.data_deletion().expect("a deletion is open");
            assert!(matches!(
                &*deletion.form,
                DataDeletionFormView::ByUser { .. }
            ));
            assert!(session.model.dismiss_data_deletion());
            assert!(session.model.data_deletion().is_none());

            assert_eq!(
                session.model.log_out().await.expect("logging out succeeds"),
                LogOutResult::LoggedOut
            );
            session
                .wait_until("the token page", |model| model.route() == Route::Token)
                .await;
            assert_eq!(session.model.login_notice(), None);
        });
    }

    #[test]
    fn a_wrong_passphrase_deletes_nothing_and_the_right_one_ends_the_session_with_a_notice() {
        run(|| async {
            let session = Session::start(fake_bundle());
            session.log_in_native().await;

            session
                .model
                .open_data_deletion()
                .await
                .expect("the form opens");
            let deletion = session.model.data_deletion().expect("a deletion is open");
            assert!(matches!(
                &*deletion.form,
                DataDeletionFormView::ByApp { .. }
            ));

            session
                .model
                .start_data_deletion(Secret::new("not the passphrase"))
                .await;
            let deletion = session.model.data_deletion().expect("the form stays open");
            assert_eq!(deletion.stage, DataDeletionStage::Form);
            assert!(deletion.error.is_some());
            assert!(deletion.clear_passphrase_requested);
            assert_eq!(session.model.route(), Route::Notes);

            session
                .model
                .start_data_deletion(Secret::new(PASSPHRASE))
                .await;
            session
                .wait_until("the token page after the deletion", |model| {
                    model.route() == Route::Token
                })
                .await;
            assert!(session.model.data_deletion().is_none());
            assert_eq!(
                session.model.login_notice().as_deref(),
                Some(DELETED_NOTICE)
            );

            session.model.clear_login_notice();
            assert_eq!(session.model.login_notice(), None);
        });
    }

    #[test]
    fn leaving_a_submitted_deletion_does_not_end_the_session() {
        run(|| async {
            let session = Session::start(fake_bundle());
            session.log_in_native().await;
            session
                .model
                .open_data_deletion()
                .await
                .expect("the form opens");
            session
                .model
                .start_data_deletion(Secret::new("not the passphrase"))
                .await;

            assert!(session.model.dismiss_data_deletion());
            assert!(session.model.data_deletion().is_none());
            assert_eq!(session.model.route(), Route::Notes);
        });
    }
}
