use std::cell::{Cell, OnceCell, RefCell};
use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::{Duration, Instant};

use adw::prelude::*;
use commitnote::config;
use commitnote::launch;
use commitnote::model::appearance::{AccentColor, AppearanceApplier};
use commitnote::model::{AppConfig, AppModel, Appearance, ColorMode, Route};
use commitnote::window::CommitnoteWindow;
use commitnote_core_api::settings::SettingsCopy;
use commitnote_core_runtime::services::RememberedSessionStore;
use commitnote_core_runtime::services::remembered_session::open_remembered_session_store;
use gtk4::glib::translate::{IntoGlib, ToGlibPtr};
use gtk4::{self as gtk, gdk, gio, glib, graphene};
use libadwaita as adw;

pub type Case = (&'static str, fn(&mut Harness) -> Result<(), String>);

/// What a suite expects of the Secret Service in the session the harness runs in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Keyring {
    Provided,
    Absent,
}

pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(20);
const WAKE_INTERVAL: Duration = Duration::from_millis(50);
const REFRESH_GAP: Duration = Duration::from_millis(500);
const BUNDLE_RESOURCE: &str = "core/commitnote-core.js";
pub const SESSION_ACCENT: &str = "violet";
const HIGH_CONTRAST_SCHEMA: &str = "org.gnome.desktop.a11y.interface";
const HIGH_CONTRAST_KEY: &str = "high-contrast";
const DEVICE_MODEL: &str = "Linux";
const REMOTE_DESKTOP: &str = "org.gnome.Mutter.RemoteDesktop";
const REMOTE_DESKTOP_PATH: &str = "/org/gnome/Mutter/RemoteDesktop";
const REMOTE_DESKTOP_SESSION: &str = "org.gnome.Mutter.RemoteDesktop.Session";
const DBUS_TIMEOUT_MS: i32 = 5_000;
const SHIFTED_SYMBOLS: &str = "~!@#$%^&*()_+{}|:\"<>?";
const STORE_DECORATION_LAYOUT: &str = ":close";
const STORE_WINDOW_CSS: &str = "window.csd { box-shadow: none; }";

mod keysym {
    pub const SHIFT_L: u32 = 0xffe1;
    pub const CONTROL_L: u32 = 0xffe3;
    pub const ALT_L: u32 = 0xffe9;
    pub const RETURN: u32 = 0xff0d;
    pub const TAB: u32 = 0xff09;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Width {
    Narrow,
    Wide,
    AppDefault,
}

impl Width {
    pub fn name(self) -> &'static str {
        match self {
            Self::Narrow => "narrow",
            Self::Wide => "wide",
            Self::AppDefault => "default",
        }
    }

