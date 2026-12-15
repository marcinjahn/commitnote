use adw::prelude::*;
use commitnote::file_dialogs;
use commitnote::model::Route;
use commitnote_core_api::Secret;
use gtk4 as gtk;
use libadwaita as adw;

use crate::flows::{
    NATIVE, NOTES_REPO_BUTTON, NOTES_REPO_ERROR, NOTES_REPO_MODE_TOGGLE, NOTES_URL, PASSPHRASE,
    PROVIDER_TOGGLE, SEEDED_NOTES_REPO_ID, UNLOCK_TIMEOUT, active_toggle, choose_repository,
    ensure, launch_and_log_in, log_in, open_first_note, open_seeded_notes_repo, split_view,
    submit_open_notes_repo, submit_token, unlock, wait_tree,
};
use crate::p2::focus_within;
use crate::p4::clipboard_text;
use crate::p5::{close_preferences, ensure_zip, open_preferences, zip_target};
use crate::support::{
    ALL_VARIANTS, Case, Harness, NARROW_VARIANTS, Theme, WIDE_VARIANTS, Width, descendants,
};

pub const CASES: &[Case] = &[
    ("login_unlock_tree", login_unlock_tree),
    ("remembered_restart", remembered_restart),
    ("initialize", initialize),
    ("unusable", unusable),
    ("loading", loading),
    ("read_note", read_note),
    ("narrow_navigation", narrow_navigation),
    ("key_changed", key_changed),
    ("notes_repo_gone", notes_repo_gone),
    ("local_data_removed", local_data_removed),
    (
        "native_storage_create_and_open",
        native_storage_create_and_open,
    ),
    ("native_storage_login_errors", native_storage_login_errors),
    (
        "native_storage_remembered_session_and_settings",
        native_storage_remembered_session_and_settings,
    ),
];

const EMPTY_URL: &str = "https://github.com/sample/empty";
const FOREIGN_URL: &str = "https://github.com/sample/foreign";
const NEW_PASSPHRASE: &str = "harbour lantern copper meadow violin";
const EMPTY_PASSPHRASE_MESSAGE: &str = "Enter the passphrase.";
const MISMATCH_MESSAGE: &str = "Passphrases do not match.";
const EMPTY_NEW_PASSPHRASE_MESSAGE: &str = "Create a passphrase.";
const STORAGE_GROUP_TITLE: &str = "Storage";
const NOTES_REPO_TAGLINE: &str = "Encrypted markdown notes that only you can read.";
const UNKNOWN_NOTES_REPO_MESSAGE: &str = "No notes repo has this ID. Check the ID and try again.";
const WRONG_PASSPHRASE_MESSAGE: &str = "Wrong passphrase.";
const UNKNOWN_NOTES_REPO_ID: &str = "abcd-efgh-jkmn-pqrs-tvwx-yz01-2345";
const ID_COPIED_MESSAGE: &str = "Notes repo ID copied.";
const NOTES_REPO_ID_ROW: &str = "preferences-notes-repo-id-row";
const NOTES_REPO_ID_COPY: &str = "preferences-notes-repo-id-copy";
const REMOTE_EDIT_LINE: &str = "Edited on another device";
pub(crate) const HELD_LOADING_MESSAGE: &str = "Checking repository…";

fn login_unlock_tree(h: &mut Harness) -> Result<(), String> {
    h.launch()?;
    h.wait_page("token")?;
    h.screenshots("token", ALL_VARIANTS)?;

    submit_token(h)?;
    let Route::RepositoryList { repositories } = h.route()? else {
        return Err("the token did not lead to the repository list".to_owned());
    };
    ensure(
        repositories.iter().any(|choice| choice.url == NOTES_URL),
        || "the sample repository is not listed".to_owned(),
    )?;
    h.screenshots("repositories", ALL_VARIANTS)?;

    choose_repository(h, NOTES_URL)?;
    h.wait_page("unlock")?;
    h.screenshots("unlock", ALL_VARIANTS)?;

    h.set_text("unlock-passphrase-row", "")?;
    h.click("unlock-button")?;
    h.wait("the empty passphrase message", || {
        h.label("unlock-error-label")
            .is_ok_and(|text| text == EMPTY_PASSPHRASE_MESSAGE)
    })?;

    h.set_text("unlock-passphrase-row", "not the passphrase")?;
    h.click("unlock-button")?;
    h.wait("the wrong passphrase message", || {
        h.label("unlock-error-label")
            .is_ok_and(|text| !text.is_empty() && text != EMPTY_PASSPHRASE_MESSAGE)
            && h.widget("unlock-button")
                .is_ok_and(|button| button.is_sensitive())
    })?;
    ensure(h.text("unlock-passphrase-row")?.is_empty(), || {
        "the wrong passphrase was left in the field".to_owned()
    })?;
    ensure(matches!(h.route()?, Route::Unlock { .. }), || {
        "a wrong passphrase left the unlock page".to_owned()
    })?;

    unlock(h, false)?;
    wait_tree(h)
}

