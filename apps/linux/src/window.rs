use std::cell::{Cell, OnceCell, RefCell};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::rc::Rc;
use std::time::Duration;

use adw::prelude::*;
use adw::subclass::prelude::*;
use commitnote_core_api::commands::LaunchAction;
use gtk4::{self as gtk, gio, glib};
use libadwaita as adw;

use crate::about;
use crate::close_guard::{
    CloseScope, CloseStep, Inhibitor, LOGOUT_INHIBIT_REASON, LogoutInhibit, UNSAVED_HEADING,
    after_flush, on_close_request, should_inhibit_logout, unsaved_body,
};
use crate::config;
use crate::export;
use crate::import::{self, ImportPrompts};
use crate::model::lifecycle::Lifecycle;
use crate::model::{
    AppModel, DraftFocus, LoadingFailure, LogOutResult, NoticeView, Route, UserError,
};
use crate::pages::StartupErrorPage;
use crate::pages::login::{
    NotesRepoCreatedPage, RepositoryListPage, TokenPage, UnusableRepositoryPage,
};
use crate::pages::notes::NotesPage;
use crate::pages::unlock::{
    InitializePage, KeyChangedPage, LoadingPage, NotesRepoGonePage, UnlockPage,
};
use crate::preferences;

const SPINNER_DELAY: Duration = Duration::from_millis(300);
const NOTICE_TIMEOUT_SECONDS: u32 = 4;

mod imp {
    use super::*;

    #[derive(Default, gtk::CompositeTemplate)]
    #[template(resource = "/io/github/marcinjahn/commitnote/ui/window.ui")]
    pub struct CommitnoteWindow {
        #[template_child]
        pub(super) toast_overlay: TemplateChild<adw::ToastOverlay>,
        #[template_child]
        pub(super) navigation_view: TemplateChild<adw::NavigationView>,
        #[template_child]
        pub(super) starting_page: TemplateChild<adw::NavigationPage>,
        #[template_child]
        pub(super) starting_spinner: TemplateChild<adw::Spinner>,
        pub(super) model: OnceCell<AppModel>,
        pub(super) toasts: RefCell<HashMap<String, adw::Toast>>,
        pub(super) toast_hosts: RefCell<Vec<WeakToastHost>>,
        pub(super) preferences: glib::WeakRef<adw::PreferencesDialog>,
        pub(super) change_passphrase: glib::WeakRef<adw::Dialog>,
        pub(super) delete_all_data: glib::WeakRef<adw::Dialog>,
        pub(super) applying_route: Cell<bool>,
        pub(super) early_draft_focus_pending: Cell<bool>,
        pub(super) lifecycle: RefCell<Option<Lifecycle>>,
        pub(super) import_prompts: RefCell<Option<ImportPrompts>>,
        pub(super) close_released: Cell<bool>,
        pub(super) guarding_close: Cell<bool>,
        pub(super) logging_out: Cell<bool>,
        pub(super) logout_inhibit: RefCell<Option<LogoutInhibit<WindowInhibitor>>>,
    }

    #[glib::object_subclass]
    impl ObjectSubclass for CommitnoteWindow {
        const NAME: &'static str = "CommitnoteWindow";
        type Type = super::CommitnoteWindow;
        type ParentType = adw::ApplicationWindow;

        fn class_init(klass: &mut Self::Class) {
            klass.bind_template();
        }

        fn instance_init(obj: &glib::subclass::InitializingObject<Self>) {
            obj.init_template();
        }
    }

    impl ObjectImpl for CommitnoteWindow {
        fn constructed(&self) {
            self.parent_constructed();
            let window = self.obj();
            if config::is_development() {
                window.add_css_class("devel");
            }
            window.restore_state();
        }

        fn dispose(&self) {
            self.lifecycle.take();
            self.import_prompts.take();
            self.logout_inhibit.take();
        }
    }

    impl WidgetImpl for CommitnoteWindow {}

    impl WindowImpl for CommitnoteWindow {
        fn close_request(&self) -> glib::Propagation {
            let window = self.obj();
            window.save_state();
            let scope =
                self.model
                    .get()
                    .map_or(CloseScope::Elsewhere, |model| match model.route() {
                        Route::Notes => CloseScope::Notes,
                        Route::Loading { .. } if model.has_early_draft_text() => {
                            CloseScope::EarlyDraft
                        }
                        _ => CloseScope::Elsewhere,
                    });
            match on_close_request(self.close_released.get(), self.guarding_close.get(), scope) {
                CloseStep::CloseNow => {
                    self.close_released.set(true);
                    self.logout_inhibit.take();
                    self.parent_close_request()
                }
                CloseStep::Flush => {
                    window.flush_and_close();
                    glib::Propagation::Stop
                }
                CloseStep::AskEarlyDraft => {
                    window.ask_to_quit_early_draft();
                    glib::Propagation::Stop
                }
                CloseStep::Ignore | CloseStep::Ask { .. } => glib::Propagation::Stop,
            }
        }
    }

