//! Page 10 — Motion Graphics, Titles, Shapes, Vector & Brand Kit Studio Bar:
//! Dual-mode studio bar offering Title Templates, Lower Thirds, Social Callouts,
//! 6 Vector Shapes, Full Alignment Grid, 3D/Shadow FX, and Team Brand Kit presets.

use egui::{Color32, CornerRadius, RichText, Stroke, Vec2};
use serde_json::json;

use crate::appearance::kalantra_palette as pal;
use crate::kalantraApp;

use super::{gold_button, royal_button};

pub fn show(app: &mut kalantraApp, ui: &mut egui::Ui) {
    let ctx = ui.ctx().clone();
    let tab_id = egui::Id::unique("kalantra.motion.tab");
    let mut tab: String = ui.ctx().data_mut(|d| d.get_temp(tab_id)).unwrap_or_else(|| "motion".into());

    ui.horizontal_wrapped(|ui| {
        ui.label(RichText::new("10 · MOTION, GRAPHICS & BRAND KIT").strong().size(11.5).color(pal::GOLD_BRIGHT));
        ui.separator();
        for (id, label) in [("motion", "Titles & Vectors"), ("brand", "Brand Kit"), ("market", "Marketplace")] {
            let active = tab == id;
            let btn = egui::Button::new(RichText::new(label).size(11.0).strong().color(if active { pal::OBSIDIAN_BG } else { Color32::WHITE }))
                .fill(if active { pal::GOLD } else { Color32::from_rgb(26, 30, 40) })
                .corner_radius(CornerRadius::same(4));
            if ui.add(btn).clicked() {
                tab = id.into();
                ui.ctx().data_mut(|d| d.insert_temp(tab_id, tab.clone()));
            }
        }
        ui.separator();
        if gold_button(ui, "+ Hero Title").clicked() {
            let _ = crate::menus::invoke(app, &ctx, "graphics.newText", json!({"text": "KALANTRA TITLE"}));
        }
        if royal_button(ui, "+ Lower Third").clicked() {
            let _ = crate::menus::invoke(app, &ctx, "graphics.newText", json!({"text": "Speaker Name · Creative Director"}));
        }
        if royal_button(ui, "+ Social Callout").clicked() {
            let _ = crate::menus::invoke(app, &ctx, "graphics.newText", json!({"text": "SUBSCRIBE · NEW EPISODE"}));
        }
        if royal_button(ui, "+ Glow Title FX").clicked() {
            let _ = crate::menus::invoke(app, &ctx, "graphics.newText", json!({"text": "NEON GLOW"}));
            let _ = app.session.execute("effects.apply", json!({"effect": "edge_glow"}));
        }
        ui.separator();
        if ui.button("Properties").clicked() {
            app.show_panel(crate::dock::PanelKind::Properties);
        }
        if ui.button("Essential Graphics").clicked() {
            app.show_panel(crate::dock::PanelKind::EssentialGraphics);
        }
    });

    ui.add_space(4.0);
    if tab == "market" {
        ui.horizontal_wrapped(|ui| {
            ui.label(RichText::new("Creator .fcgt Marketplace:").small().color(pal::GOLD_BRIGHT));
            for (name, text, fx) in [
                ("Imperial Lower Third", "NAME · EXECUTIVE PRODUCER", Some("drop_shadow")),
                ("Kinetic Title Pack", "CHAPTER ONE", Some("edge_glow")),
                ("Broadcast Bug", "LIVE · HD", None),
                ("Vertical Hook Callout", "WAIT FOR THE END", Some("drop_shadow")),
                ("Cinema Gold Look", "DIRECTOR'S CUT", Some("lumetri")),
            ] {
                if ui.button(format!("⬇ {name}")).on_hover_text("Install & place template on timeline (API: /api/v1/marketplace/templates)").clicked() {
                    let _ = crate::menus::invoke(app, &ctx, "graphics.newText", json!({"text": text}));
                    if let Some(eff) = fx
                        && let Some(cid) = super::ensure_clip_ready(app)
                    {
                        let _ = app.session.execute("effects.apply", json!({"clips": [cid], "effect": eff}));
                    }
                    app.ui.status = format!("Installed & applied marketplace template: {name}");
                }
            }
            ui.label(RichText::new("API: GET/POST /api/v1/marketplace/templates").small().color(Color32::GRAY));
        });
    } else if tab == "brand" {
        ui.horizontal_wrapped(|ui| {
            ui.label(RichText::new("Brand Palette:").small().color(Color32::GRAY));
            for (name, c) in [
                ("Gold", pal::GOLD_BRIGHT),
                ("Obsidian", Color32::from_rgb(16, 18, 24)),
                ("Royal Teal", pal::ROYAL_BLUE_BRIGHT),
                ("Ivory", Color32::from_rgb(243, 241, 236)),
                ("Cinema Red", Color32::from_rgb(214, 72, 72)),
            ] {
                let (rect, resp) = ui.allocate_exact_size(Vec2::new(18.0, 18.0), egui::Sense::click());
                ui.painter().rect_filled(rect, CornerRadius::same(4), c);
                ui.painter().rect_stroke(rect, CornerRadius::same(4), Stroke::new(1.0, Color32::from_rgb(90, 96, 112)), egui::StrokeKind::Inside);
                if resp.on_hover_text(format!("Apply brand swatch: {name}")).clicked() {
                    app.ui.status = format!("Brand swatch selected: {name}");
                }
            }
            ui.separator();
            if gold_button(ui, "+ Branded Intro").clicked() {
                let _ = crate::menus::invoke(app, &ctx, "graphics.newText", json!({"text": app.session.project.name}));
                app.ui.status = "Added branded title card using project name".into();
            }
            if royal_button(ui, "+ Brand Watermark").clicked() {
                let _ = crate::menus::invoke(app, &ctx, "graphics.newText", json!({"text": format!("© {}", app.session.project.name)}));
                app.ui.status = "Added brand watermark text layer".into();
            }
            if ui.button("End Credit Roll").clicked() {
                let _ = crate::menus::invoke(app, &ctx, "graphics.newText", json!({"text": "Directed by\nKalantra Studio\n\nEdited with\nKalantra"}));
            }
            ui.label(RichText::new("Fonts: Inter · JetBrains Mono · Noto Serif").small().color(Color32::GRAY));
        });
    } else {
        ui.horizontal_wrapped(|ui| {
            ui.label(RichText::new("Vectors:").small().color(Color32::GRAY));
            for (lbl, shape, sides) in [
                ("□ Rect", "rectangle", 4),
                ("◯ Ellipse", "ellipse", 4),
                ("△ Triangle", "polygon", 3),
                ("⬠ Pentagon", "polygon", 5),
                ("⬡ Hexagon", "polygon", 6),
                ("⬢ Octagon", "polygon", 8),
            ] {
                if ui.button(lbl).clicked() {
                    let _ = crate::menus::invoke(app, &ctx, "graphics.newShape", json!({"shape": shape, "sides": sides, "seconds": 5.0}));
                }
            }
            ui.separator();
            ui.label(RichText::new("Align:").small().color(Color32::GRAY));
            for (lbl, cmd) in [
                ("⇤ L", "graphics.alignFrame.left"),
                ("↔ H", "graphics.alignFrame.hcenter"),
                ("⇥ R", "graphics.alignFrame.right"),
                ("↕ V", "graphics.alignFrame.vcenter"),
            ] {
                if ui.small_button(lbl).clicked() {
                    let _ = crate::menus::invoke(app, &ctx, cmd, json!({}));
                }
            }
            ui.separator();
            if ui.button("+ 3D Tilt").clicked()
                && let Some(cid) = super::ensure_clip_ready(app)
            {
                let _ = app.session.execute("effects.apply", json!({"clips": [cid], "effect": "basic_3d"}));
            }
            if ui.button("+ Drop Shadow").clicked()
                && let Some(cid) = super::ensure_clip_ready(app)
            {
                let _ = app.session.execute("effects.apply", json!({"clips": [cid], "effect": "drop_shadow"}));
            }
            if ui.button("+ Edge Glow").clicked()
                && let Some(cid) = super::ensure_clip_ready(app)
            {
                let _ = app.session.execute("effects.apply", json!({"clips": [cid], "effect": "edge_glow"}));
            }
        });
    }
}
