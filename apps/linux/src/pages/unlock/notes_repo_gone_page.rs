use std::cell::{Cell, OnceCell, RefCell};

use adw::prelude::*;
use adw::subclass::prelude::*;
use gtk4::{self as gtk, glib};
use libadwaita as adw;

use crate::export;
use crate::model::{AppModel, UserError};

mod imp {
    use super::*;

    #[derive(Debug, Default, gtk::CompositeTemplate)]
    #[template(resource = "/io/github/marcinjahn/commitnote/ui/notes-repo-gone-page.ui")]
    pub struct NotesRepoGonePage {
        #[template_child]
        pub(super) status_page: TemplateChild<adw::StatusPage>,
        #[template_child]
        pub(super) export_button: TemplateChild<gtk::Button>,
        #[template_child]
        pub(super) remove_button: TemplateChild<gtk::Button>,
        #[template_child]
        pub(super) notice_label: TemplateChild<gtk::Label>,
        #[template_child]
        pub(super) error_label: TemplateChild<gtk::Label>,
        pub(super) model: OnceCell<AppModel>,
        pub(super) busy: Cell<bool>,
        pub(super) route_handler: RefCell<Option<glib::SignalHandlerId>>,
    }

    #[glib::object_subclass]
    impl ObjectSubclass for NotesRepoGonePage {
        const NAME: &'static str = "CommitnoteNotesRepoGonePage";
        type Type = super::NotesRepoGonePage;
        type ParentType = adw::NavigationPage;

        fn class_init(klass: &mut Self::Class) {
            klass.bind_template();
        }

        fn instance_init(obj: &glib::subclass::InitializingObject<Self>) {
            obj.init_template();
        }
    }

    impl ObjectImpl for NotesRepoGonePage {
        fn dispose(&self) {
            if let (Some(model), Some(handler)) = (self.model.get(), self.route_handler.take()) {
                model.disconnect(handler);
            }
        }
    }

    impl WidgetImpl for NotesRepoGonePage {}
    impl NavigationPageImpl for NotesRepoGonePage {}
}

glib::wrapper! {
    pub struct NotesRepoGonePage(ObjectSubclass<imp::NotesRepoGonePage>)
        @extends adw::NavigationPage, gtk::Widget,
        @implements gtk::Accessible, gtk::Buildable, gtk::ConstraintTarget;
}

impl NotesRepoGonePage {
    pub fn new(model: &AppModel) -> Self {
        let page: Self = glib::Object::new();
        let imp = page.imp();
        let _ = imp.model.set(model.clone());
        imp.export_button.connect_clicked(glib::clone!(
            #[weak(rename_to = page)]
            page,
            move |_| {
                let parent = page.root().and_downcast::<gtk::Window>();
                page.run(|model| async move {
                    export::export_notes(&model, parent.as_ref(), false).await
                });
            }
        ));
        imp.remove_button.connect_clicked(glib::clone!(
            #[weak(rename_to = page)]
            page,
            move |_| page
                .run(|model| async move { model.remove_from_device().await.map(|()| None) })
        ));
        let handler = model.connect_route_changed(glib::clone!(
            #[weak(rename_to = page)]
            page,
            move |_| page.refresh()
        ));
        imp.route_handler.replace(Some(handler));
        page.refresh();
        page
    }

    fn model(&self) -> &AppModel {
        self.imp()
            .model
            .get()
            .expect("the page is created with a model")
    }

    fn refresh(&self) {
        let Some(view) = self.model().notes_repo_gone() else {
            return;
        };
        self.set_title(&view.title);
        let status = &self.imp().status_page;
        status.set_title(&view.title);
        status.set_description(Some(&glib::markup_escape_text(&view.message)));
        self.imp().remove_button.set_label(&view.remove_label);
        let export = &self.imp().export_button;
        export.set_label(&view.export_label);
        export.set_visible(!view.export_label.is_empty());
    }

    fn set_busy(&self, busy: bool) {
        let imp = self.imp();
        imp.busy.set(busy);
        imp.export_button.set_sensitive(!busy);
        imp.remove_button.set_sensitive(!busy);
    }

    /// Runs `action`, then shows the notice it resolves or the error it fails with.
    fn run<F, Fut>(&self, action: F)
    where
        F: FnOnce(AppModel) -> Fut,
        Fut: std::future::Future<Output = Result<Option<String>, UserError>> + 'static,
    {
        let imp = self.imp();
        if imp.busy.get() {
            return;
        }
        imp.error_label.set_visible(false);
        imp.notice_label.set_visible(false);
        self.set_busy(true);
        let future = action(self.model().clone());
        glib::spawn_future_local(glib::clone!(
            #[weak(rename_to = page)]
            self,
            async move {
                let result = future.await;
                page.set_busy(false);
                let (label, text) = match result {
                    Ok(None) => return,
                    Ok(Some(notice)) => (&page.imp().notice_label, notice),
                    Err(error) => (&page.imp().error_label, error.message),
                };
                label.set_text(&text);
                label.set_visible(true);
            }
        ));
    }
}