    impl ApplicationWindowImpl for CommitnoteWindow {}
    impl AdwApplicationWindowImpl for CommitnoteWindow {}
}

glib::wrapper! {
    pub struct CommitnoteWindow(ObjectSubclass<imp::CommitnoteWindow>)
        @extends adw::ApplicationWindow, gtk::ApplicationWindow, gtk::Window, gtk::Widget,
        @implements gio::ActionGroup, gio::ActionMap, gtk::Accessible, gtk::Buildable,
            gtk::ConstraintTarget, gtk::Native, gtk::Root, gtk::ShortcutManager;
}

impl CommitnoteWindow {
    pub fn new(application: &adw::Application, model: &AppModel) -> Self {
        let window: Self = glib::Object::builder()
            .property("application", application)
            .build();
        let imp = window.imp();
        let _ = imp.model.set(model.clone());
        window.setup_actions();
        window.setup_type_to_start();
        application.set_accels_for_action("win.save-now", &["<Control>s"]);
        application.set_accels_for_action("win.new-note", &["<Control>n"]);
        application.set_accels_for_action("win.preferences", &["<Control>comma"]);
        application.set_accels_for_action("window.close", &["<Control>w"]);
        application.set_accels_for_action("win.quit", &["<Control>q"]);
        imp.logout_inhibit
            .replace(Some(LogoutInhibit::new(WindowInhibitor {
                application: application.clone().upcast(),
                window: window.downgrade(),
            })));
        window.connect_model();
        window.update_logout_inhibit();
        imp.lifecycle
            .replace(Some(Lifecycle::attach(&window, model)));
        imp.import_prompts
            .replace(Some(ImportPrompts::attach(&window, model)));
        imp.navigation_view.connect_popped({
            let window = window.downgrade();
            move |_, _| {
                if let Some(window) = window.upgrade()
                    && !window.imp().applying_route.get()
                {
                    window.model().navigated_back();
                }
            }
        });
        if model.route() == Route::Starting {
            glib::timeout_add_local_once(SPINNER_DELAY, {
                let window = window.downgrade();
                move || {
                    if let Some(window) = window.upgrade()
                        && window.model().route() == Route::Starting
                    {
                        window.imp().starting_spinner.set_visible(true);
                    }
                }
            });
        }
        window.apply_route();
        window
    }

    fn model(&self) -> &AppModel {
        self.imp()
            .model
            .get()
            .expect("the window is created with a model")
    }

    fn setup_actions(&self) {
        let log_out = gio::ActionEntry::builder("log-out")
            .activate(|window: &Self, _, _| window.log_out())
            .build();
        let quit = gio::ActionEntry::builder("quit")
            .activate(|window: &Self, _, _| window.close())
            .build();
        let refresh = gio::ActionEntry::builder("refresh")
            .activate(|window: &Self, _, _| {
                let model = window.model().clone();
                window.run_reporting(async move {
                    let result = model.refresh().await;
                    if matches!(
                        model.route(),
                        Route::KeyChanged { .. } | Route::NotesRepoGone { .. }
                    ) {
                        return Ok(());
                    }
                    result
                });
            })
            .build();
        let save_now = gio::ActionEntry::builder("save-now")
            .activate(|window: &Self, _, _| {
                let model = window.model().clone();
                glib::spawn_future_local(async move { model.save_now().await });
            })
            .build();
        let new_note = gio::ActionEntry::builder("new-note")
            .activate(|window: &Self, _, _| window.new_note())
            .build();
        let preferences = gio::ActionEntry::builder("preferences")
            .activate(|window: &Self, _, _| window.show_preferences())
            .build();
        let about = gio::ActionEntry::builder("about")
            .activate(|window: &Self, _, _| about::present(window))
            .build();
        let export_notes = gio::ActionEntry::builder("export-notes")
            .activate(|window: &Self, _, _| window.export_notes())
            .build();
        let import_notes = gio::ActionEntry::builder("import-notes")
            .activate(|window: &Self, _, _| window.import_notes())
            .build();
        let change_passphrase = gio::ActionEntry::builder("change-passphrase")
            .activate(|window: &Self, _, _| window.change_passphrase())
            .build();
        let delete_all_data = gio::ActionEntry::builder("delete-all-data")
            .activate(|window: &Self, _, _| window.delete_all_data())
            .build();
        self.add_action_entries([
            log_out,
            quit,
            refresh,
            save_now,
            new_note,
            preferences,
            about,
            export_notes,
            import_notes,
            change_passphrase,
            delete_all_data,
        ]);
        #[cfg(feature = "testing")]
        self.setup_testing_actions();
    }

