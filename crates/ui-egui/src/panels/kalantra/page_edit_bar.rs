//! Page 05 — Pro Cut / Edit Studio Bar:
//! Calm, minimal primary bar (+ Import, AI Studio, Undo, Split, Zoom, 2 organized menus)
//! plus a right-aligned live context badge and compact shortcut/status micro-strip.

use egui::{Color32, CornerRadius, Margin, RichText, Stroke, Vec2};
use serde_json::json;

use crate::appearance::kalantra_palette as pal;
use crate::kalantraApp;

use super::{gold_button, royal_button};

const PILL_BG: Color32 = Color32::from_rgb(28, 33, 45);
const PILL_BORDER: Color32 = Color32::from_rgb(56, 65, 84);
const GOLD_PILL_BG: Color32 = Color32::from_rgba_premultiplied(64, 50, 22, 235);
const TEXT_MAIN: Color32 = Color32::from_rgb(232, 236, 244);

fn run(app: &mut kalantraApp, ctx: &egui::Context, cmd: &str, params: serde_json::Value) {
    if matches!(cmd, "sequence.addEdit" | "edit.rippleDelete" | "graphics.newShape" | "graphics.newText" | "clip.speedDuration" | "clip.frameHold") {
        let _ = super::ensure_clip_ready(app);
    }
    if let Err(e) = crate::menus::invoke(app, ctx, cmd, params) {
        app.ui.status = e;
    }
}

fn bar_pill(ui: &mut egui::Ui, label: &str, active: bool) -> egui::Response {
    ui.add(
        egui::Button::new(RichText::new(label).size(11.0).color(if active { pal::GOLD_BRIGHT } else { TEXT_MAIN }))
            .fill(if active { GOLD_PILL_BG } else { PILL_BG })
            .stroke(Stroke::new(1.0, if active { pal::GOLD } else { PILL_BORDER }))
            .corner_radius(CornerRadius::same(5))
            .min_size(Vec2::new(0.0, 24.0)),
    )
}

fn menu_item(ui: &mut egui::Ui, title: &str, desc: &str) -> bool {
    let clicked = ui.button(RichText::new(title).strong().size(11.5).color(TEXT_MAIN)).clicked();
    ui.label(RichText::new(desc).size(10.0).color(Color32::GRAY));
    ui.add_space(2.0);
    clicked
}

