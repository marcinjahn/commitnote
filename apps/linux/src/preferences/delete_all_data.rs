use std::cell::{Cell, RefCell};
use std::rc::Rc;

use adw::prelude::*;
use commitnote_core_api::commands::{
    DataDeletionConfirmationCopy, DataDeletionFormView, DataDeletionMessageCopy,
};
use gtk4::{self as gtk, glib};
use libadwaita as adw;

use super::dialog_parts::{action_button, group, passphrase_entry, stage_box, text_label};
use crate::a11y::label_loading;
use crate::model::{AppModel, DataDeletionStage};
use crate::pages::secret_text;
use crate::window::host_dialog_toasts;

const FORM: &str = "form";
const WORKING: &str = "working";
const MESSAGE: &str = "message";

fn page_name(stage: &DataDeletionStage) -> Option<&'static str> {
    match stage {
        DataDeletionStage::Form => Some(FORM),
        DataDeletionStage::Working => Some(WORKING),
        DataDeletionStage::Retry { .. } | DataDeletionStage::ConfirmAnyway { .. } => Some(MESSAGE),
        DataDeletionStage::Done => None,
    }
}

/// Presents the data deletion the model holds over `anchor`, following it until it is over or
/// forgotten. `None` when no deletion is open.
pub fn present(model: &AppModel, anchor: &impl IsA<gtk::Widget>) -> Option<adw::Dialog> {
    let deletion = model.data_deletion()?;
    Some(match &*deletion.form {
        DataDeletionFormView::ByApp { copy } => Confirmation::present(model, anchor, copy),
        DataDeletionFormView::ByUser { copy } => present_message(model, anchor, copy),
    })
}

fn frame(name: &str, title: &str, content: &gtk::Box) -> (adw::Dialog, adw::ToastOverlay) {
    content.set_margin_top(12);
    content.set_margin_bottom(24);
    content.set_margin_start(12);
    content.set_margin_end(12);
    let scroller = gtk::ScrolledWindow::builder()
        .hscrollbar_policy(gtk::PolicyType::Never)
        .propagate_natural_height(true)
        .child(
            &adw::Clamp::builder()
                .maximum_size(560)
                .child(content)
                .build(),
        )
        .build();
    let toolbar = adw::ToolbarView::new();
    toolbar.add_top_bar(&adw::HeaderBar::new());
    toolbar.set_content(Some(&scroller));
    let toasts = adw::ToastOverlay::new();
    toasts.set_child(Some(&toolbar));

    let dialog = adw::Dialog::builder()
        .name(name)
        .title(title)
        .content_width(520)
        .child(&toasts)
        .build();
    (dialog, toasts)
}

fn column() -> gtk::Box {
    gtk::Box::builder()
        .orientation(gtk::Orientation::Vertical)
        .spacing(24)
        .build()
}

fn actions() -> gtk::Box {
    gtk::Box::builder()
        .orientation(gtk::Orientation::Vertical)
        .spacing(12)
        .halign(gtk::Align::Center)
        .build()
}

fn body_group(paragraphs: &[String]) -> adw::PreferencesGroup {
    let body = gtk::Box::builder()
        .orientation(gtk::Orientation::Vertical)
        .spacing(12)
        .build();
    for paragraph in paragraphs {
        body.append(&text_label(None, paragraph));
    }
    let body_group = group(None, None);
    body_group.add(&body);
    body_group
}

fn window_of(anchor: &impl IsA<gtk::Widget>) -> glib::WeakRef<gtk::Window> {
    anchor
        .as_ref()
        .root()
        .and_downcast::<gtk::Window>()
        .map(|window| window.downgrade())
        .unwrap_or_default()
}

/// Keeps `dialog` in step with the model: it closes once the model forgets the deletion.
fn follow_model(model: &AppModel, dialog: &adw::Dialog, refresh: impl Fn() + 'static) {
    let handler = RefCell::new(Some(model.connect_data_deletion_changed({
        let dialog = dialog.downgrade();
        move |model| {
            if model.data_deletion().is_none() {
                if let Some(dialog) = dialog.upgrade() {
                    dialog.force_close();
                }
                return;
            }
            refresh();
        }
    })));
    dialog.connect_closed({
        let model = model.clone();
        move |_| {
            if let Some(handler) = handler.take() {
                model.disconnect(handler);
            }
            model.dismiss_data_deletion();
        }
    });
}