fn remembered_restart(h: &mut Harness) -> Result<(), String> {
    launch_and_log_in(h, true)?;
    h.close();

    h.launch()?;
    h.wait_page_for("notes", UNLOCK_TIMEOUT)?;
    wait_tree(h)?;
    ensure(
        !h.routes_seen()
            .iter()
            .any(|route| matches!(route, Route::Token)),
        || "the remembered session asked for a token".to_owned(),
    )?;

    h.window_action("log-out")?;
    h.wait_page("token")?;
    h.close();

    h.launch()?;
    h.wait_page("token")
}

fn initialize(h: &mut Harness) -> Result<(), String> {
    h.launch()?;
    submit_token(h)?;
    choose_repository(h, EMPTY_URL)?;
    h.wait_page("initialize")?;
    h.screenshots("initialize", ALL_VARIANTS)?;

    h.resize(Width::Wide)?;
    h.set_text("init-passphrase-row", NEW_PASSPHRASE)?;
    h.wait_shown("init-strength")?;

    h.set_text("init-repeat-row", "a different passphrase")?;
    h.click("init-button")?;
    h.wait("the mismatch message", || {
        h.shown("init-error-label")
            && h.label("init-error-label")
                .is_ok_and(|text| text == MISMATCH_MESSAGE)
    })?;

    h.set_text("init-repeat-row", NEW_PASSPHRASE)?;
    h.click("init-button")?;
    h.wait_page_for("notes", UNLOCK_TIMEOUT)?;
    h.wait("the empty repository placeholder", || {
        h.stack_page("notes-tree").ok().flatten().as_deref() == Some("empty")
    })
}

fn unusable(h: &mut Harness) -> Result<(), String> {
    h.launch()?;
    submit_token(h)?;
    choose_repository(h, FOREIGN_URL)?;
    let route = h.wait_route("the unusable route", |route| {
        matches!(route, Route::Unusable { .. })
    })?;
    let Route::Unusable { outcome } = route else {
        unreachable!()
    };
    h.wait_page("unusable")?;
    h.wait("the core's error message", || {
        h.label_shown_with(&outcome.error.message)
    })?;
    h.screenshots("unusable", ALL_VARIANTS)
}

fn loading(h: &mut Harness) -> Result<(), String> {
    launch_and_log_in(h, true)?;
    h.close();

    unsafe { std::env::set_var("COMMITNOTE_TESTING_HOLD_LOADING", "1") };
    let launched = h.launch();
    let held = launched.and_then(|()| {
        h.wait_route("the held loading route", |route| {
            *route == Route::Loading { failure: None }
        })
    });
    unsafe { std::env::remove_var("COMMITNOTE_TESTING_HOLD_LOADING") };
    held?;
    h.wait_page("loading")?;
    h.wait_shown("loading-status")?;
    let model = h.model()?;
    h.wait("the held load to report its last progress", || {
        model.loading_message().as_deref() == Some(HELD_LOADING_MESSAGE)
    })?;
    h.wait_shown("loading-finish-button")?;
    h.widget("loading-finish-button")?.set_visible(false);
    h.wait("the finish button to hide", || {
        !h.shown("loading-finish-button")
    })?;
    h.screenshots(
        "loading",
        &[(Width::Narrow, Theme::Light), (Width::Wide, Theme::Dark)],
    )?;
    ensure(!h.shown("loading-finish-button"), || {
        "the finish button came back during capture".to_owned()
    })?;
    ensure(h.route()? == Route::Loading { failure: None }, || {
        "loading finished while it was held".to_owned()
    })?;
    let page = h.page("loading")?;
    ensure(page.title() == "commitnote", || {
        format!("the loading page is titled {:?}", page.title())
    })?;
    let inputs = shown_text_inputs(page.upcast_ref());
    ensure(inputs.is_empty(), || {
        format!("the loading page shows text inputs: {inputs:?}")
    })?;

    h.click("loading-new-note-button")?;
    let entry = h.widget_as::<gtk::Entry>("early-draft-name-entry")?;
    h.wait(
        "New Note to open the early draft with its name focused",
        || h.shown("early-draft-body") && focus_within(h, &entry),
    )?;

    h.window_action("testing-finish-loading")?;
    h.wait_page_for("notes", UNLOCK_TIMEOUT)?;
    wait_tree(h)
}