pub fn show(app: &mut kalantraApp, ui: &mut egui::Ui) {
    let ctx = ui.ctx().clone();
    let cur_speed_raw = super::ensure_clip_ready(app)
        .and_then(|cid| app.session.active_sequence().and_then(|q| q.find_item(kalantra_project::ClipId(cid))).map(|(_, it)| it.speed))
        .unwrap_or(1.0);
    let speed_x = if cur_speed_raw > 10.0 { cur_speed_raw / 100.0 } else { cur_speed_raw };
    let mc = app.ui.program.multicam;
    let use_proxies = app.session.media.use_proxies();

    // Row 1: Calm minimal bar with essentials, segmented Zoom, 2 menus, and right-aligned context pill
    egui::Frame::new()
        .fill(Color32::from_rgb(20, 24, 33))
        .stroke(Stroke::new(1.0, Color32::from_rgb(44, 52, 68)))
        .corner_radius(CornerRadius::same(7))
        .inner_margin(Margin::symmetric(10, 6))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 6.0;

                ui.label(RichText::new("05 · EDIT").strong().size(11.5).color(pal::GOLD_BRIGHT));
                ui.separator();

                if gold_button(ui, "+ Import").on_hover_text("Import Video / Image / Audio").clicked() {
                    run(app, &ctx, "file.import", json!({}));
                }
                if royal_button(ui, "✦ AI Studio").on_hover_text("Open Generative Media Studio (Page 12)").clicked() {
                    super::switch_page(app, super::KalantraPage::Generative);
                }

                ui.separator();
                if bar_pill(ui, "↶ Undo", false).clicked() {
                    run(app, &ctx, "edit.undo", json!({}));
                }
                if bar_pill(ui, "✂ Split", false).on_hover_text("Split clip at playhead (Cmd/Ctrl+K)").clicked() {
                    run(app, &ctx, "sequence.addEdit", json!({}));
                }

                ui.separator();
                // Segmented Timeline Zoom pill
                if bar_pill(ui, "-", false).on_hover_text("Zoom Out Timeline (-)").clicked() {
                    run(app, &ctx, "view.zoomOut", json!({}));
                }
                if bar_pill(ui, "Fit", false).on_hover_text("Fit Sequence (\\)").clicked() {
                    run(app, &ctx, "view.zoomToSequence", json!({}));
                }
                if bar_pill(ui, "+", false).on_hover_text("Zoom In Timeline (=)").clicked() {
                    run(app, &ctx, "view.zoomIn", json!({}));
                }

                ui.separator();

                // Menu 1: Edit Tools (all timeline, multicam, proxy & finishing tools)
                ui.menu_button(RichText::new("Edit Tools  v").size(11.0).color(TEXT_MAIN), |ui| {
                    ui.set_min_width(275.0);
                    ui.label(RichText::new("HISTORY & CUTTING").strong().size(10.0).color(pal::GOLD_BRIGHT));
                    if menu_item(ui, "Redo", "Re-apply the last undone timeline change") {
                        run(app, &ctx, "edit.redo", json!({}));
                        ui.close();
                    }
                    if menu_item(ui, "Ripple Delete", "Delete selected clip and close the timeline gap") {
                        run(app, &ctx, "edit.rippleDelete", json!({}));
                        ui.close();
                    }
                    if menu_item(ui, "Insert (,)", "Insert source clip at playhead, pushing later clips right") {
                        run(app, &ctx, "source.insert", json!({}));
                        ui.close();
                    }
                    if menu_item(ui, "Overwrite (.)", "Place source clip at playhead over existing material") {
                        run(app, &ctx, "source.overwrite", json!({}));
                        ui.close();
                    }
                    ui.separator();
                    ui.label(RichText::new("VIEW & FINISHING").strong().size(10.0).color(pal::GOLD_BRIGHT));
                    if menu_item(ui, if mc { "Multicam: ON ✓" } else { "Multicam View" }, "Switch between multi-camera angles in Program monitor") {
                        run(app, &ctx, "multicam.toggleView", json!({}));
                        ui.close();
                    }
                    if menu_item(ui, if use_proxies { "Proxies: ON ✓" } else { "Proxy Playback" }, "Use lightweight proxy media for smooth 4K/8K scrubbing") {
                        match app.session.execute("media.toggleProxies", json!({"enabled": !use_proxies})) {
                            Ok(r) => {
                                let n = r.get("clipsWithProxies").and_then(serde_json::Value::as_u64).unwrap_or(0);
                                app.ui.status = format!(
                                    "{} ({n} clip(s) have proxies)",
                                    if !use_proxies { "Proxy playback enabled" } else { "Original full-res playback enabled" }
                                );
                            }
                            Err(e) => app.ui.status = e.to_string(),
                        }
                        ui.close();
                    }
                    if menu_item(ui, "Stabilize Clip", "Apply Warp Stabilizer to smooth shaky camera footage")
                        && let Some(cid) = super::ensure_clip_ready(app)
                    {
                        match app.session.execute("effects.apply", json!({"clips": [cid], "effect": "warp_stabilizer"})) {
                            Ok(_) => app.ui.status = format!("Applied Stabilizer to clip #{cid}"),
                            Err(e) => app.ui.status = e.to_string(),
                        }
                        ui.close();
                    }
                    if menu_item(ui, "Render In -> Out", "Pre-render preview cache for heavy timeline effects") {
                        run(app, &ctx, "sequence.renderEffectsInToOut", json!({}));
                        ui.close();
                    }
                });

                // Menu 2: Clip & Retime (Crop, Quick Overlay Shapes, Speed & Inspector Panels)
                ui.menu_button(RichText::new("Clip & Retime  v").size(11.0).color(TEXT_MAIN), |ui| {
                    ui.set_min_width(295.0);
                    ui.label(RichText::new("CROP FRAME (%)").strong().size(10.0).color(pal::ROYAL_BLUE_BRIGHT));
                    ui.label(RichText::new("Trim edges of the selected clip or snap to 9:16 vertical.").size(10.0).color(Color32::GRAY));
                    let mut commit = false;
                    ui.horizontal(|ui| {
                        for (lbl, val) in [
                            ("L", &mut app.ui.kalantra.crop_left),
                            ("T", &mut app.ui.kalantra.crop_top),
                            ("R", &mut app.ui.kalantra.crop_right),
                            ("B", &mut app.ui.kalantra.crop_bottom),
                        ] {
                            ui.label(lbl);
                            let dr = ui.add(egui::DragValue::new(val).speed(0.5).range(0.0..=45.0).suffix("%"));
                            if dr.drag_stopped() || (dr.changed() && !dr.dragged()) {
                                commit = true;
                            }
                        }
                    });
                    ui.horizontal(|ui| {
                        if ui.button("Apply Crop").clicked() || commit {
                            let clip = super::ensure_clip_ready(app);
                            let _ = app.session.execute(
                                "kalantra.clip.crop",
                                json!({
                                    "clip": clip,
                                    "left": app.ui.kalantra.crop_left,
                                    "top": app.ui.kalantra.crop_top,
                                    "right": app.ui.kalantra.crop_right,
                                    "bottom": app.ui.kalantra.crop_bottom,
                                    "zoom": true,
                                }),
                            );
                        }
                        if ui.button("9:16 Crop").clicked() {
                            let clip = super::ensure_clip_ready(app);
                            app.ui.kalantra.crop_left = 21.8;
                            app.ui.kalantra.crop_right = 21.8;
                            app.ui.kalantra.crop_top = 0.0;
                            app.ui.kalantra.crop_bottom = 0.0;
                            let _ = app.session.execute(
                                "kalantra.clip.crop",
                                json!({"clip": clip, "left": 21.8, "top": 0.0, "right": 21.8, "bottom": 0.0, "zoom": true}),
                            );
                        }
                        if ui.button("Reset Crop").clicked() {
                            let clip = super::ensure_clip_ready(app);
                            app.ui.kalantra.crop_left = 0.0;
                            app.ui.kalantra.crop_top = 0.0;
                            app.ui.kalantra.crop_right = 0.0;
                            app.ui.kalantra.crop_bottom = 0.0;
                            let _ = app.session.execute(
                                "kalantra.clip.crop",
                                json!({"clip": clip, "left": 0.0, "top": 0.0, "right": 0.0, "bottom": 0.0, "zoom": false}),
                            );
                        }
                    });
                    ui.separator();
                    ui.label(RichText::new("QUICK OVERLAY & SHAPES").strong().size(10.0).color(pal::GOLD_BRIGHT));
                    ui.label(RichText::new("Add vector shapes, titles, or freeze-frame overlays at playhead.").size(10.0).color(Color32::GRAY));
                    ui.horizontal_wrapped(|ui| {
                        for (lbl, shape, sides) in [("□ Rect", "rectangle", 4), ("◯ Circle", "ellipse", 4), ("△ Triangle", "polygon", 3), ("⬡ Hex", "polygon", 6)] {
                            if ui.button(lbl).clicked() {
                                run(app, &ctx, "graphics.newShape", json!({"shape": shape, "sides": sides, "seconds": 5.0}));
                                ui.close();
                            }
                        }
                    });
                    ui.horizontal(|ui| {
                        if ui.button("T Title").clicked() {
                            run(app, &ctx, "graphics.newText", json!({"text": "KALANTRA TITLE"}));
                            ui.close();
                        }
                        if ui.button("Hold Frame").clicked() {
                            run(app, &ctx, "clip.frameHold", json!({}));
                            ui.close();
                        }
                    });
                    ui.separator();
                    ui.label(RichText::new("CLIP SPEED & RETIME").strong().size(10.0).color(pal::GOLD_BRIGHT));
                    ui.horizontal(|ui| {
                        for (lbl, sp, rev) in [("0.5x", 50.0, false), ("1x", 100.0, false), ("1.5x", 150.0, false), ("2x", 200.0, false), ("Rev", 100.0, true)] {
                            if ui.button(lbl).clicked()
                                && let Some(cid) = super::ensure_clip_ready(app)
                            {
                                let _ = app.session.execute("clip.speedDuration", json!({"clips": [cid], "speed": sp, "reverse": rev}));
                                ui.close();
                            }
                        }
                    });
                    if menu_item(ui, "Custom Speed / Duration…", "Open full speed & duration dialog for exact timing") {
                        run(app, &ctx, "clip.speedDuration", json!({}));
                        ui.close();
                    }
                    ui.separator();
                    ui.label(RichText::new("INSPECTOR PANELS").strong().size(10.0).color(pal::GOLD_BRIGHT));
                    if menu_item(ui, "Effect Controls", "Adjust transform, opacity, and applied clip effects") {
                        app.show_panel(crate::dock::PanelKind::EffectControls);
                        ui.close();
                    }
                    if menu_item(ui, "History", "View and jump back through recent timeline edits") {
                        app.show_panel(crate::dock::PanelKind::History);
                        ui.close();
                    }
                });

                // Right-aligned Live Context Badge (balances bar & gives instant clip/mode feedback)
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    egui::Frame::new()
                        .fill(Color32::from_rgb(26, 31, 42))
                        .stroke(Stroke::new(1.0, Color32::from_rgb(50, 58, 74)))
                        .corner_radius(CornerRadius::same(5))
                        .inner_margin(Margin::symmetric(8, 3))
                        .show(ui, |ui| {
                            ui.label(RichText::new(format!("Speed: {speed_x:.1}x")).size(10.5).color(pal::GOLD_BRIGHT));
                            if mc {
                                ui.label(RichText::new("· Multicam ON").size(10.5).color(Color32::from_rgb(120, 220, 160)));
                            }
                            if use_proxies {
                                ui.label(RichText::new("· Proxies ON").size(10.5).color(pal::ROYAL_BLUE_BRIGHT));
                            }
                        });
                });
            });
        });

    ui.add_space(3.0);
    // Compact Shortcut & Live Status Micro-Strip
    ui.horizontal(|ui| {
        ui.label(
            RichText::new("⌘K Split  ·  , Insert  ·  . Overwrite  ·  Ctrl+Alt+Shift+H Toggle Tantra")
                .small()
                .color(Color32::GRAY),
        );
        if !app.ui.status.is_empty() {
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                ui.label(RichText::new(&app.ui.status).small().color(pal::GOLD_BRIGHT));
            });
        }
    });
}