fn present_message(
    model: &AppModel,
    anchor: &impl IsA<gtk::Widget>,
    copy: &DataDeletionMessageCopy,
) -> adw::Dialog {
    let content = column();
    content.append(&body_group(&copy.body));
    let close = action_button("delete-all-data-close", &copy.close_label, "flat");
    let log_out = action_button(
        "delete-all-data-log-out",
        &copy.log_out_label,
        "destructive-action",
    );
    let buttons = actions();
    for button in [&close, &log_out] {
        button.set_visible(true);
        buttons.append(button);
    }
    content.append(&buttons);

    let (dialog, toasts) = frame("delete-all-data-dialog", &copy.title, &content);
    close.connect_clicked({
        let dialog = dialog.downgrade();
        move |_| {
            if let Some(dialog) = dialog.upgrade() {
                dialog.close();
            }
        }
    });
    log_out.connect_clicked({
        let dialog = dialog.downgrade();
        let window = window_of(anchor);
        move |_| {
            if let Some(dialog) = dialog.upgrade() {
                dialog.force_close();
            }
            if let Some(window) = window.upgrade() {
                window.activate_action("win.log-out", None).ok();
            }
        }
    });
    follow_model(model, &dialog, || {});

    host_dialog_toasts(anchor, &dialog, &toasts);
    dialog.present(Some(anchor));
    close.grab_focus();
    dialog
}

struct Confirmation {
    model: AppModel,
    copy: DataDeletionConfirmationCopy,
    dialog: adw::Dialog,
    stack: gtk::Stack,
    passphrase: gtk::PasswordEntry,
    message: gtk::Label,
    error: gtk::Label,
    confirm: gtk::Button,
    retry: gtk::Button,
    anyway: gtk::Button,
    cancel: gtk::Button,
    open: Cell<bool>,
}

impl Confirmation {
    fn present(
        model: &AppModel,
        anchor: &impl IsA<gtk::Widget>,
        copy: &DataDeletionConfirmationCopy,
    ) -> adw::Dialog {
        let stack = gtk::Stack::builder()
            .transition_type(gtk::StackTransitionType::Crossfade)
            .vhomogeneous(false)
            .build();
        let passphrase = form_page(&stack, copy);
        working_page(&stack, &copy.working_label);
        let message = message_page(&stack);

        let error = gtk::Label::builder()
            .name("delete-all-data-error")
            .accessible_role(gtk::AccessibleRole::Alert)
            .css_classes(["error"])
            .xalign(0.0)
            .wrap(true)
            .visible(false)
            .build();
        let confirm = action_button(
            "delete-all-data-confirm",
            &copy.confirm_label,
            "destructive-action",
        );
        let retry = action_button("delete-all-data-retry", "", "suggested-action");
        let anyway = action_button("delete-all-data-anyway", "", "destructive-action");
        let cancel = action_button("delete-all-data-cancel", &copy.cancel_label, "flat");
        let buttons = actions();
        for button in [&confirm, &retry, &anyway, &cancel] {
            buttons.append(button);
        }

        let content = column();
        content.append(&stack);
        content.append(&error);
        content.append(&buttons);
        let (dialog, toasts) = frame("delete-all-data-dialog", &copy.title, &content);

        let state = Rc::new(Self {
            model: model.clone(),
            copy: copy.clone(),
            dialog: dialog.clone(),
            stack,
            passphrase,
            message,
            error,
            confirm,
            retry,
            anyway,
            cancel,
            open: Cell::new(true),
        });
        state.connect();
        state.refresh();

        host_dialog_toasts(anchor, &dialog, &toasts);
        dialog.present(Some(anchor));
        state.passphrase.grab_focus();
        dialog
    }

    fn connect(self: &Rc<Self>) {
        follow_model(&self.model, &self.dialog, {
            let state = Rc::downgrade(self);
            move || {
                if let Some(state) = state.upgrade() {
                    state.refresh();
                }
            }
        });
        let owner = RefCell::new(Some(self.clone()));
        self.dialog.connect_closed(move |_| {
            if let Some(state) = owner.take() {
                state.closed();
            }
        });
        self.passphrase.connect_changed({
            let state = Rc::downgrade(self);
            move |_| {
                if let Some(state) = state.upgrade() {
                    state.show_confirm();
                }
            }
        });
        self.passphrase.connect_activate({
            let state = Rc::downgrade(self);
            move |_| {
                if let Some(state) = state.upgrade() {
                    state.submit();
                }
            }
        });
        self.on_click(&self.confirm, Self::submit);
        self.on_click(&self.retry, Self::proceed);
        self.on_click(&self.anyway, Self::proceed);
        self.on_click(&self.cancel, |state| {
            state.dialog.close();
        });
    }

    fn on_click(self: &Rc<Self>, button: &gtk::Button, run: impl Fn(&Rc<Self>) + 'static) {
        button.connect_clicked({
            let state = Rc::downgrade(self);
            move |_| {
                if let Some(state) = state.upgrade() {
                    run(&state);
                }
            }
        });
    }