fn shown_text_inputs(root: &gtk::Widget) -> Vec<String> {
    descendants(root)
        .into_iter()
        .filter(|widget| {
            widget.is_mapped() && (widget.is::<gtk::Editable>() || widget.is::<gtk::TextView>())
        })
        .map(|widget| widget.widget_name().to_string())
        .collect()
}

fn read_note(h: &mut Harness) -> Result<(), String> {
    launch_and_log_in(h, false)?;
    open_first_note(h)?;

    h.window_action("testing-remote-edit")?;
    h.refresh_until("the remote edit to show", || {
        h.text_view_text("note-editor-view")
            .is_ok_and(|text| text.lines().next() == Some(REMOTE_EDIT_LINE))
    })?;

    h.session_screenshots("notes", WIDE_VARIANTS)
}

fn narrow_navigation(h: &mut Harness) -> Result<(), String> {
    launch_and_log_in(h, false)?;
    h.resize(Width::Narrow)?;
    let split = split_view(h)?;
    h.wait("the collapsed tree", || {
        split.is_collapsed() && !split.shows_content() && h.shown("notes-tree-list")
    })?;

    open_first_note(h)?;
    h.wait("the note to replace the tree", || {
        split.shows_content() && h.shown("note-title-entry")
    })?;
    let text_view = h.widget_as::<gtk::TextView>("note-editor-view")?;
    h.wait("the note text to fit its wrapped height", || {
        let width = text_view.width();
        width > 0 && {
            let (_, natural, _, _) = text_view.measure(gtk::Orientation::Vertical, width);
            text_view.height() >= natural
        }
    })?;
    h.session_screenshots("note", NARROW_VARIANTS)?;

    h.page("note")?
        .activate_action("navigation.pop", None)
        .map_err(|error| format!("cannot go back: {error}"))?;
    let model = h.model()?;
    h.wait("the tree after going back", || {
        !split.shows_content() && h.shown("notes-tree-list")
    })?;
    ensure(model.open_note_path().is_some(), || {
        "going back closed the note".to_owned()
    })?;
    h.session_screenshots("notes", NARROW_VARIANTS)?;

    let notes_page = h.page("notes")?;
    h.press_shortcut(notes_page.upcast_ref(), "F9")?;
    h.wait("F9 to show the note", || split.shows_content())?;
    h.press_shortcut(notes_page.upcast_ref(), "F9")?;
    h.wait("F9 to show the tree", || !split.shows_content())
}

fn key_changed(h: &mut Harness) -> Result<(), String> {
    launch_and_log_in(h, false)?;
    h.window_action("testing-change-passphrase")?;
    h.refresh_until("the key change to be noticed", || {
        h.route()
            .is_ok_and(|route| matches!(route, Route::KeyChanged { .. }))
    })?;
    h.wait_page("key-changed")?;
    h.session_screenshots("key-changed", ALL_VARIANTS)?;

    h.click("key-changed-log-in-again-button")?;
    h.wait_page("token")
}