    fn size(self) -> (i32, i32) {
        match self {
            Self::Narrow => (360, 720),
            Self::Wide => (1280, 800),
            Self::AppDefault => (960, 680),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Theme {
    Light,
    Dark,
}

impl Theme {
    pub fn name(self) -> &'static str {
        match self {
            Self::Light => "light",
            Self::Dark => "dark",
        }
    }

    fn color_mode(self) -> ColorMode {
        match self {
            Self::Light => ColorMode::Light,
            Self::Dark => ColorMode::Dark,
        }
    }

    fn is_dark(self) -> bool {
        self == Self::Dark
    }
}

pub const ALL_VARIANTS: &[(Width, Theme)] = &[
    (Width::Narrow, Theme::Light),
    (Width::Narrow, Theme::Dark),
    (Width::Wide, Theme::Light),
    (Width::Wide, Theme::Dark),
];
pub const NARROW_VARIANTS: &[(Width, Theme)] =
    &[(Width::Narrow, Theme::Light), (Width::Narrow, Theme::Dark)];
pub const WIDE_VARIANTS: &[(Width, Theme)] =
    &[(Width::Wide, Theme::Light), (Width::Wide, Theme::Dark)];
pub const NARROW_LIGHT: &[(Width, Theme)] = &[(Width::Narrow, Theme::Light)];
pub const WIDE_LIGHT: &[(Width, Theme)] = &[(Width::Wide, Theme::Light)];

/// A read-back scenario for the shared TypeScript reader, written into the directory named by
/// `COMMITNOTE_READBACK_DIR`; returns whether it was written, which it is not when the variable is
/// unset.
pub fn write_read_back(
    file_name: &str,
    name: &str,
    passphrase: &str,
    exported: &str,
    notes: &[(Vec<String>, String)],
) -> Result<bool, String> {
    let Some(directory) = std::env::var_os("COMMITNOTE_READBACK_DIR").filter(|dir| !dir.is_empty())
    else {
        return Ok(false);
    };
    let directory = PathBuf::from(directory);
    let notes: Vec<_> = notes
        .iter()
        .map(|(path, text)| serde_json::json!({ "path": path, "text": text }))
        .collect();
    let scenario = serde_json::json!({
        "name": name,
        "passphrase": passphrase,
        "exported": exported,
        "expect": { "initialized": false, "notes": notes, "deviceName": DEVICE_MODEL },
    });
    std::fs::create_dir_all(&directory)
        .map_err(|error| format!("cannot create the read-back directory: {error}"))?;
    let bytes = serde_json::to_vec(&scenario)
        .map_err(|error| format!("cannot encode the read-back scenario: {error}"))?;
    std::fs::write(directory.join(file_name), bytes)
        .map_err(|error| format!("cannot write {file_name}: {error}"))?;
    Ok(true)
}

/// Sets the process environment the harness relies on; must run before GTK starts any thread.
pub fn prepare_environment() {
    for (key, value) in [("GSK_RENDERER", "cairo"), ("ADW_DISABLE_PORTAL", "1")] {
        if std::env::var_os(key).is_none() {
            unsafe { std::env::set_var(key, value) };
        }
    }
}

pub struct Harness {
    application: adw::Application,
    applier: Rc<AppearanceApplier>,
    bundle: String,
    run_dir: PathBuf,
    screenshot_dir: PathBuf,
    prefix: Cell<&'static str>,
    case: RefCell<String>,
    case_dir: RefCell<PathBuf>,
    model: RefCell<Option<AppModel>>,
    window: Rc<RefCell<Option<CommitnoteWindow>>>,
    changes: Rc<Cell<u64>>,
    routes: Rc<RefCell<Vec<Route>>>,
    failure_saved: Cell<bool>,
    keyboard: OnceCell<Keyboard>,
}

impl Harness {
    pub fn new(application: adw::Application) -> Result<Self, String> {
        let bundle_path = format!("{}{BUNDLE_RESOURCE}", config::RESOURCE_PREFIX);
        let bundle = gio::resources_lookup_data(&bundle_path, gio::ResourceLookupFlags::NONE)
            .map_err(|error| format!("the core bundle is not embedded: {error}"))
            .and_then(|bytes| {
                String::from_utf8(bytes.to_vec())
                    .map_err(|_| "the core bundle is not UTF-8".to_owned())
            })?;
        let run_dir = Path::new(env!("CARGO_TARGET_TMPDIR"))
            .join(format!("commitnote-ui-{}", std::process::id()));
        let screenshot_dir = std::env::var_os("COMMITNOTE_SCREENSHOT_DIR")
            .filter(|dir| !dir.is_empty())
            .map_or_else(|| PathBuf::from("out/screenshots"), PathBuf::from);
        std::fs::create_dir_all(&screenshot_dir)
            .map_err(|error| format!("cannot create the screenshot directory: {error}"))?;
        install_app_icons(&run_dir.join("icons"))?;
        let window = Rc::<RefCell<Option<CommitnoteWindow>>>::default();
        launch::install_actions(&application, {
            let window = window.clone();
            move |action| {
                let current = window.borrow().clone();
                if let Some(window) = current {
                    window.launch(Some(action));
                }
            }
        });
        Ok(Self {
            application,
            applier: Rc::new(AppearanceApplier::new()),
            bundle,
            run_dir,
            screenshot_dir,
            prefix: Cell::new(""),
            case: RefCell::default(),
            case_dir: RefCell::default(),
            model: RefCell::default(),
            window,
            changes: Rc::default(),
            routes: Rc::default(),
            failure_saved: Cell::new(false),
            keyboard: OnceCell::new(),
        })
    }

    pub fn begin(
        &mut self,
        prefix: &'static str,
        keyring: Keyring,
        case: &str,
    ) -> Result<(), String> {
        self.prefix.set(prefix);
        self.case.replace(case.to_owned());
        self.failure_saved.set(false);
        let case_dir = self.run_dir.join(case);
        std::fs::create_dir_all(&case_dir)
            .map_err(|error| format!("cannot create the case directory: {error}"))?;
        self.case_dir.replace(case_dir);
        self.applier.apply(&Appearance::default());
        match keyring {
            Keyring::Provided => self.clear_remembered_session(),
            Keyring::Absent => self.require_no_keyring(),
        }
    }

    /// The directory of the running case, removed when the case ends.
    pub fn case_dir(&self) -> PathBuf {
        self.case_dir.borrow().clone()
    }

    pub fn finish(&mut self) {
        self.close();
        let case_dir = self.case_dir.take();
        if !case_dir.as_os_str().is_empty() {
            let _ = std::fs::remove_dir_all(case_dir);
        }
    }

    pub fn cleanup(&self) {
        let _ = std::fs::remove_dir_all(&self.run_dir);
    }

    fn require_no_keyring(&self) -> Result<(), String> {
        let session = self.run(
            "the remembered session store to open",
            open_remembered_session_store(config::APP_ID),
        )?;
        if session.keyring_available {
            return Err(
                "a Secret Service keyring is available, so this case would not prove that the app works without one"
                    .to_owned(),
            );
        }
        Ok(())
    }

    fn clear_remembered_session(&self) -> Result<(), String> {
        let session = self.run(
            "the remembered session store to open",
            open_remembered_session_store(config::APP_ID),
        )?;
        if !session.keyring_available {
            return Err("the Secret Service keyring is unavailable".to_owned());
        }
        let store = session.store;
        self.run("the remembered session to clear", async move {
            store.clear().await
        })?
        .map_err(|error| {
            format!(
                "could not clear the remembered session: {}",
                error.message()
            )
        })
    }

    /// Starts a fresh model and window on the case's cache and config directories.
    pub fn launch(&self) -> Result<(), String> {
        self.close();
        let case_dir = self.case_dir.borrow().clone();
        let model = AppModel::new(AppConfig {
            app_id: config::APP_ID.to_owned(),
            version: config::VERSION.to_owned(),
            bundle_source: self.bundle.clone(),
            cache_dir: case_dir.join("cache"),
            config_dir: case_dir.join("config"),
            device_model: DEVICE_MODEL.to_owned(),
            screen_width: None,
            testing: true,
        });
        self.routes.borrow_mut().clear();
        model.connect_route_changed({
            let routes = self.routes.clone();
            let changes = self.changes.clone();
            move |model| {
                routes.borrow_mut().push(model.route());
                changes.set(changes.get() + 1);
            }
        });
        model.connect_tree_changed({
            let changes = self.changes.clone();
            move |_| changes.set(changes.get() + 1)
        });
        model.connect_open_note_changed({
            let changes = self.changes.clone();
            move |_| changes.set(changes.get() + 1)
        });
        model.connect_appearance_changed({
            let applier = self.applier.clone();
            let changes = self.changes.clone();
            move |model| {
                applier.apply(&model.appearance());
                changes.set(changes.get() + 1);
            }
        });
        let window = CommitnoteWindow::new(&self.application, &model);
        let (width, height) = Width::Wide.size();
        window.set_default_size(width, height);
        window.present();
        self.model.replace(Some(model));
        self.window.replace(Some(window.clone()));
        self.wait("the window to map", || window.is_mapped())
    }

    /// Shuts the model down and destroys the window, as quitting the app would.
    pub fn close(&self) {
        if let Some(model) = self.model.take() {
            model.shutdown();
        }
        if let Some(window) = self.window.take() {
            window.destroy();
        }
        let context = glib::MainContext::default();
        while context.pending() {
            context.iteration(false);
        }
    }

    pub fn application(&self) -> &adw::Application {
        &self.application
    }

    pub fn model(&self) -> Result<AppModel, String> {
        self.model
            .borrow()
            .clone()
            .ok_or_else(|| "no app model is running".to_owned())
    }

    pub fn window(&self) -> Result<CommitnoteWindow, String> {
        self.window
            .borrow()
            .clone()
            .ok_or_else(|| "no window is open".to_owned())
    }

    pub fn route(&self) -> Result<Route, String> {
        Ok(self.model()?.route())
    }

    pub fn routes_seen(&self) -> Vec<Route> {
        self.routes.borrow().clone()
    }

    pub fn wait(&self, description: &str, predicate: impl FnMut() -> bool) -> Result<(), String> {
        self.wait_until(description, DEFAULT_TIMEOUT, predicate)
    }

    /// Iterates the main context until `predicate` holds; never blocks past `timeout`.
    pub fn wait_until(
        &self,
        description: &str,
        timeout: Duration,
        mut predicate: impl FnMut() -> bool,
    ) -> Result<(), String> {
        let context = glib::MainContext::default();
        let expired = Rc::new(Cell::new(false));
        let deadline = glib::timeout_add_local_once(timeout, {
            let expired = expired.clone();
            move || expired.set(true)
        });
        let wake = glib::timeout_add_local(WAKE_INTERVAL, || glib::ControlFlow::Continue);
        let satisfied = loop {
            if predicate() {
                break true;
            }
            if expired.get() {
                break false;
            }
            context.iteration(true);
        };
        wake.remove();
        if !expired.get() {
            deadline.remove();
        }
        if satisfied {
            return Ok(());
        }
        self.save_failure();
        Err(format!(
            "timed out after {}s waiting for {description} (route: {})",
            timeout.as_secs(),
            self.model
                .borrow()
                .as_ref()
                .map_or("none", |model| route_name(&model.route()))
        ))
    }

    pub fn run<T: 'static>(
        &self,
        description: &str,
        future: impl Future<Output = T> + 'static,
    ) -> Result<T, String> {
        let slot = Rc::new(RefCell::new(None));
        glib::spawn_future_local({
            let slot = slot.clone();
            async move {
                let output = future.await;
                slot.replace(Some(output));
            }
        });
        self.wait(description, || slot.borrow().is_some())?;
        Ok(slot.take().expect("the future finished"))
    }

    pub fn wait_route(
        &self,
        description: &str,
        predicate: impl Fn(&Route) -> bool,
    ) -> Result<Route, String> {
        let model = self.model()?;
        self.wait(description, || predicate(&model.route()))?;
        Ok(model.route())
    }

    /// Waits until the window's top-level navigation shows the page tagged `tag`.
    pub fn wait_page(&self, tag: &str) -> Result<(), String> {
        self.wait_page_for(tag, DEFAULT_TIMEOUT)
    }

    pub fn wait_page_for(&self, tag: &str, timeout: Duration) -> Result<(), String> {
        self.wait_until(&format!("the {tag} page"), timeout, || {
            self.visible_page()
                .is_some_and(|page| page.tag().as_deref() == Some(tag) && page.is_mapped())
        })
    }

    pub fn visible_page(&self) -> Option<adw::NavigationPage> {
        let window = self.window.borrow().clone()?;
        descendants(window.upcast_ref())
            .into_iter()
            .find_map(|widget| widget.downcast::<adw::NavigationView>().ok())
            .and_then(|navigation| navigation.visible_page())
    }

    pub fn page(&self, tag: &str) -> Result<adw::NavigationPage, String> {
        let window = self.window()?;
        descendants(window.upcast_ref())
            .into_iter()
            .filter_map(|widget| widget.downcast::<adw::NavigationPage>().ok())
            .find(|page| page.tag().as_deref() == Some(tag))
            .ok_or_else(|| format!("no page is tagged {tag}"))
    }

    fn named(&self, name: &str) -> Vec<gtk::Widget> {
        let Some(window) = self.window.borrow().clone() else {
            return Vec::new();
        };
        descendants(window.upcast_ref())
            .into_iter()
            .filter(|widget| widget.widget_name() == name)
            .collect()
    }

    /// The widget named `name`, preferring one that is on screen.
    pub fn widget(&self, name: &str) -> Result<gtk::Widget, String> {
        let widgets = self.named(name);
        widgets
            .iter()
            .find(|widget| widget.is_mapped())
            .or_else(|| widgets.first())
            .cloned()
            .ok_or_else(|| format!("no widget is named {name}"))
    }

    /// The widget named `name` under `parent`, for names that several widgets share.
    pub fn widget_in(&self, parent: &gtk::Widget, name: &str) -> Result<gtk::Widget, String> {
        descendants(parent)
            .into_iter()
            .find(|widget| widget.widget_name() == name)
            .ok_or_else(|| format!("no widget named {name} under {}", parent.widget_name()))
    }

    /// The preferences row titled `title`, preferring one that is on screen.
    pub fn row_titled(&self, title: &str) -> Result<adw::PreferencesRow, String> {
        let window = self.window()?;
        let rows: Vec<adw::PreferencesRow> = descendants(window.upcast_ref())
            .into_iter()
            .filter_map(|widget| widget.downcast::<adw::PreferencesRow>().ok())
            .filter(|row| row.title() == title)
            .collect();
        rows.iter()
            .find(|row| row.is_mapped())
            .or_else(|| rows.first())
            .cloned()
            .ok_or_else(|| format!("no row is titled {title}"))
    }

    /// Whether a preferences row titled `title` is on screen.
    pub fn row_shown(&self, title: &str) -> bool {
        let Ok(window) = self.window() else {
            return false;
        };
        descendants(window.upcast_ref())
            .into_iter()
            .filter_map(|widget| widget.downcast::<adw::PreferencesRow>().ok())
            .any(|row| row.title() == title && row.is_mapped())
    }

    pub fn widget_as<T: IsA<gtk::Widget>>(&self, name: &str) -> Result<T, String> {
        self.widget(name)?
            .downcast::<T>()
            .map_err(|_| format!("{name} is not a {}", T::static_type().name()))
    }

    pub fn shown(&self, name: &str) -> bool {
        self.named(name).iter().any(|widget| widget.is_mapped())
    }

    pub fn wait_shown(&self, name: &str) -> Result<(), String> {
        self.wait(&format!("{name} to show"), || self.shown(name))
    }

    pub fn label(&self, name: &str) -> Result<String, String> {
        Ok(self.widget_as::<gtk::Label>(name)?.label().to_string())
    }

    pub fn text(&self, name: &str) -> Result<String, String> {
        Ok(self.editable(name)?.text().to_string())
    }

    pub fn text_view_text(&self, name: &str) -> Result<String, String> {
        let buffer = self.widget_as::<gtk::TextView>(name)?.buffer();
        let (start, end) = buffer.bounds();
        Ok(buffer.text(&start, &end, true).to_string())
    }

    /// The names of the tags at character `offset` of the text view named `name`.
    pub fn tags_at(&self, name: &str, offset: i32) -> Result<Vec<String>, String> {
        let buffer = self.widget_as::<gtk::TextView>(name)?.buffer();
        if offset < 0 || offset > buffer.char_count() {
            return Err(format!("{name} has no character at {offset}"));
        }
        Ok(buffer
            .iter_at_offset(offset)
            .tags()
            .iter()
            .filter_map(|tag| tag.name().map(|name| name.to_string()))
            .collect())
    }

    pub fn label_shown_with(&self, text: &str) -> bool {
        let Some(window) = self.window.borrow().clone() else {
            return false;
        };
        descendants(window.upcast_ref())
            .into_iter()
            .filter_map(|widget| widget.downcast::<gtk::Label>().ok())
            .any(|label| label.is_mapped() && label.label() == text)
    }

    pub fn set_text(&self, name: &str, text: &str) -> Result<(), String> {
        self.editable(name)?.set_text(text);
        Ok(())
    }

    fn editable(&self, name: &str) -> Result<gtk::Editable, String> {
        self.widget(name)?
            .dynamic_cast::<gtk::Editable>()
            .map_err(|_| format!("{name} is not editable"))
    }

    pub fn set_switch(&self, name: &str, active: bool) -> Result<(), String> {
        self.widget_as::<adw::SwitchRow>(name)?.set_active(active);
        Ok(())
    }

    pub fn click(&self, name: &str) -> Result<(), String> {
        let button = self.widget_as::<gtk::Button>(name)?;
        if !button.is_sensitive() || !button.is_mapped() {
            return Err(format!("{name} cannot be clicked"));
        }
        button.emit_clicked();
        Ok(())
    }

    pub fn activate_row(&self, name: &str) -> Result<(), String> {
        let row = self.widget(name)?;
        if !row.activate() {
            return Err(format!("{name} is not activatable"));
        }
        Ok(())
    }

    pub fn activate_list_item(&self, name: &str, position: u32) -> Result<(), String> {
        self.widget_as::<gtk::ListView>(name)?
            .activate_action("list.activate-item", Some(&position.to_variant()))
            .map_err(|error| format!("cannot activate item {position} of {name}: {error}"))
    }

    pub fn list_len(&self, name: &str) -> Result<u32, String> {
        Ok(self
            .widget_as::<gtk::ListView>(name)?
            .model()
            .map_or(0, |model| model.n_items()))
    }

    pub fn stack_page(&self, name: &str) -> Result<Option<String>, String> {
        let stack = descendants(&self.widget(name)?)
            .into_iter()
            .find_map(|widget| widget.downcast::<gtk::Stack>().ok())
            .ok_or_else(|| format!("{name} holds no stack"))?;
        Ok(stack.visible_child_name().map(|name| name.to_string()))
    }

    pub fn window_action(&self, action: &str) -> Result<(), String> {
        let window = self.window()?;
        WidgetExt::activate_action(&window, &format!("win.{action}"), None)
            .map_err(|error| format!("cannot activate win.{action}: {error}"))
    }

    /// Activates the shortcut bound to `accelerator` on `widget`, as pressing the keys would.
    pub fn press_shortcut(&self, widget: &gtk::Widget, accelerator: &str) -> Result<(), String> {
        let trigger = gtk::ShortcutTrigger::parse_string(accelerator)
            .ok_or_else(|| format!("{accelerator} is not a valid accelerator"))?;
        let controllers = widget.observe_controllers();
        let shortcut = (0..controllers.n_items())
            .filter_map(|index| controllers.item(index))
            .filter_map(|controller| controller.downcast::<gtk::ShortcutController>().ok())
            .flat_map(|controller| {
                (0..controller.n_items())
                    .filter_map(|index| controller.item(index))
                    .filter_map(|item| item.downcast::<gtk::Shortcut>().ok())
                    .collect::<Vec<_>>()
            })
            .find(|shortcut| {
                shortcut
                    .trigger()
                    .is_some_and(|bound| bound.equal(&trigger))
            })
            .ok_or_else(|| format!("nothing is bound to {accelerator}"))?;
        let action = shortcut
            .action()
            .ok_or_else(|| format!("{accelerator} has no action"))?;
        if !action.activate(gtk::ShortcutActionFlags::empty(), widget, None) {
            return Err(format!("the {accelerator} shortcut did nothing"));
        }
        Ok(())
    }

    /// Presses `accelerator` on the real keyboard: its modifiers, then the key, released in reverse
    /// order. The key goes to the focused widget of the harness window once it is active.
    pub fn press_keys(&self, accelerator: &str) -> Result<(), String> {
        let window = self.window()?;
        self.press_keys_in(window.upcast_ref::<gtk::Window>(), accelerator)
    }

    /// Like [`Self::press_keys`], for a window other than the harness window, such as a dialog
    /// that took the focus away from it.
    pub fn press_keys_in(&self, window: &gtk::Window, accelerator: &str) -> Result<(), String> {
        let (key, modifiers) = gtk::accelerator_parse(accelerator)
            .ok_or_else(|| format!("{accelerator} is not a valid accelerator"))?;
        let pressable = [
            (gdk::ModifierType::CONTROL_MASK, keysym::CONTROL_L),
            (gdk::ModifierType::SHIFT_MASK, keysym::SHIFT_L),
            (gdk::ModifierType::ALT_MASK, keysym::ALT_L),
        ];
        let known = pressable
            .iter()
            .fold(gdk::ModifierType::empty(), |all, &(mask, _)| all | mask);
        if !known.contains(modifiers) {
            return Err(format!(
                "{accelerator} has a modifier the harness cannot press"
            ));
        }
        let held: Vec<u32> = pressable
            .iter()
            .filter(|&&(mask, _)| modifiers.contains(mask))
            .map(|&(_, keysym)| keysym)
            .collect();
        let keyboard = self.keyboard()?;
        self.wait("the window to be active", || window.is_active())?;
        keyboard.chord(&held, key.into_glib())
    }

    /// Types `text` on the real keyboard into the focused widget of the harness window: printable
    /// ASCII, with `\n` as Return and `\t` as Tab.
    pub fn type_keys(&self, text: &str) -> Result<(), String> {
        let strokes = text
            .chars()
            .map(|character| match character {
                '\n' => Ok((false, keysym::RETURN)),
                '\t' => Ok((false, keysym::TAB)),
                ' '..='~' => Ok((
                    character.is_ascii_uppercase() || SHIFTED_SYMBOLS.contains(character),
                    gdk::unicode_to_keyval(u32::from(character)),
                )),
                _ => Err(format!("the harness cannot type {character:?}")),
            })
            .collect::<Result<Vec<_>, _>>()?;
        let keyboard = self.keyboard()?;
        self.activate_window()?;
        for (shifted, keysym) in strokes {
            let held: &[u32] = if shifted { &[keysym::SHIFT_L] } else { &[] };
            keyboard.chord(held, keysym)?;
        }
        Ok(())
    }

    fn keyboard(&self) -> Result<&Keyboard, String> {
        if self.keyboard.get().is_none() {
            let started = Keyboard::start()?;
            let _ = self.keyboard.set(started);
        }
        Ok(self.keyboard.get().expect("the keyboard was just started"))
    }

    /// Makes the harness window active, as it becomes once the real keyboard exists, so that its
    /// focused widget draws its caret.
    pub fn activate_window(&self) -> Result<(), String> {
        self.activate(&self.window()?)
    }

    /// Like [`Self::activate_window`], for a window other than the harness window.
    pub fn activate(&self, window: &impl IsA<gtk::Window>) -> Result<(), String> {
        self.keyboard()?;
        self.wait("the window to be active", || window.is_active())
    }

    /// Runs `run` with the text caret drawn steadily instead of blinking, so that every capture
    /// shows it, then lets it blink again as before.
    pub fn with_steady_caret(
        &self,
        run: impl FnOnce(&Self) -> Result<(), String>,
    ) -> Result<(), String> {
        let settings = gtk::Settings::default().ok_or("there are no GTK settings")?;
        let blink = settings.is_gtk_cursor_blink();
        settings.set_gtk_cursor_blink(false);
        restoring(|| settings.set_gtk_cursor_blink(blink), || run(self))
    }

    /// Refreshes repeatedly, spaced out, until `predicate` holds, so a change made on the fake
    /// forge reaches the app regardless of when the request that made it completes.
    pub fn refresh_until(
        &self,
        description: &str,
        mut predicate: impl FnMut() -> bool,
    ) -> Result<(), String> {
        let model = self.model()?;
        let in_flight = Rc::new(Cell::new(false));
        let mut last = None::<Instant>;
        self.wait(description, || {
            if predicate() {
                return true;
            }
            if !in_flight.get() && last.is_none_or(|last| last.elapsed() >= REFRESH_GAP) {
                in_flight.set(true);
                last = Some(Instant::now());
                let model = model.clone();
                let in_flight = in_flight.clone();
                glib::spawn_future_local(async move {
                    let _ = model.refresh().await;
                    in_flight.set(false);
                });
            }
            false
        })
    }

    pub fn resize(&self, width: Width) -> Result<(), String> {
        let window = self.window()?;
        let (width, height) = width.size();
        window.set_default_size(width, height);
        self.wait(&format!("the window to be {width}x{height}"), || {
            window.width() == width && window.height() == height
        })
    }

    /// Waits until two frames pass with no model or layout change, so deferred layout such as
    /// text wrapping has caught up with the last resize.
    pub fn settle(&self) -> Result<(), String> {
        let window = self.window()?;
        let ticks = Rc::new(Cell::new(0_u32));
        let layout = Rc::new(Cell::new(0_u64));
        let callback = window.add_tick_callback({
            let ticks = ticks.clone();
            let layout = layout.clone();
            move |window, _| {
                let now = layout_signature(window.upcast_ref());
                if layout.replace(now) == now {
                    ticks.set(ticks.get() + 1);
                } else {
                    ticks.set(0);
                }
                glib::ControlFlow::Continue
            }
        });
        let mut seen = self.changes.get();
        let result = self.wait("the window to settle", || {
            let now = self.changes.get();
            if now != seen {
                seen = now;
                ticks.set(0);
            }
            ticks.get() >= 2
        });
        callback.remove();
        result
    }

    /// Renders the views before a session exists, with the system accent and a forced scheme.
    pub fn screenshots(&self, view: &str, variants: &[(Width, Theme)]) -> Result<(), String> {
        self.pre_session_screenshots(view, variants, None, "system")
    }

    /// Like [`Self::screenshots`], with the session accent applied as it is once settings load.
    pub fn screenshots_in_accent(
        &self,
        view: &str,
        variants: &[(Width, Theme)],
        accent: &AccentColor,
    ) -> Result<(), String> {
        self.pre_session_screenshots(view, variants, Some(accent), SESSION_ACCENT)
    }

    /// The session accent as the core's settings define it, which is only loaded while a session
    /// is open.
    pub fn session_accent(&self) -> Result<AccentColor, String> {
        self.accent(SESSION_ACCENT)?
            .ok_or_else(|| format!("the {SESSION_ACCENT} accent is the system accent"))
    }

    /// The accent with this id as the core's settings define it, or `None` for the system accent,
    /// which carries no colours of its own.
    pub fn accent(&self, id: &str) -> Result<Option<AccentColor>, String> {
        if id == "system" {
            return Ok(None);
        }
        self.settings_copy()?
            .accent_color
            .options
            .iter()
            .find(|option| option.id == id)
            .map(|option| {
                Some(AccentColor {
                    light: option.light.clone(),
                    dark: option.dark.clone(),
                })
            })
            .ok_or_else(|| format!("the core offers no {id} accent"))
    }

    /// The ids of every accent the core offers, `system` included.
    pub fn accent_ids(&self) -> Result<Vec<String>, String> {
        Ok(self
            .settings_copy()?
            .accent_color
            .options
            .iter()
            .map(|option| option.id.clone())
            .collect())
    }

    fn settings_copy(&self) -> Result<Rc<SettingsCopy>, String> {
        let model = self.model()?;
        self.wait("the settings copy", || model.settings_copy().is_some())?;
        model
            .settings_copy()
            .ok_or_else(|| "the settings copy vanished".to_owned())
    }

    fn pre_session_screenshots(
        &self,
        view: &str,
        variants: &[(Width, Theme)],
        accent: Option<&AccentColor>,
        accent_name: &str,
    ) -> Result<(), String> {
        let style_manager = adw::StyleManager::default();
        for &(width, theme) in variants {
            self.resize(width)?;
            self.applier.apply(&Appearance {
                color_mode: theme.color_mode(),
                accent: accent.cloned(),
            });
            self.wait(&format!("the {} scheme", theme.name()), || {
                style_manager.is_dark() == theme.is_dark()
            })?;
            self.settle()?;
            self.capture(view, width, theme, accent_name)?;
        }
        Ok(())
    }

    /// Renders session views after applying the scheme and accent through the core's settings.
    pub fn session_screenshots(
        &self,
        view: &str,
        variants: &[(Width, Theme)],
    ) -> Result<(), String> {
        for &(width, theme) in variants {
            self.show_variant(width, theme)?;
            self.capture(view, width, theme, SESSION_ACCENT)?;
        }
        Ok(())
    }

    /// Sizes the window and applies the scheme and session accent, so that a later
    /// [`Self::capture_variant`] shows a state that must not change in between.
    pub fn show_variant(&self, width: Width, theme: Theme) -> Result<(), String> {
        self.show_appearance(width, theme, SESSION_ACCENT)
    }

    /// Like [`Self::show_variant`], with any accent the core offers, or `system`.
    pub fn show_appearance(&self, width: Width, theme: Theme, accent: &str) -> Result<(), String> {
        self.resize(width)?;
        self.apply_appearance(theme, accent)?;
        self.settle()
    }

    /// Saves the window at the app's default size with the system accent and without the
    /// development styling, as a store screenshot shows it. The window drops its shadow, which
    /// would otherwise tint the transparent area outside the rounded corners.
    pub fn store_screenshot(&self, view: &str, theme: Theme) -> Result<(), String> {
        let settings = gtk::Settings::default().ok_or("there are no GTK settings")?;
        let display = gdk::Display::default().ok_or("there is no display")?;
        settings.set_gtk_decoration_layout(Some(STORE_DECORATION_LAYOUT));
        let shadowless = gtk::CssProvider::new();
        shadowless.load_from_string(STORE_WINDOW_CSS);
        gtk::style_context_add_provider_for_display(
            &display,
            &shadowless,
            gtk::STYLE_PROVIDER_PRIORITY_USER,
        );
        restoring(
            || {
                gtk::style_context_remove_provider_for_display(&display, &shadowless);
                settings.reset_property("gtk-decoration-layout");
            },
            || self.capture_store_window(view, theme),
        )
    }

    fn capture_store_window(&self, view: &str, theme: Theme) -> Result<(), String> {
        const DEVELOPMENT_CLASS: &str = "devel";
        self.show_appearance(Width::AppDefault, theme, "system")?;
        let window = self.window()?;
        let was_development = window.has_css_class(DEVELOPMENT_CLASS);
        window.remove_css_class(DEVELOPMENT_CLASS);
        let captured = if window.has_css_class(DEVELOPMENT_CLASS) {
            Err("the window still has the development styling".to_owned())
        } else {
            self.capture_in_accent(view, Width::AppDefault, theme, "system")
                .map(|_| ())
        };
        if was_development {
            window.add_css_class(DEVELOPMENT_CLASS);
        }
        captured
    }

    pub fn capture_variant(&self, view: &str, width: Width, theme: Theme) -> Result<(), String> {
        self.capture_in_accent(view, width, theme, SESSION_ACCENT)
            .map(|_| ())
    }

    /// Saves the window as the screenshot for this accent and returns what was rendered.
    pub fn capture_in_accent(
        &self,
        view: &str,
        width: Width,
        theme: Theme,
        accent: &str,
    ) -> Result<gdk::Texture, String> {
        self.settle()?;
        let texture = self.render_texture(None)?;
        let path = self.screenshot_path(view, width, theme, accent);
        texture
            .save_to_png(&path)
            .map_err(|error| format!("cannot save {}: {error}", path.display()))?;
        Ok(texture)
    }

    /// Like [`Self::capture_variant`], with an open popover painted over the window, which the
    /// window's own snapshot leaves out because a popover has a surface of its own.
    pub fn capture_variant_with_popover(
        &self,
        view: &str,
        width: Width,
        theme: Theme,
        popover: &gtk::Popover,
    ) -> Result<(), String> {
        self.settle()?;
        self.render_over(
            &self.screenshot_path(view, width, theme, SESSION_ACCENT),
            Some(popover),
        )
    }

    /// Changes a setting through the core, as a change from another device would.
    pub fn change_setting(&self, key: &str, value: &str) -> Result<(), String> {
        let change = self.model()?.testing_send(
            "settings.change",
            serde_json::json!({ "key": key, "value": value }),
        );
        self.run(&format!("the {key} setting to change"), change)?
            .map(|_| ())
            .map_err(|error| format!("cannot change {key}: {}", error.message))
    }

    fn apply_appearance(&self, theme: Theme, accent: &str) -> Result<(), String> {
        let model = self.model()?;
        for (key, value) in [("colorMode", theme.name()), ("accentColor", accent)] {
            self.change_setting(key, value)?;
        }
        let expected = Appearance {
            color_mode: theme.color_mode(),
            accent: self.accent(accent)?,
        };
        let style_manager = adw::StyleManager::default();
        self.wait(
            &format!("the {} scheme with the {accent} accent", theme.name()),
            || model.appearance() == expected && style_manager.is_dark() == theme.is_dark(),
        )
    }

    fn screenshot_path(&self, view: &str, width: Width, theme: Theme, accent: &str) -> PathBuf {
        self.screenshot_dir.join(format!(
            "{}-{view}-{}-{}-{accent}.png",
            self.prefix.get(),
            width.name(),
            theme.name()
        ))
    }

    fn capture(&self, view: &str, width: Width, theme: Theme, accent: &str) -> Result<(), String> {
        self.render(&self.screenshot_path(view, width, theme, accent))
    }

    pub fn save_failure(&self) {
        if self.failure_saved.replace(true) || self.window.borrow().is_none() {
            return;
        }
        let path = self
            .screenshot_dir
            .join(format!("failure-{}.png", self.case.borrow()));
        if let Err(error) = self.render(&path) {
            eprintln!("could not save the failure screenshot: {error}");
        }
    }

    fn render(&self, path: &Path) -> Result<(), String> {
        self.render_over(path, None)
    }

    fn render_over(&self, path: &Path, popover: Option<&gtk::Popover>) -> Result<(), String> {
        self.render_texture(popover)?
            .save_to_png(path)
            .map_err(|error| format!("cannot save {}: {error}", path.display()))
    }

    /// Renders the window, with an open popover painted over it when given.
    pub fn render_texture(&self, popover: Option<&gtk::Popover>) -> Result<gdk::Texture, String> {
        let window = self.window()?;
        let popover = popover
            .map(|popover| Ok::<_, String>((popover, popover_origin(&window, popover)?)))
            .transpose()?;
        render_window(&window, popover)
    }

    /// Turns high contrast on or off through GSettings, which libadwaita follows when no portal
    /// is in use.
    pub fn set_high_contrast(&self, on: bool) -> Result<(), String> {
        high_contrast_settings()?
            .set_boolean(HIGH_CONTRAST_KEY, on)
            .map_err(|error| format!("cannot set {HIGH_CONTRAST_KEY}: {error}"))?;
        let style_manager = adw::StyleManager::default();
        self.wait(
            &format!(
                "libadwaita to {} high contrast",
                if on { "report" } else { "stop reporting" }
            ),
            || style_manager.is_high_contrast() == on,
        )
        .map_err(|error| {
            format!(
                "{error}; libadwaita does not follow {HIGH_CONTRAST_SCHEMA} \
                 {HIGH_CONTRAST_KEY} in this environment"
            )
        })
    }

    /// Runs `run`, then puts high contrast back as it was, reporting `run`'s own error first.
    pub fn restoring_high_contrast(
        &self,
        run: impl FnOnce(&Self) -> Result<(), String>,
    ) -> Result<(), String> {
        let settings = high_contrast_settings()?;
        let original = settings.boolean(HIGH_CONTRAST_KEY);
        let result = restoring(
            || {
                let _ = settings.set_boolean(HIGH_CONTRAST_KEY, original);
            },
            || run(self),
        );
        let style_manager = adw::StyleManager::default();
        let restored = self.wait("high contrast to be restored", || {
            style_manager.is_high_contrast() == original
        });
        result.and(restored)
    }
}

/// Draws a window through its own renderer, outside the frame cycle, with a popover painted over
/// it at the given origin when there is one.
pub fn render_window(
    window: &impl IsA<gtk::Window>,
    popover: Option<(&gtk::Popover, (f64, f64))>,
) -> Result<gdk::Texture, String> {
    let window = window.upcast_ref::<gtk::Window>();
    let (width, height) = (window.width(), window.height());
    let paintable = gtk::WidgetPaintable::new(Some(window));
    let snapshot = gtk::Snapshot::new();
    paintable.snapshot(&snapshot, f64::from(width), f64::from(height));
    if let Some((popover, (x, y))) = popover {
        snapshot.save();
        snapshot.translate(&graphene::Point::new(x as f32, y as f32));
        gtk::WidgetPaintable::new(Some(popover)).snapshot(
            &snapshot,
            f64::from(popover.width()),
            f64::from(popover.height()),
        );
        snapshot.restore();
    }
    let node = snapshot
        .to_node()
        .ok_or_else(|| "the window rendered nothing".to_owned())?;
    let renderer = window
        .renderer()
        .ok_or_else(|| "the window has no renderer".to_owned())?;
    let viewport = graphene::Rect::new(0.0, 0.0, width as f32, height as f32);
    Ok(renderer.render_texture(&node, Some(&viewport)))
}

pub fn restoring(
    restore: impl FnOnce(),
    run: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let result = run();
    restore();
    result
}

fn high_contrast_settings() -> Result<gio::Settings, String> {
    let source =
        gio::SettingsSchemaSource::default().ok_or("there is no GSettings schema source")?;
    if source.lookup(HIGH_CONTRAST_SCHEMA, true).is_none() {
        return Err(format!(
            "the {HIGH_CONTRAST_SCHEMA} schema is not installed"
        ));
    }
    Ok(gio::Settings::new(HIGH_CONTRAST_SCHEMA))
}

/// A window render read back as RGBA, addressed in the window's logical coordinates, as
/// `compute_bounds` against the window gives them.
pub struct WindowPixels {
    bytes: glib::Bytes,
    stride: usize,
    width: usize,
    height: usize,
    scale_x: f32,
    scale_y: f32,
}

impl WindowPixels {
    pub fn new(texture: &gdk::Texture, window: &impl IsA<gtk::Widget>) -> Result<Self, String> {
        let (window_width, window_height) = (window.width(), window.height());
        if window_width <= 0 || window_height <= 0 {
            return Err("the window has no size".to_owned());
        }
        let mut downloader = gdk::TextureDownloader::new(texture);
        downloader.set_format(gdk::MemoryFormat::R8g8b8a8);
        let (bytes, stride) = downloader.download_bytes();
        Ok(Self {
            bytes,
            stride,
            width: usize::try_from(texture.width()).unwrap_or_default(),
            height: usize::try_from(texture.height()).unwrap_or_default(),
            scale_x: texture.width() as f32 / window_width as f32,
            scale_y: texture.height() as f32 / window_height as f32,
        })
    }

