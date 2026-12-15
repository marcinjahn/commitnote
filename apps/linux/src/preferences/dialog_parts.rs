use adw::prelude::*;
use gtk4::{self as gtk, glib};
use libadwaita as adw;

pub(super) fn group(title: Option<&str>, description: Option<&str>) -> adw::PreferencesGroup {
    let group = adw::PreferencesGroup::new();
    if let Some(title) = title {
        group.set_title(&glib::markup_escape_text(title));
    }
    if let Some(description) = description {
        group.set_description(Some(&glib::markup_escape_text(description)));
    }
    group
}

pub(super) fn text_label(name: Option<&str>, text: &str) -> gtk::Label {
    let label = gtk::Label::builder()
        .label(text)
        .xalign(0.0)
        .wrap(true)
        .build();
    if let Some(name) = name {
        label.set_widget_name(name);
    }
    label
}

pub(super) fn passphrase_entry(name: &str, label: &str) -> gtk::PasswordEntry {
    let entry = gtk::PasswordEntry::builder()
        .name(name)
        .show_peek_icon(true)
        .build();
    entry.update_property(&[gtk::accessible::Property::Label(label)]);
    entry
}

pub(super) fn action_button(name: &str, label: &str, style: &str) -> gtk::Button {
    gtk::Button::builder()
        .name(name)
        .label(label)
        .css_classes(["pill", style])
        .visible(false)
        .build()
}

pub(super) fn stage_box() -> gtk::Box {
    gtk::Box::builder()
        .orientation(gtk::Orientation::Vertical)
        .spacing(24)
        .build()
}