    #[cfg(feature = "testing")]
    fn setup_testing_actions(&self) {
        fn entry<F, Fut>(name: &str, run: F) -> gio::ActionEntry<CommitnoteWindow>
        where
            F: Fn(AppModel) -> Fut + 'static,
            Fut: Future<Output = Result<(), UserError>> + 'static,
        {
            gio::ActionEntry::builder(name)
                .activate(move |window: &CommitnoteWindow, _, _| {
                    window.run_reporting(run(window.model().clone()));
                })
                .build()
        }

        self.add_action_entries([
            entry("testing-remote-edit", |model| async move {
                model.testing_remote_edit().await
            }),
            entry("testing-fail-next", |model| async move {
                model.testing_fail_next().await
            }),
            entry("testing-change-passphrase", |model| async move {
                model.testing_change_passphrase().await
            }),
            entry("testing-hold-loading", |model| async move {
                model.testing_hold_loading().await
            }),
            entry("testing-finish-loading", |model| async move {
                model.testing_finish_loading().await
            }),
        ]);
    }

    pub fn launch(&self, action: Option<LaunchAction>) {
        self.present();
        if let Some(action) = action {
            self.model().deliver_launch_action(action);
        }
    }

    fn new_note(&self) {
        let model = self.model().clone();
        if matches!(model.route(), Route::Loading { .. }) {
            self.open_early_draft();
            return;
        }
        self.run_reporting(model.start_draft(Vec::new(), DraftFocus::Name));
    }

    fn apply_launch_action(&self, action: LaunchAction) {
        match (self.model().route(), action) {
            (Route::Starting, LaunchAction::NewNote) => {
                self.imp().early_draft_focus_pending.set(true);
            }
            (Route::Loading { .. }, LaunchAction::NewNote) => self.open_early_draft(),
            (Route::Notes, _) => {
                let Some(page) = self.notes_page() else {
                    return;
                };
                if self.visible_dialog().is_some() || page.is_search_active() {
                    return;
                }
                match action {
                    LaunchAction::NewNote => self.new_note(),
                    LaunchAction::Search => {
                        let _ = page.activate_action("notes.search", None);
                    }
                }
            }
            _ => {}
        }
    }

    fn settle_pending_early_draft_focus(&self) {
        let pending = &self.imp().early_draft_focus_pending;
        match self.model().route() {
            Route::Starting => {}
            Route::Loading { .. } => {
                if pending.replace(false) {
                    self.open_early_draft();
                }
            }
            _ => pending.set(false),
        }
    }

    fn run_reporting(&self, future: impl Future<Output = Result<(), UserError>> + 'static) {
        let window = self.downgrade();
        glib::spawn_future_local(async move {
            if let Err(error) = future.await
                && let Some(window) = window.upgrade()
            {
                window.show_toast(&error.message);
            }
        });
    }