fn vanish_notes_repo(h: &Harness) -> Result<(), String> {
    let model = h.model()?;
    h.run(
        "the notes repo to vanish",
        model.testing_send(
            "fake.deleteNotesRepo",
            serde_json::json!({ "notesRepoId": SEEDED_NOTES_REPO_ID }),
        ),
    )?
    .map_err(|error| error.message)?;
    h.refresh_until("the vanished notes repo to be noticed", || {
        h.route()
            .is_ok_and(|route| matches!(route, Route::NotesRepoGone { .. }))
    })?;
    h.wait_page("notes-repo-gone")
}

fn notes_repo_gone(h: &mut Harness) -> Result<(), String> {
    h.launch()?;
    open_seeded_notes_repo(h, false)?;
    vanish_notes_repo(h)?;
    let view = h
        .model()?
        .notes_repo_gone()
        .ok_or("the notes repo gone view is missing")?;
    for (name, label) in [
        ("notes-repo-gone-remove", &view.remove_label),
        ("notes-repo-gone-export", &view.export_label),
    ] {
        let shown = h.widget_as::<gtk::Button>(name)?.label();
        ensure(shown.as_deref() == Some(label.as_str()), || {
            format!("{name} does not show the core's label")
        })?;
    }
    h.session_screenshots("notes-repo-gone", ALL_VARIANTS)?;

    let (path, file) = zip_target(h)?;
    file_dialogs::testing_queue_save(file);
    h.click("notes-repo-gone-export")?;
    h.wait("the notice that notes were left out", || {
        h.shown("notes-repo-gone-notice")
    })?;
    ensure_zip(&path)?;
    let notice = h.widget_as::<gtk::Label>("notes-repo-gone-notice")?.text();
    ensure(!notice.is_empty(), || "the notice is empty".to_owned())?;

    h.click("notes-repo-gone-remove")?;
    h.wait_page("token")?;
    ensure(!h.shown("login-notice-label"), || {
        "removing the local data left a login notice".to_owned()
    })?;
    open_seeded_notes_repo(h, false)
}

/// The compact form of the seeded notes repo ID, as the host's per-device keys spell it.
const SEEDED_COMPACT_ID: &str = "7k3m9q2x5b8d4f6h1j0n3p5r7t9v";

fn has_cached_blobs(h: &Harness) -> bool {
    std::fs::read_dir(h.case_dir().join("cache/blobs"))
        .is_ok_and(|mut entries| entries.next().is_some())
}

fn has_device_settings(h: &Harness) -> bool {
    std::fs::read_to_string(h.case_dir().join("config/device-settings.json"))
        .is_ok_and(|json| json.contains(SEEDED_COMPACT_ID))
}

fn open_with_local_data(h: &Harness) -> Result<(), String> {
    open_seeded_notes_repo(h, true)?;
    h.wait("the notes repo's local data", || {
        has_cached_blobs(h) && has_device_settings(h)
    })
}

/// The session ended: nothing of the notes repo is left on disk, and a new start does not
/// resume it.
fn ensure_local_data_gone(h: &Harness, how: &str) -> Result<(), String> {
    h.wait_page("token")?;
    h.wait(&format!("the local data to be gone after {how}"), || {
        !has_cached_blobs(h) && !has_device_settings(h)
    })?;
    h.close();
    h.launch()?;
    h.wait_page("token")?;
    ensure(
        !h.routes_seen()
            .iter()
            .any(|route| matches!(route, Route::Notes)),
        || format!("a session was resumed after {how}"),
    )
}

fn local_data_removed(h: &mut Harness) -> Result<(), String> {
    h.launch()?;
    open_with_local_data(h)?;
    h.window_action("log-out")?;
    ensure_local_data_gone(h, "logging out")?;

    open_with_local_data(h)?;
    let model = h.model()?;
    h.run("the data deletion form", {
        let model = model.clone();
        async move { model.open_data_deletion().await }
    })?
    .map_err(|error| error.message)?;
    h.run("the data deletion", {
        let model = model.clone();
        async move { model.start_data_deletion(Secret::new(PASSPHRASE)).await }
    })?;
    ensure_local_data_gone(h, "deleting all data")?;

    open_with_local_data(h)?;
    vanish_notes_repo(h)?;
    h.click("notes-repo-gone-remove")?;
    ensure_local_data_gone(h, "removing it from the device")
}

