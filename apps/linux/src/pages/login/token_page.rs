use std::cell::{Cell, OnceCell, RefCell};
use std::future::Future;

use adw::prelude::*;
use adw::subclass::prelude::*;
use commitnote_core_api::Secret;
use commitnote_core_api::shapes::ProviderView;
use gtk4::{self as gtk, glib};
use libadwaita as adw;

use super::open_uri;
use super::text::{
    BLANK_TOKEN_MESSAGE, LISTING_MESSAGE, NEW_REPOSITORY_NOTE, NEW_REPOSITORY_PHRASE,
    NotesRepoMode, draft_token, is_blank, linked_markup, preferred_provider_index,
    progress_message, provider_group_label, provider_id, tagline, token_error_text,
    token_link_text, uses_notes_repo_id,
};
use crate::a11y;
use crate::config;
use crate::model::{AppModel, GENERIC_ERROR_MESSAGE, RetryReason, UnlockError};
use crate::pages::unlock::StrengthMeter;
use crate::pages::unlock::forms::{validate_create_notes_repo, validate_open_notes_repo};
use crate::pages::{secret_text, set_secret_text};

mod imp {
    use super::*;

    #[derive(Debug, Default, gtk::CompositeTemplate)]
    #[template(resource = "/io/github/marcinjahn/commitnote/ui/token-page.ui")]
    pub struct TokenPage {
        pub(super) model: OnceCell<AppModel>,
        pub(super) providers: RefCell<Vec<ProviderView>>,
        pub(super) busy: Cell<bool>,
        pub(super) loading_handler: RefCell<Option<glib::SignalHandlerId>>,
        #[template_child]
        pub(super) app_icon: TemplateChild<gtk::Image>,
        #[template_child]
        pub(super) tagline_label: TemplateChild<gtk::Label>,
        #[template_child]
        pub(super) notice_label: TemplateChild<gtk::Label>,
        #[template_child]
        pub(super) provider_group: TemplateChild<adw::PreferencesGroup>,
        #[template_child]
        pub(super) provider_toggle: TemplateChild<adw::ToggleGroup>,
        #[template_child]
        pub(super) token_group: TemplateChild<adw::PreferencesGroup>,
        #[template_child]
        pub(super) token_row: TemplateChild<adw::PasswordEntryRow>,
        #[template_child]
        pub(super) error_label: TemplateChild<gtk::Label>,
        #[template_child]
        pub(super) token_link: TemplateChild<gtk::Label>,
        #[template_child]
        pub(super) repository_note: TemplateChild<gtk::Label>,
        #[template_child]
        pub(super) progress_box: TemplateChild<gtk::Box>,
        #[template_child]
        pub(super) progress_label: TemplateChild<gtk::Label>,
        #[template_child]
        pub(super) continue_button: TemplateChild<gtk::Button>,
        #[template_child]
        pub(super) notes_repo_group: TemplateChild<gtk::Box>,
        #[template_child]
        pub(super) notes_repo_mode_toggle: TemplateChild<adw::ToggleGroup>,
        #[template_child]
        pub(super) create_box: TemplateChild<gtk::Box>,
        #[template_child]
        pub(super) create_passphrase_row: TemplateChild<adw::PasswordEntryRow>,
        #[template_child]
        pub(super) create_strength_meter: TemplateChild<StrengthMeter>,
        #[template_child]
        pub(super) create_repeat_row: TemplateChild<adw::PasswordEntryRow>,
        #[template_child]
        pub(super) open_box: TemplateChild<gtk::Box>,
        #[template_child]
        pub(super) open_id_row: TemplateChild<adw::EntryRow>,
        #[template_child]
        pub(super) open_passphrase_row: TemplateChild<adw::PasswordEntryRow>,
        #[template_child]
        pub(super) notes_repo_remember_row: TemplateChild<adw::SwitchRow>,
        #[template_child]
        pub(super) notes_repo_error_label: TemplateChild<gtk::Label>,
        #[template_child]
        pub(super) notes_repo_progress_box: TemplateChild<gtk::Box>,
        #[template_child]
        pub(super) notes_repo_progress_label: TemplateChild<gtk::Label>,
        #[template_child]
        pub(super) notes_repo_button: TemplateChild<gtk::Button>,
    }