    /// The most frequent color among the pixels wholly inside `area`, clipped to the render.
    pub fn dominant(&self, area: &graphene::Rect) -> Result<[u8; 4], String> {
        let columns = Self::span(area.x(), area.width(), self.scale_x, self.width);
        let rows = Self::span(area.y(), area.height(), self.scale_y, self.height);
        let mut counts = HashMap::<[u8; 4], usize>::new();
        for y in rows {
            for x in columns.clone() {
                *counts.entry(self.pixel(x, y)).or_default() += 1;
            }
        }
        counts
            .into_iter()
            .max_by_key(|&(rgba, count)| (count, rgba))
            .map(|(rgba, _)| rgba)
            .ok_or_else(|| format!("{area:?} covers no pixel of the render"))
    }

    pub fn at(&self, point: &graphene::Point) -> Result<[u8; 4], String> {
        let x = (point.x() * self.scale_x).floor();
        let y = (point.y() * self.scale_y).floor();
        if x < 0.0 || y < 0.0 || x >= self.width as f32 || y >= self.height as f32 {
            return Err(format!("{point:?} is outside the render"));
        }
        Ok(self.pixel(x as usize, y as usize))
    }

    fn span(start: f32, length: f32, scale: f32, limit: usize) -> std::ops::Range<usize> {
        let first = (start * scale).ceil().clamp(0.0, limit as f32) as usize;
        let end = ((start + length) * scale).floor().clamp(0.0, limit as f32) as usize;
        first..end.max(first)
    }