fn error_text(h: &Harness, label: &str) -> Option<String> {
    h.label(label).ok().filter(|text| !text.is_empty())
}

fn is_display_form(id: &str) -> bool {
    let groups: Vec<&str> = id.split('-').collect();
    groups.len() == 7
        && groups.iter().all(|group| {
            group.len() == 4
                && group
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        })
}

fn native_storage_create_and_open(h: &mut Harness) -> Result<(), String> {
    h.launch()?;
    h.wait_page("token")?;
    ensure(h.label_shown_with(STORAGE_GROUP_TITLE), || {
        format!("the provider group is not titled {STORAGE_GROUP_TITLE}")
    })?;
    ensure(
        active_toggle(h, PROVIDER_TOGGLE)?.as_deref() == Some(NATIVE),
        || "Native storage is not preselected".to_owned(),
    )?;
    ensure(
        active_toggle(h, NOTES_REPO_MODE_TOGGLE)?.as_deref() == Some("create"),
        || "the form does not start in create mode".to_owned(),
    )?;
    ensure(h.label_shown_with(NOTES_REPO_TAGLINE), || {
        "the tagline does not describe Native storage".to_owned()
    })?;

    h.click(NOTES_REPO_BUTTON)?;
    h.wait("the empty passphrase message", || {
        error_text(h, NOTES_REPO_ERROR).is_some_and(|text| text == EMPTY_NEW_PASSPHRASE_MESSAGE)
    })?;

    h.set_text("login-create-passphrase-row", PASSPHRASE)?;
    h.wait_shown("login-create-strength")?;
    h.set_text("login-create-repeat-row", "a different passphrase")?;
    h.click(NOTES_REPO_BUTTON)?;
    h.wait("the mismatch message", || {
        error_text(h, NOTES_REPO_ERROR).is_some_and(|text| text == MISMATCH_MESSAGE)
    })?;
    ensure(h.route()? == Route::Token, || {
        "a mismatched repeat left the token page".to_owned()
    })?;

    h.set_text("login-create-repeat-row", PASSPHRASE)?;
    h.screenshots("native-storage-create", ALL_VARIANTS)?;
    h.click(NOTES_REPO_BUTTON)?;
    h.wait_page_for("notes-repo-created", UNLOCK_TIMEOUT)?;
    let id = h.label("notes-repo-created-id")?;
    ensure(is_display_form(&id), || {
        "the notes repo ID is not seven groups of four lowercase characters".to_owned()
    })?;
    h.screenshots("notes-repo-created", ALL_VARIANTS)?;

    h.click("notes-repo-created-copy-button")?;
    h.wait("the copied toast", || h.label_shown_with(ID_COPIED_MESSAGE))?;
    ensure(clipboard_text(h)? == id, || {
        "the clipboard does not hold the notes repo ID".to_owned()
    })?;

    h.click("notes-repo-created-continue-button")?;
    h.wait_page_for("notes", UNLOCK_TIMEOUT)?;
    h.wait("the empty notes repo placeholder", || {
        h.stack_page("notes-tree").ok().flatten().as_deref() == Some("empty")
    })?;

    h.window_action("log-out")?;
    h.wait_page("token")?;
    ensure(
        active_toggle(h, PROVIDER_TOGGLE)?.as_deref() == Some(NATIVE),
        || "Native storage is not preselected after logging out".to_owned(),
    )?;
    ensure(
        active_toggle(h, NOTES_REPO_MODE_TOGGLE)?.as_deref() == Some("open"),
        || "the form does not open in open mode after logging out".to_owned(),
    )?;
    ensure(!h.widget(NOTES_REPO_BUTTON)?.is_sensitive(), || {
        "the open button is enabled with empty fields".to_owned()
    })?;

    // Logging out restarts the fake core, which forgets the notes repo created above.
    open_seeded_notes_repo(h, false)
}