    #[glib::object_subclass]
    impl ObjectSubclass for TokenPage {
        const NAME: &'static str = "CommitnoteTokenPage";
        type Type = super::TokenPage;
        type ParentType = adw::NavigationPage;

        fn class_init(klass: &mut Self::Class) {
            StrengthMeter::ensure_type();
            klass.bind_template();
        }

        fn instance_init(obj: &glib::subclass::InitializingObject<Self>) {
            obj.init_template();
        }
    }

    impl ObjectImpl for TokenPage {
        fn dispose(&self) {
            if let (Some(model), Some(id)) = (self.model.get(), self.loading_handler.take()) {
                model.disconnect(id);
            }
        }
    }
    impl WidgetImpl for TokenPage {}
    impl NavigationPageImpl for TokenPage {}
}

glib::wrapper! {
    pub struct TokenPage(ObjectSubclass<imp::TokenPage>)
        @extends adw::NavigationPage, gtk::Widget,
        @implements gtk::Accessible, gtk::Buildable, gtk::ConstraintTarget;
}

impl TokenPage {
    pub fn new(model: &AppModel) -> Self {
        let page: Self = glib::Object::new();
        let _ = page.imp().model.set(model.clone());
        page.populate();
        page.connect_signals();
        if let Some(message) = model.token_page_error() {
            page.show_error(&message);
        }
        if let Some(notice) = model.login_notice() {
            page.show_notice(&notice);
        }
        page
    }

    fn model(&self) -> AppModel {
        self.imp()
            .model
            .get()
            .expect("the model is set on construction")
            .clone()
    }

    fn populate(&self) {
        let imp = self.imp();
        let model = self.model();
        imp.app_icon
            .set_icon_name(Some(&format!("{}-symbolic", config::APP_ID)));

        let providers = model.providers();
        let group_label = provider_group_label(&providers);
        imp.provider_group.set_title(group_label);
        imp.provider_toggle
            .upcast_ref::<gtk::Widget>()
            .update_property(&[gtk::accessible::Property::Label(group_label)]);
        for provider in &providers {
            let toggle = adw::Toggle::builder()
                .name(provider_id(provider.id))
                .label(provider.name.as_str())
                .build();
            imp.provider_toggle.add(toggle);
        }
        imp.provider_group.set_visible(providers.len() > 1);

        let ids: Vec<&str> = providers
            .iter()
            .map(|provider| provider_id(provider.id))
            .collect();
        let draft = model.login_draft();
        let last_provider = model.last_provider();
        let index =
            preferred_provider_index(&ids, [last_provider.as_deref(), draft.provider.as_deref()])
                .unwrap_or(0);
        if let Some(&id) = ids.get(index) {
            imp.provider_toggle.set_active_name(Some(id));
            let token = draft_token(
                draft.provider.as_deref(),
                draft.token.as_ref().map(Secret::expose),
                id,
            );
            set_secret_text(&*imp.token_row, token);
        }
        imp.providers.replace(providers);
        for mode in [NotesRepoMode::Create, NotesRepoMode::Open] {
            imp.notes_repo_mode_toggle.add(
                adw::Toggle::builder()
                    .name(mode.name())
                    .label(mode.toggle_label())
                    .build(),
            );
        }
        imp.create_strength_meter
            .follow(&*imp.create_passphrase_row, &model, "");
        self.show_provider_details();
    }