    fn pixel(&self, x: usize, y: usize) -> [u8; 4] {
        let offset = y * self.stride + x * 4;
        let mut rgba = [0; 4];
        rgba.copy_from_slice(&self.bytes[offset..offset + 4]);
        rgba
    }
}

pub fn hex([red, green, blue, alpha]: [u8; 4]) -> String {
    format!("#{red:02x}{green:02x}{blue:02x}{alpha:02x}")
}

/// A virtual keyboard from a mutter remote desktop session; the session lives as long as the
/// connection that created it.
struct Keyboard {
    connection: gio::DBusConnection,
    session: String,
}

impl Keyboard {
    fn start() -> Result<Self, String> {
        let connection = gio::bus_get_sync(gio::BusType::Session, None::<&gio::Cancellable>)
            .map_err(|error| format!("cannot reach the session bus: {error}"))?;
        let reply = connection
            .call_sync(
                Some(REMOTE_DESKTOP),
                REMOTE_DESKTOP_PATH,
                REMOTE_DESKTOP,
                "CreateSession",
                None,
                Some(glib::VariantTy::new("(o)").expect("a valid type")),
                gio::DBusCallFlags::NONE,
                DBUS_TIMEOUT_MS,
                None::<&gio::Cancellable>,
            )
            .map_err(|error| {
                format!("mutter's remote desktop service is unavailable, so no keys can be sent: {error}")
            })?;
        let session = reply
            .child_value(0)
            .str()
            .ok_or("mutter returned no remote desktop session")?
            .to_owned();
        let keyboard = Self {
            connection,
            session,
        };
        keyboard.call("Start", None)?;
        keyboard.key(keysym::SHIFT_L, true)?;
        keyboard.key(keysym::SHIFT_L, false)?;
        Ok(keyboard)
    }

