//! Tantra, the AI editing assistant, as a dock panel (docs/tantra/PANEL_PLAN.md).
//!
//! The editor lays the panel out like any other: tabs, splits, workspaces, the Window menu. Its
//! body belongs to a host: the desktop app's web view (`apps/kalantra/src/tantra_panel.rs`),
//! placed after each frame over the rectangle [`visible_rect`] gives. The body drawn here is only
//! the background under the web view, or a note when there is no host or the page is not Edit
//! (Tantra is on the Edit page only, for now).
//!
//! A web view is drawn above everything egui draws, so it is hidden whenever egui shows something
//! over the panel: a menu, popup, dialog, tooltip, notice or floating window.

use craft::behavior::dock::Action;
use craft::ui::contract::Show as _;
use egui::{CornerRadius, LayerId, Rect};

use crate::appearance::kalantra_palette as pal;
use crate::dock::{LayoutExt as _, PanelKind};
use crate::kalantraApp;
use crate::panels::kalantra::{KalantraPage, switch_page};

/// Where the panel's body was drawn this frame, and on which layer.
#[derive(Clone, Copy, Debug)]
pub struct Slot {
    pub rect: Rect,
    pub layer: LayerId,
}

pub fn show(app: &mut kalantraApp, ui: &mut egui::Ui, rect: Rect) {
    if app.ui.kalantra.page != KalantraPage::Edit {
        super::empty_state(tl!("Tantra is on the Edit and Generative pages.")).show(ui);
        return;
    }
    if !app.tantra_host {
        super::empty_state(tl!("Tantra's panel is not available in this build.")).show(ui);
        return;
    }
    place(app, ui, rect);
}

/// Tantra's place on a page that draws it itself (the Generative page's right-hand column): the
/// host's web view is moved onto `rect`, as onto the dock tab.
pub fn page_column(app: &mut kalantraApp, ui: &mut egui::Ui, rect: Rect) {
    if !app.tantra_host {
        ui.painter().rect_filled(rect, CornerRadius::ZERO, pal::OBSIDIAN_BG);
        let mut inner = ui.new_child(egui::UiBuilder::new().max_rect(rect.shrink(12.0)));
        inner.label(tl!("Tantra's panel is not available in this build."));
        return;
    }
    place(app, ui, rect);
}

fn place(app: &mut kalantraApp, ui: &mut egui::Ui, rect: Rect) {
    ui.painter().rect_filled(rect, CornerRadius::ZERO, pal::OBSIDIAN_BG);
    app.tantra_slot = Some(Slot { rect, layer: ui.layer_id() });
}

/// After a frame: where the host should show Tantra, in points, or `None` to hide it. `None` when
/// the panel's body was not drawn this frame (closed, a tab behind another, another page, the
/// Program monitor full screen) or a menu, popup or dialog egui drew in this frame lies over it.
pub fn visible_rect(app: &mut kalantraApp, ctx: &egui::Context) -> Option<Rect> {
    let slot = app.tantra_slot.take()?;
    let covered = ctx.memory(|m| {
        m.areas()
            .visible_layer_ids()
            .into_iter()
            // A tooltip does not count: egui keeps one up while its widget has keyboard focus, and
            // a panel that went blank for a tooltip at its edge would stay blank until focus moved.
            .filter(|layer| layer.order != egui::Order::Tooltip && layer.order > slot.layer.order)
            .any(|layer| m.area_rect(layer.id).is_some_and(|r| r.intersects(slot.rect)))
    });
    (!covered).then_some(slot.rect)
}

/// Whether Tantra is open where the page shows it: its tab in front on the Edit page, its column on
/// the Generative page.
pub fn is_shown(app: &kalantraApp) -> bool {
    match app.ui.kalantra.page {
        KalantraPage::Edit => app.ui.dock.is_visible(PanelKind::Tantra),
        KalantraPage::Generative => app.ui.kalantra.gen_tantra_open,
        _ => false,
    }
}

/// Opens Tantra's panel (Ctrl+Alt+Shift+T): on the Edit page, its tab in front. Without an open
/// project the page is left as it is (the Edit page would make one), and the panel stays closed.
pub fn open(app: &mut kalantraApp) -> bool {
    if app.ui.kalantra.page == KalantraPage::Generative {
        app.ui.kalantra.gen_tantra_open = true;
        return true;
    }
    if app.ui.kalantra.page != KalantraPage::Edit {
        if !app.project_open() {
            return false;
        }
        switch_page(app, KalantraPage::Edit);
    }
    app.show_panel(PanelKind::Tantra);
    true
}

/// Closes Tantra's panel if it is shown, opens it otherwise (Ctrl+Alt+Shift+H).
pub fn toggle(app: &mut kalantraApp) {
    if app.ui.kalantra.page == KalantraPage::Generative {
        app.ui.kalantra.gen_tantra_open = !app.ui.kalantra.gen_tantra_open;
        return;
    }
    if is_shown(app) {
        if let Err(e) = app.apply_dock(Action::close(PanelKind::Tantra)) {
            log::warn!("could not close Tantra's panel: {e}");
        }
    } else {
        open(app);
    }
}