    fn connect_signals(&self) {
        let imp = self.imp();

        imp.provider_toggle.connect_active_name_notify({
            let page = self.downgrade();
            move |_| {
                if let Some(page) = page.upgrade() {
                    page.provider_changed();
                }
            }
        });
        imp.token_row.connect_changed({
            let page = self.downgrade();
            move |_| {
                if let Some(page) = page.upgrade() {
                    page.token_edited();
                }
            }
        });
        imp.token_row.connect_entry_activated({
            let page = self.downgrade();
            move |_| {
                if let Some(page) = page.upgrade() {
                    page.submit();
                }
            }
        });
        imp.continue_button.connect_clicked({
            let page = self.downgrade();
            move |_| {
                if let Some(page) = page.upgrade() {
                    page.submit();
                }
            }
        });
        imp.notes_repo_mode_toggle.connect_active_name_notify({
            let page = self.downgrade();
            move |_| {
                if let Some(page) = page.upgrade() {
                    page.notes_repo_mode_changed();
                }
            }
        });
        imp.create_passphrase_row.connect_entry_activated({
            let page = self.downgrade();
            move |_| {
                if let Some(page) = page.upgrade() {
                    page.imp().create_repeat_row.grab_focus();
                }
            }
        });
        for row in [
            imp.open_id_row.upcast_ref::<gtk::Editable>(),
            imp.open_passphrase_row.upcast_ref::<gtk::Editable>(),
        ] {
            row.connect_changed({
                let page = self.downgrade();
                move |_| {
                    if let Some(page) = page.upgrade() {
                        page.refresh_notes_repo_button();
                    }
                }
            });
        }
        imp.open_id_row.connect_entry_activated({
            let page = self.downgrade();
            move |_| {
                if let Some(page) = page.upgrade() {
                    page.imp().open_passphrase_row.grab_focus();
                }
            }
        });
        for row in [&*imp.create_repeat_row, &*imp.open_passphrase_row] {
            row.connect_entry_activated({
                let page = self.downgrade();
                move |_| {
                    if let Some(page) = page.upgrade() {
                        page.submit_notes_repo();
                    }
                }
            });
        }
        imp.notes_repo_button.connect_clicked({
            let page = self.downgrade();
            move |_| {
                if let Some(page) = page.upgrade() {
                    page.submit_notes_repo();
                }
            }
        });
        for label in [&*imp.token_link, &*imp.repository_note] {
            label.connect_activate_link(|label, uri| {
                open_uri(label, uri);
                glib::Propagation::Stop
            });
        }
        let handler = self.model().connect_loading_message_changed({
            let page = self.downgrade();
            move |_| {
                if let Some(page) = page.upgrade()
                    && page.imp().busy.get()
                {
                    page.refresh_progress();
                }
            }
        });
        imp.loading_handler.replace(Some(handler));
        self.connect_shown(|page| {
            page.focus_first_field();
            let notice = page.imp().notice_label.get();
            if notice.is_visible() {
                a11y::announce(
                    &notice,
                    &notice.label(),
                    gtk::AccessibleAnnouncementPriority::Medium,
                );
            }
            let label = page.active_error_label();
            if label.is_visible() {
                a11y::announce(
                    &label,
                    &label.label(),
                    gtk::AccessibleAnnouncementPriority::High,
                );
            }
        });
    }

    fn selected_provider(&self) -> Option<ProviderView> {
        let imp = self.imp();
        let active = imp.provider_toggle.active_name()?;
        imp.providers
            .borrow()
            .iter()
            .find(|provider| provider_id(provider.id) == active)
            .cloned()
    }

    fn notes_repo_mode(&self) -> NotesRepoMode {
        self.imp()
            .notes_repo_mode_toggle
            .active_name()
            .and_then(|name| NotesRepoMode::from_name(&name))
            .unwrap_or(NotesRepoMode::Create)
    }

    fn show_provider_details(&self) {
        let imp = self.imp();
        let provider = self.selected_provider();
        imp.tagline_label.set_label(tagline(provider.as_ref()));
        let notes_repo = provider.as_ref().is_some_and(uses_notes_repo_id);
        imp.token_group.set_visible(!notes_repo);
        imp.continue_button.set_visible(!notes_repo);
        imp.notes_repo_group.set_visible(notes_repo);
        if notes_repo && let Some(provider) = &provider {
            let mode = NotesRepoMode::default_for(
                provider_id(provider.id),
                self.model().last_provider().as_deref(),
            );
            imp.notes_repo_mode_toggle
                .set_active_name(Some(mode.name()));
            self.show_notes_repo_mode();
        }
        let login = provider.as_ref().and_then(ProviderView::access_token_login);
        imp.token_link.set_visible(login.is_some());
        imp.repository_note.set_visible(login.is_some());
        let (Some(provider), Some(login)) = (&provider, login) else {
            imp.token_group.set_description(None);
            return;
        };
        imp.token_group
            .set_description(Some(&glib::markup_escape_text(login.access_token_hint)));
        let link_text = token_link_text(&provider.name);
        imp.token_link.set_markup(&linked_markup(
            &link_text,
            &link_text,
            login.access_token_creation_url,
        ));
        imp.repository_note.set_markup(&linked_markup(
            NEW_REPOSITORY_NOTE,
            NEW_REPOSITORY_PHRASE,
            login.repository_creation_url,
        ));
    }