    fn call(&self, method: &str, parameters: Option<glib::Variant>) -> Result<(), String> {
        self.connection
            .call_sync(
                Some(REMOTE_DESKTOP),
                &self.session,
                REMOTE_DESKTOP_SESSION,
                method,
                parameters.as_ref(),
                None,
                gio::DBusCallFlags::NONE,
                DBUS_TIMEOUT_MS,
                None::<&gio::Cancellable>,
            )
            .map(drop)
            .map_err(|error| format!("the remote desktop {method} call failed: {error}"))
    }

    fn key(&self, keysym: u32, pressed: bool) -> Result<(), String> {
        self.call("NotifyKeyboardKeysym", Some((keysym, pressed).to_variant()))
    }

    fn chord(&self, modifiers: &[u32], keysym: u32) -> Result<(), String> {
        for &modifier in modifiers {
            self.key(modifier, true)?;
        }
        self.key(keysym, true)?;
        self.key(keysym, false)?;
        for &modifier in modifiers.iter().rev() {
            self.key(modifier, false)?;
        }
        Ok(())
    }
}

fn popover_origin(window: &CommitnoteWindow, popover: &gtk::Popover) -> Result<(f64, f64), String> {
    let surface = popover.surface().ok_or("the popover has no surface")?;
    let popup = surface
        .downcast_ref::<gtk::gdk::Popup>()
        .ok_or("the popover is not a popup surface")?;
    let (inner_x, inner_y) = popover.surface_transform();
    let (outer_x, outer_y) = window.surface_transform();
    Ok((
        f64::from(popup.position_x()) + inner_x - outer_x,
        f64::from(popup.position_y()) + inner_y - outer_y,
    ))
}

/// Puts the app icons where the icon theme finds them under the app id, as installing does.
fn install_app_icons(icon_dir: &Path) -> Result<(), String> {
    let base_id = config::APP_ID.trim_end_matches(".Devel");
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("data/icons/hicolor");
    for (size, suffix) in [("scalable", ""), ("symbolic", "-symbolic")] {
        let target = icon_dir.join("hicolor").join(size).join("apps");
        std::fs::create_dir_all(&target)
            .and_then(|()| {
                std::fs::copy(
                    source
                        .join(size)
                        .join("apps")
                        .join(format!("{base_id}{suffix}.svg")),
                    target.join(format!("{}{suffix}.svg", config::APP_ID)),
                )
            })
            .map_err(|error| format!("cannot install the app icons: {error}"))?;
    }
    let display = gtk::gdk::Display::default().ok_or("there is no display")?;
    gtk::IconTheme::for_display(&display).add_search_path(icon_dir);
    Ok(())
}

fn layout_signature(root: &gtk::Widget) -> u64 {
    use std::hash::{DefaultHasher, Hash, Hasher};

    let mut hasher = DefaultHasher::new();
    for widget in descendants(root) {
        if widget.is_mapped() {
            let bounds = widget.compute_bounds(root);
            (
                widget.width(),
                widget.height(),
                bounds.map(|rect| (rect.x() as i32, rect.y() as i32)),
            )
                .hash(&mut hasher);
        }
    }
    hasher.finish()
}

pub fn descendants(root: &gtk::Widget) -> Vec<gtk::Widget> {
    let mut found = Vec::new();
    let mut pending = vec![root.clone()];
    while let Some(widget) = pending.pop() {
        let mut child = widget.last_child();
        while let Some(current) = child {
            child = current.prev_sibling();
            pending.push(current);
        }
        found.push(widget);
    }
    found
}

pub fn route_name(route: &Route) -> &'static str {
    match route {
        Route::Starting => "starting",
        Route::StartupFailed { .. } => "startup failed",
        Route::Token => "token",
        Route::RepositoryList { .. } => "repositories",
        Route::Unlock { .. } => "unlock",
        Route::Initialize { .. } => "initialize",
        Route::Unusable { .. } => "unusable",
        Route::NotesRepoCreated => "notes repo created",
        Route::Loading { failure: None } => "loading",
        Route::Loading { failure: Some(_) } => "loading failed",
        Route::Notes => "notes",
        Route::KeyChanged { .. } => "key changed",
        Route::NotesRepoGone { .. } => "notes repo gone",
    }
}