    fn connect_model(&self) {
        let model = self.model();
        model.connect_settings_changed({
            let window = self.downgrade();
            move |_| {
                if let Some(window) = window.upgrade() {
                    window.update_preferences_action();
                    window.update_export_action();
                    window.update_import_action();
                    window.update_change_passphrase_action();
                    window.update_delete_all_data_action();
                }
            }
        });
        model.connect_passphrase_change_changed({
            let window = self.downgrade();
            move |_| {
                if let Some(window) = window.upgrade() {
                    window.update_change_passphrase_action();
                }
            }
        });
        model.connect_data_deletion_changed({
            let window = self.downgrade();
            move |_| {
                if let Some(window) = window.upgrade() {
                    window.update_delete_all_data_action();
                }
            }
        });
        model.connect_import_changed({
            let window = self.downgrade();
            move |_| {
                if let Some(window) = window.upgrade() {
                    window.update_import_action();
                }
            }
        });
        model.connect_export_changed({
            let window = self.downgrade();
            move |_| {
                if let Some(window) = window.upgrade() {
                    window.update_export_action();
                }
            }
        });
        model.connect_route_changed({
            let window = self.downgrade();
            move |_| {
                if let Some(window) = window.upgrade() {
                    window.apply_route();
                }
            }
        });
        model.connect_launch_action({
            let window = self.downgrade();
            move |_, action| {
                if let Some(window) = window.upgrade() {
                    window.apply_launch_action(action);
                }
            }
        });
        model.connect_sync_state_changed({
            let window = self.downgrade();
            move |_| {
                if let Some(window) = window.upgrade() {
                    window.update_logout_inhibit();
                }
            }
        });
        model.connect_early_draft_presence_changed({
            let window = self.downgrade();
            move |_| {
                if let Some(window) = window.upgrade() {
                    window.update_logout_inhibit();
                }
            }
        });
        model.connect_notice({
            let window = self.downgrade();
            move |_, notice| {
                if let Some(window) = window.upgrade() {
                    window.show_notice(notice);
                }
            }
        });
        model.connect_notice_cleared({
            let window = self.downgrade();
            move |_, id| {
                if let Some(window) = window.upgrade() {
                    let toast = window.imp().toasts.borrow_mut().remove(id);
                    if let Some(toast) = toast {
                        toast.dismiss();
                    }
                }
            }
        });
        model.connect_toast({
            let window = self.downgrade();
            move |_, message| {
                if let Some(window) = window.upgrade() {
                    window.show_toast(message);
                }
            }
        });
    }

    fn flush_and_close(&self) {
        self.imp().guarding_close.set(true);
        let model = self.model().clone();
        let window = self.downgrade();
        glib::spawn_future_local(async move {
            let outcome = model.flush_for_close().await;
            if let Some(window) = window.upgrade() {
                match after_flush(&outcome) {
                    CloseStep::Ask { count } => window.ask_to_quit(count),
                    _ => window.close_now(),
                }
            }
        });
    }

    fn close_now(&self) {
        let imp = self.imp();
        imp.guarding_close.set(false);
        imp.close_released.set(true);
        self.close();
    }

    fn ask_to_quit(&self, count: u32) {
        self.present_close_dialog(count, |window| {
            let model = window.model().clone();
            glib::spawn_future_local(async move { model.retry_sync().await });
        });
    }

    fn ask_to_quit_early_draft(&self) {
        self.imp().guarding_close.set(true);
        let window = self.clone();
        glib::idle_add_local_once(move || window.present_early_draft_dialog());
    }

    fn present_early_draft_dialog(&self) {
        self.present_close_dialog(1, |window| {
            let model = window.model();
            if matches!(
                model.route(),
                Route::Loading {
                    failure: Some(LoadingFailure {
                        can_retry: true,
                        ..
                    })
                }
            ) {
                model.retry_resume();
            }
        });
    }

    fn present_close_dialog(&self, count: u32, keep_trying: fn(&Self)) {
        let dialog = adw::AlertDialog::new(Some(UNSAVED_HEADING), Some(&unsaved_body(count)));
        dialog.set_widget_name("close-unsaved-dialog");
        dialog.add_responses(&[
            ("keep-trying", "_Keep Trying"),
            ("quit-anyway", "_Quit Anyway"),
        ]);
        dialog.set_response_appearance("quit-anyway", adw::ResponseAppearance::Destructive);
        dialog.set_default_response(Some("keep-trying"));
        dialog.set_close_response("keep-trying");
        dialog.connect_response(None, {
            let window = self.downgrade();
            move |_, response| {
                let Some(window) = window.upgrade() else {
                    return;
                };
                if response == "quit-anyway" {
                    glib::idle_add_local_once(move || window.close_now());
                    return;
                }
                window.imp().guarding_close.set(false);
                keep_trying(&window);
            }
        });
        dialog.present(Some(self));
    }

    fn log_out(&self) {
        if self.imp().logging_out.replace(true) {
            return;
        }
        let model = self.model().clone();
        let window = self.downgrade();
        glib::spawn_future_local(async move {
            let result = model.log_out().await;
            let Some(window) = window.upgrade() else {
                return;
            };
            match result {
                Ok(LogOutResult::Unsaved { message }) => window.ask_to_log_out(&message),
                Ok(LogOutResult::LoggedOut) => window.imp().logging_out.set(false),
                Err(error) => {
                    window.imp().logging_out.set(false);
                    window.show_toast(&error.message);
                }
            }
        });
    }