    fn provider_changed(&self) {
        let imp = self.imp();
        self.clear_error();
        self.show_provider_details();
        imp.token_row.set_text("");
        self.clear_notes_repo_passphrases();
        if let Some(provider) = self.selected_provider() {
            self.model()
                .set_login_draft(provider_id(provider.id), Secret::new(""));
        }
        self.focus_first_field();
    }

    fn notes_repo_mode_changed(&self) {
        self.clear_error();
        self.clear_notes_repo_passphrases();
        self.show_notes_repo_mode();
        self.focus_first_field();
    }

    fn show_notes_repo_mode(&self) {
        let imp = self.imp();
        let mode = self.notes_repo_mode();
        imp.create_box.set_visible(mode == NotesRepoMode::Create);
        imp.open_box.set_visible(mode == NotesRepoMode::Open);
        imp.notes_repo_button.set_label(mode.button_label());
        self.refresh_notes_repo_button();
    }

    /// Opening needs both fields filled; the button stays disabled until then.
    fn refresh_notes_repo_button(&self) {
        let imp = self.imp();
        let ready = match self.notes_repo_mode() {
            NotesRepoMode::Create => true,
            NotesRepoMode::Open => validate_open_notes_repo(
                &imp.open_id_row.text(),
                secret_text(&*imp.open_passphrase_row).expose(),
            ),
        };
        imp.notes_repo_button
            .set_sensitive(ready && !imp.busy.get());
    }

    fn clear_notes_repo_passphrases(&self) {
        let imp = self.imp();
        for row in [
            &*imp.create_passphrase_row,
            &*imp.create_repeat_row,
            &*imp.open_passphrase_row,
        ] {
            row.set_text("");
        }
    }

    fn focus_first_field(&self) {
        let imp = self.imp();
        if imp.notes_repo_group.is_visible() {
            match self.notes_repo_mode() {
                NotesRepoMode::Create => imp.create_passphrase_row.grab_focus(),
                NotesRepoMode::Open => imp.open_id_row.grab_focus(),
            };
        } else {
            imp.token_row.grab_focus();
        }
    }

    fn token_edited(&self) {
        self.clear_error();
        if let Some(provider) = self.selected_provider() {
            self.model().set_login_draft(
                provider_id(provider.id),
                secret_text(&*self.imp().token_row),
            );
        }
    }

    fn active_error_label(&self) -> gtk::Label {
        let imp = self.imp();
        if imp.notes_repo_group.is_visible() {
            imp.notes_repo_error_label.get()
        } else {
            imp.error_label.get()
        }
    }

    fn show_error(&self, message: &str) {
        let label = self.active_error_label();
        label.set_label(message);
        label.set_visible(true);
        if label.root().is_some() {
            a11y::announce(&label, message, gtk::AccessibleAnnouncementPriority::High);
        }
    }

    fn show_notice(&self, notice: &str) {
        let label = &self.imp().notice_label;
        label.set_label(notice);
        label.set_visible(true);
    }

    fn clear_notice(&self) {
        let label = &self.imp().notice_label;
        label.set_visible(false);
        label.set_label("");
        self.model().clear_login_notice();
    }

    fn clear_error(&self) {
        let imp = self.imp();
        for label in [&*imp.error_label, &*imp.notes_repo_error_label] {
            label.set_visible(false);
            label.set_label("");
        }
        imp.open_id_row.remove_css_class("error");
    }

    fn refresh_progress(&self) {
        let imp = self.imp();
        let message = self.model().loading_message();
        imp.progress_label
            .set_label(&progress_message(message.clone(), LISTING_MESSAGE));
        imp.notes_repo_progress_label.set_label(&progress_message(
            message,
            self.notes_repo_mode().progress_fallback(),
        ));
    }

