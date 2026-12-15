use std::cell::OnceCell;

use adw::prelude::*;
use adw::subclass::prelude::*;
use gtk4::{self as gtk, glib};
use libadwaita as adw;

use crate::model::AppModel;

mod imp {
    use super::*;

    #[derive(Debug, Default, gtk::CompositeTemplate)]
    #[template(resource = "/io/github/marcinjahn/commitnote/ui/notes-repo-created-page.ui")]
    pub struct NotesRepoCreatedPage {
        #[template_child]
        pub(super) id_label: TemplateChild<gtk::Label>,
        #[template_child]
        pub(super) copy_button: TemplateChild<gtk::Button>,
        #[template_child]
        pub(super) continue_button: TemplateChild<gtk::Button>,
        pub(super) model: OnceCell<AppModel>,
    }

    #[glib::object_subclass]
    impl ObjectSubclass for NotesRepoCreatedPage {
        const NAME: &'static str = "CommitnoteNotesRepoCreatedPage";
        type Type = super::NotesRepoCreatedPage;
        type ParentType = adw::NavigationPage;

        fn class_init(klass: &mut Self::Class) {
            klass.bind_template();
        }

        fn instance_init(obj: &glib::subclass::InitializingObject<Self>) {
            obj.init_template();
        }
    }

    impl ObjectImpl for NotesRepoCreatedPage {}
    impl WidgetImpl for NotesRepoCreatedPage {}
    impl NavigationPageImpl for NotesRepoCreatedPage {}
}

glib::wrapper! {
    pub struct NotesRepoCreatedPage(ObjectSubclass<imp::NotesRepoCreatedPage>)
        @extends adw::NavigationPage, gtk::Widget,
        @implements gtk::Accessible, gtk::Buildable, gtk::ConstraintTarget;
}

impl NotesRepoCreatedPage {
    pub fn new(model: &AppModel) -> Self {
        let page: Self = glib::Object::new();
        let imp = page.imp();
        let _ = imp.model.set(model.clone());
        imp.id_label
            .set_label(&model.created_notes_repo_id().unwrap_or_default());
        imp.copy_button.connect_clicked(glib::clone!(
            #[weak(rename_to = page)]
            page,
            move |_| {
                page.clipboard().set_text(&page.imp().id_label.label());
                page.model().show_toast("Notes repo ID copied.");
            }
        ));
        imp.continue_button.connect_clicked(glib::clone!(
            #[weak(rename_to = page)]
            page,
            move |_| page.model().finish_notes_repo_creation()
        ));
        page
    }

    fn model(&self) -> &AppModel {
        self.imp()
            .model
            .get()
            .expect("the page is created with a model")
    }
}