    fn refresh(&self) {
        if !self.open.get() {
            return;
        }
        let Some(deletion) = self.model.data_deletion() else {
            return;
        };
        let Some(page) = page_name(&deletion.stage) else {
            self.dialog.force_close();
            return;
        };
        self.dialog.set_can_close(deletion.can_close());
        match &deletion.stage {
            DataDeletionStage::Retry {
                message,
                retry_label,
                cancel_label,
            } => {
                self.message.set_label(message);
                self.retry.set_label(retry_label);
                self.cancel.set_label(cancel_label);
            }
            DataDeletionStage::ConfirmAnyway {
                message,
                confirm_label,
                cancel_label,
            } => {
                self.message.set_label(message);
                self.anyway.set_label(confirm_label);
                self.cancel.set_label(cancel_label);
            }
            DataDeletionStage::Form => self.cancel.set_label(&self.copy.cancel_label),
            DataDeletionStage::Working | DataDeletionStage::Done => {}
        }
        let page_changed = self.stack.visible_child_name().as_deref() != Some(page);
        self.stack.set_visible_child_name(page);

        self.error
            .set_label(deletion.error.as_deref().unwrap_or_default());
        self.error
            .set_visible(deletion.error.is_some() && page != WORKING);

        self.confirm.set_visible(page == FORM);
        self.retry
            .set_visible(matches!(deletion.stage, DataDeletionStage::Retry { .. }));
        self.anyway.set_visible(matches!(
            deletion.stage,
            DataDeletionStage::ConfirmAnyway { .. }
        ));
        self.cancel.set_visible(page != WORKING);
        self.show_confirm();

        if page_changed {
            match page {
                FORM => {
                    self.passphrase.grab_focus();
                }
                MESSAGE => {
                    if let Some(button) = [&self.retry, &self.anyway]
                        .into_iter()
                        .find(|button| button.is_visible())
                    {
                        button.grab_focus();
                    }
                }
                _ => {}
            }
        }
        if deletion.clear_passphrase_requested {
            self.passphrase.set_text("");
            self.passphrase.grab_focus();
            self.model.acknowledge_clear_data_deletion_passphrase();
        }
    }

    fn show_confirm(&self) {
        self.confirm
            .set_sensitive(!self.passphrase.text().is_empty());
    }

    fn submit(self: &Rc<Self>) {
        if self.passphrase.text().is_empty() {
            return;
        }
        let passphrase = secret_text(&self.passphrase);
        let model = self.model.clone();
        glib::spawn_future_local(async move { model.start_data_deletion(passphrase).await });
    }

    fn proceed(self: &Rc<Self>) {
        let model = self.model.clone();
        glib::spawn_future_local(async move { model.continue_data_deletion().await });
    }

    fn closed(&self) {
        self.open.set(false);
        self.passphrase.set_text("");
    }
}

fn form_page(stack: &gtk::Stack, copy: &DataDeletionConfirmationCopy) -> gtk::PasswordEntry {
    let page = stage_box();
    page.append(&body_group(&copy.body));

    let warning = text_label(Some("delete-all-data-warning"), &copy.warning);
    warning.add_css_class("error");
    let warning_group = group(None, None);
    warning_group.add(&warning);
    page.append(&warning_group);

    let export = gtk::Button::builder()
        .name("delete-all-data-export")
        .label(&copy.export_label)
        .action_name("win.export-notes")
        .css_classes(["pill"])
        .halign(gtk::Align::Center)
        .build();
    page.append(&export);

    let passphrase = passphrase_entry("delete-all-data-passphrase", &copy.passphrase_label);
    let prompt = gtk::Box::builder()
        .orientation(gtk::Orientation::Vertical)
        .spacing(12)
        .build();
    prompt.append(&text_label(None, &copy.passphrase_prompt));
    prompt.append(&passphrase);
    let prompt_group = group(None, None);
    prompt_group.add(&prompt);
    page.append(&prompt_group);

    stack.add_named(&page, Some(FORM));
    passphrase
}

fn working_page(stack: &gtk::Stack, working_label: &str) {
    let page = stage_box();
    page.set_margin_top(24);
    page.set_halign(gtk::Align::Center);
    let spinner = adw::Spinner::builder()
        .width_request(32)
        .height_request(32)
        .build();
    label_loading(&spinner);
    let label = text_label(Some("delete-all-data-working-message"), working_label);
    label.set_xalign(0.5);
    label.set_justify(gtk::Justification::Center);
    page.append(&spinner);
    page.append(&label);
    stack.add_named(&page, Some(WORKING));
}

fn message_page(stack: &gtk::Stack) -> gtk::Label {
    let page = stage_box();
    let message = text_label(Some("delete-all-data-message"), "");
    let message_group = group(None, None);
    message_group.add(&message);
    page.append(&message_group);
    stack.add_named(&page, Some(MESSAGE));
    message
}