    fn ask_to_log_out(&self, message: &str) {
        let dialog = adw::AlertDialog::new(Some(UNSAVED_HEADING), Some(message));
        dialog.set_widget_name("logout-unsaved-dialog");
        dialog.add_responses(&[
            ("cancel", "_Cancel"),
            ("keep-trying", "_Keep Trying"),
            ("log-out-anyway", "_Log Out Anyway"),
        ]);
        dialog.set_response_appearance("log-out-anyway", adw::ResponseAppearance::Destructive);
        dialog.set_default_response(Some("cancel"));
        dialog.set_close_response("cancel");
        dialog.connect_response(None, {
            let window = self.downgrade();
            move |_, response| {
                let Some(window) = window.upgrade() else {
                    return;
                };
                window.imp().logging_out.set(false);
                match response {
                    "keep-trying" => window.log_out(),
                    "log-out-anyway" => {
                        let model = window.model().clone();
                        window.run_reporting(async move { model.log_out_anyway().await });
                    }
                    _ => {}
                }
            }
        });
        dialog.present(Some(self));
    }

    fn update_logout_inhibit(&self) {
        let model = self.model();
        let needed = should_inhibit_logout(model.unsaved_count(), model.has_early_draft_text());
        if let Some(inhibit) = self.imp().logout_inhibit.borrow_mut().as_mut() {
            inhibit.update(needed);
        }
    }

    pub fn holds_logout_inhibit(&self) -> bool {
        self.imp()
            .logout_inhibit
            .borrow()
            .as_ref()
            .is_some_and(LogoutInhibit::is_held)
    }

    fn apply_route(&self) {
        let imp = self.imp();
        imp.applying_route.set(true);
        let model = self.model();
        match model.route() {
            Route::Starting => self.replace_with(&imp.starting_page.get()),
            Route::StartupFailed { message } => {
                self.replace_with(StartupErrorPage::new(&message).upcast_ref());
            }
            Route::Token => self.replace_unless::<TokenPage>(|| TokenPage::new(model).upcast()),
            Route::RepositoryList { repositories } => {
                self.push_at(1, RepositoryListPage::new(model, repositories).upcast_ref());
            }
            Route::Unlock { repository } => {
                self.push_at(2, UnlockPage::new(model, repository).upcast_ref());
            }
            Route::Initialize {
                repository,
                set_up_description,
            } => {
                self.push_at(
                    2,
                    InitializePage::new(model, repository, set_up_description).upcast_ref(),
                );
            }
            Route::Unusable { outcome } => {
                self.push_at(2, UnusableRepositoryPage::new(model, outcome).upcast_ref());
            }
            Route::NotesRepoCreated => self.replace_unless::<NotesRepoCreatedPage>(|| {
                NotesRepoCreatedPage::new(model).upcast()
            }),
            Route::Loading { .. } => {
                self.replace_unless::<LoadingPage>(|| LoadingPage::new(model).upcast());
            }
            Route::Notes => self.replace_unless::<NotesPage>(|| NotesPage::new(model).upcast()),
            Route::KeyChanged { .. } => {
                self.replace_unless::<KeyChangedPage>(|| KeyChangedPage::new(model).upcast());
            }
            Route::NotesRepoGone { .. } => {
                self.replace_unless::<NotesRepoGonePage>(|| NotesRepoGonePage::new(model).upcast());
            }
        }
        if let Some(action) = self
            .lookup_action("new-note")
            .and_downcast::<gio::SimpleAction>()
        {
            action.set_enabled(matches!(
                model.route(),
                Route::Notes | Route::Loading { .. }
            ));
        }
        self.update_preferences_action();
        self.update_export_action();
        self.update_import_action();
        self.update_change_passphrase_action();
        self.update_delete_all_data_action();
        self.settle_pending_early_draft_focus();
        imp.applying_route.set(false);
    }

    fn update_preferences_action(&self) {
        let model = self.model();
        if let Some(action) = self
            .lookup_action("preferences")
            .and_downcast::<gio::SimpleAction>()
        {
            action.set_enabled(model.route() == Route::Notes && model.settings_copy().is_some());
        }
    }

    fn update_export_action(&self) {
        let model = self.model();
        if let Some(action) = self
            .lookup_action("export-notes")
            .and_downcast::<gio::SimpleAction>()
        {
            action.set_enabled(
                model.route() == Route::Notes
                    && model.settings_copy().is_some()
                    && !model.exporting(),
            );
        }
    }

    fn export_notes(&self) {
        let model = self.model().clone();
        let window = self.clone();
        glib::spawn_future_local(async move {
            if let Err(error) = export::export_notes(&model, Some(window.upcast_ref()), true).await
            {
                model.report_error(&error);
            }
        });
    }