    fn set_busy(&self, busy: bool) {
        let imp = self.imp();
        imp.busy.set(busy);
        imp.token_row.set_sensitive(!busy);
        imp.continue_button.set_sensitive(!busy);
        imp.provider_toggle.set_sensitive(!busy);
        imp.progress_box
            .set_visible(busy && !imp.notes_repo_group.is_visible());
        imp.notes_repo_mode_toggle.set_sensitive(!busy);
        imp.create_passphrase_row.set_sensitive(!busy);
        imp.create_repeat_row.set_sensitive(!busy);
        imp.open_id_row.set_sensitive(!busy);
        imp.open_passphrase_row.set_sensitive(!busy);
        imp.notes_repo_remember_row.set_sensitive(!busy);
        self.refresh_notes_repo_button();
        imp.notes_repo_progress_box
            .set_visible(busy && imp.notes_repo_group.is_visible());
        if busy {
            self.refresh_progress();
        }
    }

    fn submit(&self) {
        let imp = self.imp();
        if imp.busy.get() {
            return;
        }
        let token = secret_text(&*imp.token_row);
        if is_blank(token.expose()) {
            self.show_error(BLANK_TOKEN_MESSAGE);
            imp.token_row.grab_focus();
            return;
        }
        let Some(provider) = self.selected_provider() else {
            self.show_error(GENERIC_ERROR_MESSAGE);
            return;
        };
        self.clear_error();
        self.clear_notice();
        self.set_busy(true);
        let model = self.model();
        let page = self.downgrade();
        glib::spawn_future_local(async move {
            let result = model.submit_token(provider_id(provider.id), token).await;
            let Some(page) = page.upgrade() else {
                return;
            };
            page.set_busy(false);
            if let Err(error) = result {
                page.show_error(&token_error_text(&error, &provider.name));
                page.imp().token_row.grab_focus();
            }
        });
    }

    fn submit_notes_repo(&self) {
        let imp = self.imp();
        if imp.busy.get() {
            return;
        }
        let Some(provider) = self.selected_provider() else {
            self.show_error(GENERIC_ERROR_MESSAGE);
            return;
        };
        let provider = provider_id(provider.id);
        let remember = imp.notes_repo_remember_row.is_active();
        let model = self.model();
        match self.notes_repo_mode() {
            NotesRepoMode::Create => {
                let passphrase = secret_text(&*imp.create_passphrase_row);
                let repeated = secret_text(&*imp.create_repeat_row);
                if let Err(message) =
                    validate_create_notes_repo(passphrase.expose(), repeated.expose())
                {
                    self.show_error(message);
                    return;
                }
                drop(repeated);
                self.log_in_to_notes_repo(async move {
                    model
                        .create_notes_repo(provider, passphrase, remember)
                        .await
                });
            }
            NotesRepoMode::Open => {
                let notes_repo_id = imp.open_id_row.text();
                let passphrase = secret_text(&*imp.open_passphrase_row);
                if !validate_open_notes_repo(&notes_repo_id, passphrase.expose()) {
                    return;
                }
                self.log_in_to_notes_repo(async move {
                    model
                        .open_notes_repo(provider, &notes_repo_id, passphrase, remember)
                        .await
                });
            }
        }
    }

    fn log_in_to_notes_repo(&self, login: impl Future<Output = Result<(), UnlockError>> + 'static) {
        self.clear_error();
        self.clear_notice();
        self.set_busy(true);
        let page = self.downgrade();
        glib::spawn_future_local(async move {
            let result = login.await;
            let Some(page) = page.upgrade() else {
                return;
            };
            page.set_busy(false);
            match result {
                Ok(()) | Err(UnlockError::Routed) => page.clear_notes_repo_passphrases(),
                Err(UnlockError::Retry { message, reason }) => {
                    page.show_notes_repo_error(&message, reason);
                }
            }
        });
    }

    fn show_notes_repo_error(&self, message: &str, reason: RetryReason) {
        let imp = self.imp();
        self.show_error(message);
        match reason {
            RetryReason::UnknownNotesRepo => {
                imp.open_id_row.add_css_class("error");
                imp.open_id_row.grab_focus();
            }
            RetryReason::WrongPassphrase => {
                self.clear_notes_repo_passphrases();
                self.focus_first_passphrase_row();
            }
            RetryReason::Other => {}
        }
    }

    fn focus_first_passphrase_row(&self) {
        let imp = self.imp();
        match self.notes_repo_mode() {
            NotesRepoMode::Create => imp.create_passphrase_row.grab_focus(),
            NotesRepoMode::Open => imp.open_passphrase_row.grab_focus(),
        };
    }
}