fn accessible(widget: &impl IsA<gtk::Widget>) -> &gtk::Accessible {
    widget.upcast_ref::<gtk::Widget>().upcast_ref()
}

fn check_failure(message: *mut std::ffi::c_char) -> Option<String> {
    if message.is_null() {
        return None;
    }
    let text = unsafe { std::ffi::CStr::from_ptr(message) }
        .to_string_lossy()
        .into_owned();
    unsafe { glib::ffi::g_free(message.cast()) };
    Some(text)
}

pub fn assert_named(widget: &impl IsA<gtk::Widget>, expected: &str) -> Result<(), String> {
    let label = std::ffi::CString::new(expected).map_err(|error| error.to_string())?;
    let failure = check_failure(unsafe {
        gtk::ffi::gtk_test_accessible_check_property(
            accessible(widget).to_glib_none().0,
            gtk::ffi::GTK_ACCESSIBLE_PROPERTY_LABEL,
            label.as_ptr(),
        )
    });
    match failure {
        Some(failure) => Err(format!(
            "{} is not named {expected:?}: {failure}",
            describe(widget.upcast_ref::<gtk::Widget>())
        )),
        None => Ok(()),
    }
}

/// `relation` takes an integer value, such as a row or column index or count.
pub fn assert_relation(
    widget: &impl IsA<gtk::Widget>,
    relation: gtk::ffi::GtkAccessibleRelation,
    expected: i32,
) -> Result<(), String> {
    let failure = check_failure(unsafe {
        gtk::ffi::gtk_test_accessible_check_relation(
            accessible(widget).to_glib_none().0,
            relation,
            expected,
        )
    });
    match failure {
        Some(failure) => Err(format!(
            "{} does not have the relation {relation} = {expected}: {failure}",
            describe(widget.upcast_ref::<gtk::Widget>())
        )),
        None => Ok(()),
    }
}