    fn update_import_action(&self) {
        let model = self.model();
        if let Some(action) = self
            .lookup_action("import-notes")
            .and_downcast::<gio::SimpleAction>()
        {
            action.set_enabled(
                model.route() == Route::Notes
                    && model.settings_copy().is_some()
                    && model.settings_view().is_some_and(|view| view.can_import)
                    && !model.import_busy()
                    && !model.is_importing(),
            );
        }
    }

    fn import_notes(&self) {
        let model = self.model().clone();
        let window = self.clone();
        glib::spawn_future_local(async move {
            import::import_notes(&model, Some(window.upcast_ref())).await;
        });
    }

    fn update_change_passphrase_action(&self) {
        let model = self.model();
        if let Some(action) = self
            .lookup_action("change-passphrase")
            .and_downcast::<gio::SimpleAction>()
        {
            action.set_enabled(
                model.route() == Route::Notes
                    && model.settings_copy().is_some()
                    && model
                        .settings_view()
                        .is_some_and(|view| view.can_change_passphrase)
                    && model.passphrase_change().is_none(),
            );
        }
    }

    fn change_passphrase(&self) {
        let model = self.model().clone();
        let window = self.downgrade();
        glib::spawn_future_local(async move {
            if let Err(error) = model.open_change_passphrase().await {
                model.report_error(&error);
                return;
            }
            if let Some(window) = window.upgrade() {
                window.show_change_passphrase();
            }
        });
    }

    /// Opens over Preferences when they are showing, as the change is started from there.
    fn show_change_passphrase(&self) {
        let imp = self.imp();
        let anchor = imp
            .preferences
            .upgrade()
            .map_or_else(|| self.clone().upcast::<gtk::Widget>(), Cast::upcast);
        if let Some(open) = imp.change_passphrase.upgrade() {
            open.present(Some(&anchor));
            return;
        }
        let Some(dialog) = preferences::present_change_passphrase(self.model(), &anchor) else {
            return;
        };
        dialog.connect_closed({
            let window = self.downgrade();
            move |_| {
                if let Some(window) = window.upgrade() {
                    window.imp().change_passphrase.set(None);
                }
            }
        });
        imp.change_passphrase.set(Some(&dialog));
    }

    fn update_delete_all_data_action(&self) {
        let model = self.model();
        if let Some(action) = self
            .lookup_action("delete-all-data")
            .and_downcast::<gio::SimpleAction>()
        {
            action.set_enabled(
                model.route() == Route::Notes
                    && model.settings_copy().is_some()
                    && model
                        .settings_view()
                        .is_some_and(|view| view.can_delete_all_data)
                    && model.data_deletion().is_none(),
            );
        }
    }

    fn delete_all_data(&self) {
        let model = self.model().clone();
        let window = self.downgrade();
        glib::spawn_future_local(async move {
            if let Err(error) = model.open_data_deletion().await {
                model.report_error(&error);
                return;
            }
            if let Some(window) = window.upgrade() {
                window.show_delete_all_data();
            }
        });
    }

    /// Opens over Preferences when they are showing, as the deletion is started from there.
    fn show_delete_all_data(&self) {
        let imp = self.imp();
        let anchor = imp
            .preferences
            .upgrade()
            .map_or_else(|| self.clone().upcast::<gtk::Widget>(), Cast::upcast);
        if let Some(open) = imp.delete_all_data.upgrade() {
            open.present(Some(&anchor));
            return;
        }
        let Some(dialog) = preferences::present_delete_all_data(self.model(), &anchor) else {
            return;
        };
        dialog.connect_closed({
            let window = self.downgrade();
            move |_| {
                if let Some(window) = window.upgrade() {
                    window.imp().delete_all_data.set(None);
                }
            }
        });
        imp.delete_all_data.set(Some(&dialog));
    }

    fn show_preferences(&self) {
        let imp = self.imp();
        if let Some(open) = imp.preferences.upgrade() {
            open.present(Some(self));
            return;
        }
        let Some(dialog) = preferences::present(self.model(), self) else {
            return;
        };
        dialog.connect_closed({
            let window = self.downgrade();
            move |_| {
                if let Some(window) = window.upgrade() {
                    window.imp().preferences.set(None);
                }
            }
        });
        imp.preferences.set(Some(&dialog));
    }

    fn open_early_draft(&self) {
        if let Some(page) = self
            .stack()
            .iter()
            .find_map(|page| page.downcast_ref::<LoadingPage>())
        {
            page.open_early_draft();
        }
    }