fn native_storage_login_errors(h: &mut Harness) -> Result<(), String> {
    h.launch()?;
    submit_open_notes_repo(h, UNKNOWN_NOTES_REPO_ID, PASSPHRASE, false)?;
    h.wait("the unknown notes repo message", || {
        error_text(h, NOTES_REPO_ERROR).is_some_and(|text| text == UNKNOWN_NOTES_REPO_MESSAGE)
            && h.widget(NOTES_REPO_BUTTON)
                .is_ok_and(|button| button.is_sensitive())
    })?;
    ensure(h.route()? == Route::Token, || {
        "an unknown notes repo ID left the token page".to_owned()
    })?;
    ensure(
        h.text("login-open-id-row")? == UNKNOWN_NOTES_REPO_ID,
        || "the notes repo ID was not kept".to_owned(),
    )?;
    ensure(h.text("login-open-passphrase-row")? == PASSPHRASE, || {
        "the passphrase was not kept after an unknown notes repo ID".to_owned()
    })?;

    submit_open_notes_repo(h, SEEDED_NOTES_REPO_ID, "not the passphrase", false)?;
    h.wait("the wrong passphrase message", || {
        error_text(h, NOTES_REPO_ERROR).is_some_and(|text| text == WRONG_PASSPHRASE_MESSAGE)
    })?;
    ensure(h.route()? == Route::Token, || {
        "a wrong passphrase left the token page".to_owned()
    })?;
    ensure(h.text("login-open-id-row")? == SEEDED_NOTES_REPO_ID, || {
        "the notes repo ID was not kept after a wrong passphrase".to_owned()
    })?;
    ensure(h.text("login-open-passphrase-row")?.is_empty(), || {
        "the wrong passphrase was left in the field".to_owned()
    })
}

fn scroll_dialog_to_bottom(h: &Harness) -> Result<(), String> {
    let dialog = h.widget("preferences-dialog")?;
    for scrolled in descendants(&dialog)
        .into_iter()
        .filter_map(|widget| widget.downcast::<gtk::ScrolledWindow>().ok())
    {
        let adjustment = scrolled.vadjustment();
        adjustment.set_value(adjustment.upper() - adjustment.page_size());
    }
    Ok(())
}

fn native_storage_remembered_session_and_settings(h: &mut Harness) -> Result<(), String> {
    h.launch()?;
    open_seeded_notes_repo(h, true)?;
    h.close();

    h.launch()?;
    h.wait_page_for("notes", UNLOCK_TIMEOUT)?;
    wait_tree(h)?;
    ensure(
        !h.routes_seen()
            .iter()
            .any(|route| matches!(route, Route::Token)),
        || "the remembered Native storage session asked to log in again".to_owned(),
    )?;

    open_preferences(h)?;
    h.wait_shown(NOTES_REPO_ID_ROW)?;
    let row = h.widget_as::<adw::ActionRow>(NOTES_REPO_ID_ROW)?;
    ensure(
        row.subtitle()
            .is_some_and(|subtitle| subtitle.contains(SEEDED_NOTES_REPO_ID)),
        || "the row does not show the notes repo ID".to_owned(),
    )?;
    for &(width, theme) in ALL_VARIANTS {
        h.show_variant(width, theme)?;
        scroll_dialog_to_bottom(h)?;
        h.capture_variant("native-storage-preferences", width, theme)?;
    }
    h.click(NOTES_REPO_ID_COPY)?;
    h.wait("the copied toast", || h.label_shown_with(ID_COPIED_MESSAGE))?;
    ensure(clipboard_text(h)? == SEEDED_NOTES_REPO_ID, || {
        "the clipboard does not hold the notes repo ID".to_owned()
    })?;
    close_preferences(h)?;

    h.window_action("log-out")?;
    h.wait_page("token")?;
    log_in(h, false)?;
    wait_tree(h)?;
    open_preferences(h)?;
    h.wait_shown("settings-change-passphrase")?;
    let model = h.model()?;
    let id = h.run(
        "the notes repo ID",
        async move { model.notes_repo_id().await },
    )?;
    ensure(id.is_none(), || {
        "a forge session has a notes repo ID".to_owned()
    })?;
    h.settle()?;
    ensure(!h.shown(NOTES_REPO_ID_ROW), || {
        "a forge session's Preferences show the notes repo ID row".to_owned()
    })
}