pub fn assert_role(
    widget: &impl IsA<gtk::Widget>,
    expected: gtk::AccessibleRole,
) -> Result<(), String> {
    let role = widget.upcast_ref::<gtk::Widget>().accessible_role();
    if role == expected {
        Ok(())
    } else {
        Err(format!(
            "{} has the role {role:?}, not {expected:?}",
            describe(widget.upcast_ref::<gtk::Widget>())
        ))
    }
}

pub fn assert_checked(widget: &impl IsA<gtk::Widget>, checked: bool) -> Result<(), String> {
    let tristate = if checked {
        gtk::ffi::GTK_ACCESSIBLE_TRISTATE_TRUE
    } else {
        gtk::ffi::GTK_ACCESSIBLE_TRISTATE_FALSE
    };
    let failure = check_failure(unsafe {
        gtk::ffi::gtk_test_accessible_check_state(
            accessible(widget).to_glib_none().0,
            gtk::ffi::GTK_ACCESSIBLE_STATE_CHECKED,
            tristate,
        )
    });
    match failure {
        Some(failure) => Err(format!(
            "{} is not checked={checked}: {failure}",
            describe(widget.upcast_ref::<gtk::Widget>())
        )),
        None => Ok(()),
    }
}

/// `selected = false` expects the state not to be set at all.
pub fn assert_selected(widget: &impl IsA<gtk::Widget>, selected: bool) -> Result<(), String> {
    let failure = if selected {
        check_failure(unsafe {
            gtk::ffi::gtk_test_accessible_check_state(
                accessible(widget).to_glib_none().0,
                gtk::ffi::GTK_ACCESSIBLE_STATE_SELECTED,
                gtk::ffi::GTK_ACCESSIBLE_TRISTATE_TRUE,
            )
        })
    } else {
        let set = unsafe {
            gtk::ffi::gtk_test_accessible_has_state(
                accessible(widget).to_glib_none().0,
                gtk::ffi::GTK_ACCESSIBLE_STATE_SELECTED,
            )
        } != 0;
        set.then(|| "the state is set".to_owned())
    };
    match failure {
        Some(failure) => Err(format!(
            "{} is not selected={selected}: {failure}",
            describe(widget.upcast_ref::<gtk::Widget>())
        )),
        None => Ok(()),
    }
}

pub fn assert_presentation(widget: &impl IsA<gtk::Widget>) -> Result<(), String> {
    let role = widget.upcast_ref::<gtk::Widget>().accessible_role();
    if role == gtk::AccessibleRole::Presentation {
        Ok(())
    } else {
        Err(format!(
            "{} has the role {role:?}, not Presentation",
            describe(widget.upcast_ref::<gtk::Widget>())
        ))
    }
}

fn describe(widget: &gtk::Widget) -> String {
    if widget.widget_name().is_empty() {
        widget.type_().name().to_owned()
    } else {
        format!("{} {:?}", widget.type_().name(), widget.widget_name())
    }
}