    fn notes_page(&self) -> Option<NotesPage> {
        self.stack()
            .into_iter()
            .find_map(|page| page.downcast::<NotesPage>().ok())
    }

    pub fn notes_placeholder_visible(&self) -> bool {
        self.notes_page()
            .is_some_and(|page| page.placeholder_visible())
    }

    fn setup_type_to_start(&self) {
        let controller = gtk::EventControllerKey::new();
        controller.set_propagation_phase(gtk::PropagationPhase::Bubble);
        let held = Rc::new(RefCell::new(HashSet::<u32>::new()));
        controller.connect_key_pressed({
            let window = self.downgrade();
            let held = held.clone();
            move |_, keyval, keycode, state| {
                let Some(window) = window.upgrade() else {
                    return glib::Propagation::Proceed;
                };
                let is_repeat = !held.borrow_mut().insert(keycode);
                crate::type_to_start::handle_type_to_start_key(
                    window.model(),
                    &window,
                    keyval,
                    state,
                    is_repeat,
                )
            }
        });
        controller.connect_key_released(move |_, _, keycode, _| {
            held.borrow_mut().remove(&keycode);
        });
        self.add_controller(controller);
    }

    fn stack(&self) -> Vec<adw::NavigationPage> {
        self.imp()
            .navigation_view
            .navigation_stack()
            .iter::<adw::NavigationPage>()
            .filter_map(Result::ok)
            .collect()
    }

    fn replace_with(&self, page: &adw::NavigationPage) {
        let stack = self.stack();
        if stack.len() == 1 && &stack[0] == page {
            return;
        }
        self.imp()
            .navigation_view
            .replace(std::slice::from_ref(page));
    }

    fn replace_unless<P: IsA<adw::NavigationPage>>(
        &self,
        create: impl FnOnce() -> adw::NavigationPage,
    ) {
        let stack = self.stack();
        if stack.len() == 1 && stack[0].is::<P>() {
            return;
        }
        self.imp().navigation_view.replace(&[create()]);
    }

    fn push_at(&self, depth: usize, page: &adw::NavigationPage) {
        let navigation_view = &self.imp().navigation_view;
        let mut stack = self.stack();
        if stack.len() > depth {
            stack.truncate(depth);
            stack.push(page.clone());
            navigation_view.replace(&stack);
        } else {
            navigation_view.push(page);
        }
    }

    fn show_notice(&self, notice: &NoticeView) {
        let toast = adw::Toast::new(&notice.message);
        let model = self.model();
        if let Some(label) = &notice.action_label {
            toast.set_button_label(Some(label));
            toast.connect_button_clicked({
                let window = self.downgrade();
                let model = model.downgrade();
                let id = notice.id.clone();
                move |_| {
                    if let Some(window) = window.upgrade() {
                        window.imp().toasts.borrow_mut().remove(&id);
                    }
                    if let Some(model) = model.upgrade() {
                        model.perform_notice(&id);
                    }
                }
            });
        } else {
            toast.set_timeout(NOTICE_TIMEOUT_SECONDS);
        }
        if notice.persistent {
            toast.set_timeout(0);
        }
        toast.connect_dismissed({
            let window = self.downgrade();
            let model = model.downgrade();
            let id = notice.id.clone();
            let persistent = notice.persistent;
            move |toast| {
                let Some(window) = window.upgrade() else {
                    return;
                };
                let tracked = {
                    let mut toasts = window.imp().toasts.borrow_mut();
                    if toasts.get(&id) == Some(toast) {
                        toasts.remove(&id);
                        true
                    } else {
                        false
                    }
                };
                if tracked
                    && persistent
                    && let Some(model) = model.upgrade()
                {
                    model.dismiss_notice(&id);
                }
            }
        });
        let previous = self
            .imp()
            .toasts
            .borrow_mut()
            .insert(notice.id.clone(), toast.clone());
        if let Some(previous) = previous {
            previous.dismiss();
        }
        self.toast_host().add_toast(toast);
    }

    fn show_toast(&self, message: &str) {
        let toast = adw::Toast::new(message);
        toast.set_timeout(NOTICE_TIMEOUT_SECONDS);
        self.toast_host().add_toast(toast);
    }

    fn toast_host(&self) -> ToastHost {
        let mut hosts = self.imp().toast_hosts.borrow_mut();
        hosts.retain(|host| host.upgrade().is_some());
        hosts
            .last()
            .and_then(WeakToastHost::upgrade)
            .unwrap_or_else(|| ToastHost::Overlay(self.imp().toast_overlay.get()))
    }

