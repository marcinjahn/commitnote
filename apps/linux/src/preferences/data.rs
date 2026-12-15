use adw::prelude::*;
use commitnote_core_api::settings::{DataCopy, SettingsCopy};
use gtk4::{self as gtk, glib};
use libadwaita as adw;

const TOAST_TIMEOUT_SECONDS: u32 = 4;

pub(super) struct Data {
    pub(super) group: adw::PreferencesGroup,
    export: adw::ButtonRow,
    import: adw::ButtonRow,
    change_passphrase: adw::ButtonRow,
    delete_all_data: adw::ButtonRow,
    copy: DataCopy,
}

impl Data {
    pub(super) fn new(copy: &SettingsCopy) -> Self {
        let group = adw::PreferencesGroup::builder()
            .title(glib::markup_escape_text(&copy.sections.data_security))
            .build();
        let export = export_row(copy);
        let import = import_row(copy);
        group.add(&export);
        group.add(&import);
        let change_passphrase = change_passphrase_row(copy);
        group.add(&change_passphrase);
        let delete_all_data = delete_all_data_row(copy);
        group.add(&delete_all_data);
        Self {
            group,
            export,
            import,
            change_passphrase,
            delete_all_data,
            copy: copy.data.clone(),
        }
    }

    /// Adds the notes repo ID row directly before the change passphrase row. Copying confirms
    /// with a toast in `dialog`.
    pub(super) fn show_notes_repo_id(&self, id: &str, dialog: &adw::PreferencesDialog) {
        self.group.remove(&self.change_passphrase);
        self.group.remove(&self.delete_all_data);
        self.group.add(&notes_repo_id_row(&self.copy, id, dialog));
        self.group.add(&self.change_passphrase);
        self.group.add(&self.delete_all_data);
    }

    pub(super) fn show_export(&self, exporting: bool) {
        self.export.set_title(if exporting {
            &self.copy.exporting_label
        } else {
            &self.copy.export_label
        });
    }

    pub(super) fn show_import(&self, importing: bool) {
        self.import.set_title(if importing {
            &self.copy.importing_label
        } else {
            &self.copy.import_label
        });
    }
}

fn export_row(copy: &SettingsCopy) -> adw::ButtonRow {
    adw::ButtonRow::builder()
        .name("settings-export")
        .title(&copy.data.export_label)
        .action_name("win.export-notes")
        .build()
}

fn import_row(copy: &SettingsCopy) -> adw::ButtonRow {
    adw::ButtonRow::builder()
        .name("settings-import")
        .title(&copy.data.import_label)
        .action_name("win.import-notes")
        .build()
}

fn change_passphrase_row(copy: &SettingsCopy) -> adw::ButtonRow {
    adw::ButtonRow::builder()
        .name("settings-change-passphrase")
        .title(&copy.data.change_passphrase_label)
        .action_name("win.change-passphrase")
        .build()
}

fn delete_all_data_row(copy: &SettingsCopy) -> adw::ButtonRow {
    adw::ButtonRow::builder()
        .name("settings-delete-all-data")
        .title(&copy.data.delete_all_data_label)
        .action_name("win.delete-all-data")
        .css_classes(["destructive-action"])
        .build()
}

fn notes_repo_id_row(copy: &DataCopy, id: &str, dialog: &adw::PreferencesDialog) -> adw::ActionRow {
    let row = adw::ActionRow::builder()
        .name("preferences-notes-repo-id-row")
        .title(glib::markup_escape_text(&copy.notes_repo_id_label))
        .subtitle(format!(
            "<span font_family=\"monospace\">{}</span>\n{}",
            glib::markup_escape_text(id),
            glib::markup_escape_text(&copy.notes_repo_id_hint)
        ))
        .subtitle_selectable(true)
        .subtitle_lines(0)
        .use_markup(true)
        .build();
    let button = gtk::Button::builder()
        .name("preferences-notes-repo-id-copy")
        .icon_name("edit-copy-symbolic")
        .tooltip_text(&copy.notes_repo_id_copy_label)
        .valign(gtk::Align::Center)
        .css_classes(["flat"])
        .build();
    button.update_property(&[gtk::accessible::Property::Label(
        &copy.notes_repo_id_copy_label,
    )]);
    button.connect_clicked({
        let id = id.to_owned();
        let copied = copy.notes_repo_id_copied.clone();
        let dialog = dialog.downgrade();
        move |button| {
            button.clipboard().set_text(&id);
            if let Some(dialog) = dialog.upgrade() {
                dialog.add_toast(
                    adw::Toast::builder()
                        .title(&copied)
                        .use_markup(false)
                        .timeout(TOAST_TIMEOUT_SECONDS)
                        .build(),
                );
            }
        }
    });
    row.add_suffix(&button);
    row
}