    fn push_toast_host(&self, host: &ToastHost) {
        self.imp().toast_hosts.borrow_mut().push(host.downgrade());
    }

    fn pop_toast_host(&self, host: &ToastHost) {
        self.imp()
            .toast_hosts
            .borrow_mut()
            .retain(|other| other.upgrade().is_some_and(|other| &other != host));
    }

    fn restore_state(&self) {
        let settings = gio::Settings::new(config::APP_ID);
        self.set_default_size(settings.int("window-width"), settings.int("window-height"));
        if settings.boolean("is-maximized") {
            self.maximize();
        }
    }

    fn save_state(&self) {
        let settings = gio::Settings::new(config::APP_ID);
        let (width, height) = self.default_size();
        let _ = settings.set_int("window-width", width);
        let _ = settings.set_int("window-height", height);
        let _ = settings.set_boolean("is-maximized", self.is_maximized());
    }
}

/// Where the window shows its notices and toasts while a dialog covers the window's own overlay.
#[derive(Clone, PartialEq)]
pub enum ToastHost {
    Overlay(adw::ToastOverlay),
    Preferences(adw::PreferencesDialog),
}

impl ToastHost {
    fn add_toast(&self, toast: adw::Toast) {
        match self {
            Self::Overlay(overlay) => overlay.add_toast(toast),
            Self::Preferences(dialog) => dialog.add_toast(toast),
        }
    }

    fn downgrade(&self) -> WeakToastHost {
        match self {
            Self::Overlay(overlay) => WeakToastHost::Overlay(overlay.downgrade()),
            Self::Preferences(dialog) => WeakToastHost::Preferences(dialog.downgrade()),
        }
    }
}

impl From<&adw::ToastOverlay> for ToastHost {
    fn from(overlay: &adw::ToastOverlay) -> Self {
        Self::Overlay(overlay.clone())
    }
}

impl From<&adw::PreferencesDialog> for ToastHost {
    fn from(dialog: &adw::PreferencesDialog) -> Self {
        Self::Preferences(dialog.clone())
    }
}

enum WeakToastHost {
    Overlay(glib::WeakRef<adw::ToastOverlay>),
    Preferences(glib::WeakRef<adw::PreferencesDialog>),
}

impl WeakToastHost {
    fn upgrade(&self) -> Option<ToastHost> {
        match self {
            Self::Overlay(overlay) => overlay.upgrade().map(ToastHost::Overlay),
            Self::Preferences(dialog) => dialog.upgrade().map(ToastHost::Preferences),
        }
    }
}

/// Routes the window's notices and toasts into `host` while `dialog` is open, because the
/// window's own overlay is drawn beneath a dialog.
pub fn host_dialog_toasts(
    anchor: &impl IsA<gtk::Widget>,
    dialog: &adw::Dialog,
    host: impl Into<ToastHost>,
) {
    let Some(window) = anchor.root().and_downcast::<CommitnoteWindow>() else {
        return;
    };
    let host = host.into();
    window.push_toast_host(&host);
    dialog.connect_closed({
        let window = window.downgrade();
        let host = host.downgrade();
        move |_| {
            if let (Some(window), Some(host)) = (window.upgrade(), host.upgrade()) {
                window.pop_toast_host(&host);
            }
        }
    });
}

pub struct WindowInhibitor {
    application: gtk::Application,
    window: glib::WeakRef<CommitnoteWindow>,
}

impl Inhibitor for WindowInhibitor {
    fn inhibit(&self) -> u32 {
        let window = self.window.upgrade();
        self.application.inhibit(
            window.as_ref(),
            gtk::ApplicationInhibitFlags::LOGOUT,
            Some(LOGOUT_INHIBIT_REASON),
        )
    }

    fn uninhibit(&self, cookie: u32) {
        self.application.uninhibit(cookie);
    }
}

#[cfg(feature = "testing")]
pub fn testing_menu() -> gio::Menu {
    let section = gio::Menu::new();
    section.append(Some("Remote Edit"), Some("win.testing-remote-edit"));
    section.append(Some("Fail Next Request"), Some("win.testing-fail-next"));
    section.append(
        Some("Change Passphrase Elsewhere"),
        Some("win.testing-change-passphrase"),
    );
    section.append(Some("Hold Loading"), Some("win.testing-hold-loading"));
    let menu = gio::Menu::new();
    menu.append_section(Some("Testing"), &section);
    menu
}
