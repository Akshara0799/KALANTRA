//! Page 10 — Full 3-Pane Motion Graphics, Vector, Titles & Lottie Studio:
//! - Left Pane: `Templates` (animated titles from `kalantra.motion.template`, then
//!   `graphics_templates::essential_graphics`) | `Layers` (ordered stack with show / lock)
//!   | `Brand Kit` | `Marketplace`
//! - Center Pane: Live interactive `monitor::show` (with real canvas drag/resize/text handles) +
//!   bottom strip: the selected clip's entrance (`kalantra.motion.entrance`: move, easing, length)
//!   and its Responsive Design intro / outro pins (`graphics.setResponsiveTime`)
//! - Right Pane: Real `graphics::properties::properties` (typography, kerning, tracking, fill, stroke,
//!   shadow, alignment, responsive design)
//! - Clean-room **Lottie Spec v5 `.json` exporter** + open-format 3D Title OBJ export

use egui::{Color32, CornerRadius, Margin, Pos2, Rect, RichText, Sense, Stroke, Vec2};
use kalantra_engine::kalantra_motion::{Ease, MAX_ENTRANCE_SECONDS, Move, TEMPLATES};
use serde_json::{Value, json};

use crate::appearance::kalantra_palette as pal;
use crate::kalantraApp;

use super::{gold_button, royal_button, studio_card};

/// Clean-room Lottie Spec v5 JSON export from the active sequence's graphic/text/shape clip.
pub fn export_lottie_v5(app: &kalantraApp) -> Value {
    let seq = app.session.active_sequence();
    let (w, h, fps) = seq.map_or((1920u32, 1080u32, 29.97f64), |q| (q.settings.width, q.settings.height, q.settings.frame_rate.as_f64()));
    let mut layers = Vec::new();
    let mut op = 150.0f64;

    if let Some(q) = seq {
        let mut idx = 1u64;
        for track in q.video_tracks.iter().rev() {
            for item in &track.items {
                if !item.effects.iter().any(|e| e.effect == "graphic" || e.effect == "text" || e.effect == "shape")
                    && !item.name.contains("TITLE")
                    && !item.name.contains("Graphic")
                {
                    continue;
                }
                let dur_frames = (item.duration.0 as f64 / kalantra_time::TICKS_PER_SECOND as f64) * fps;
                let ip = (item.start.0 as f64 / kalantra_time::TICKS_PER_SECOND as f64) * fps;
                let out_f = (ip + dur_frames).max(ip + 1.0);
                op = op.max(out_f);
                let is_shape = item.effects.iter().any(|e| e.effect == "shape");
                layers.push(json!({
                    "ddd": 0,
                    "ind": idx,
                    "ty": if is_shape { 4 } else { 5 },
                    "nm": item.name,
                    "sr": 1,
                    "ks": {
                        "o": { "a": 1, "k": [
                            { "t": ip, "s": [0], "o": { "x": [0.42], "y": [0.0] }, "i": { "x": [0.58], "y": [1.0] } },
                            { "t": (ip + 12.0).min(out_f), "s": [100] }
                        ]},
                        "r": { "a": 0, "k": 0 },
                        "p": { "a": 0, "k": [w as f64 * 0.5, h as f64 * 0.5, 0] },
                        "a": { "a": 0, "k": [0, 0, 0] },
                        "s": { "a": 0, "k": [100, 100, 100] }
                    },
                    "ip": ip,
                    "op": out_f,
                    "st": ip
                }));
                idx += 1;
            }
        }
    }

    json!({
        "v": "5.7.4",
        "fr": fps,
        "ip": 0,
        "op": op,
        "w": w,
        "h": h,
        "nm": app.session.project.name,
        "ddd": 0,
        "assets": [],
        "layers": layers
    })
}

/// The entrance the strip makes.
#[derive(Clone, Copy)]
struct Entrance {
    mv: Move,
    ease: Ease,
    seconds: f64,
}

impl Default for Entrance {
    fn default() -> Self {
        Self { mv: Move::Rise, ease: Ease::Smooth, seconds: 0.8 }
    }
}

fn add_template(app: &mut kalantraApp, id: &str, name: &str) {
    app.ui.status = match app.session.execute("kalantra.motion.template", json!({"template": id})) {
        Ok(_) => format!("Added {name} at the playhead"),
        Err(e) => e.to_string(),
    };
}

/// The ready-made animated titles, by category.
fn template_list(app: &mut kalantraApp, ui: &mut egui::Ui) {
    let mut category = "";
    let mut sorted: Vec<_> = TEMPLATES.iter().collect();
    sorted.sort_by_key(|t| t.category);
    for t in sorted {
        if t.category != category {
            category = t.category;
            ui.label(RichText::new(category).small().color(pal::ROYAL_BLUE_BRIGHT));
        }
        let button = egui::Button::new(RichText::new(t.name).size(11.0)).min_size(Vec2::new(ui.available_width(), 24.0));
        let r = ui.add(button).on_hover_text(format!("Add {} at the playhead. Every part stays editable.", t.name));
        super::key(&format!("kalantra.motion.template.{}", t.id), &r, t.name);
        if r.clicked() {
            add_template(app, t.id, t.name);
        }
    }
}

fn ease_curve(ui: &mut egui::Ui, ease: Ease) {
    let (r, _) = ui.allocate_exact_size(Vec2::new(64.0, 34.0), Sense::hover());
    let p = ui.painter_at(r);
    p.rect_filled(r, CornerRadius::same(4), Color32::from_rgb(14, 17, 23));
    // room above for the easings that pass the mark
    let at = |u: f64| Pos2::new(r.left() + 4.0 + u as f32 * (r.width() - 8.0), r.bottom() - 4.0 - ease.at(u) as f32 * (r.height() - 8.0) * 0.7);
    let points = (0..=48).map(|i| at(f64::from(i) / 48.0)).collect();
    p.add(egui::Shape::line(points, Stroke::new(1.6, pal::GOLD_BRIGHT)));
}

/// How the selected clip comes on.
fn entrance_controls(app: &mut kalantraApp, ui: &mut egui::Ui) {
    let id = egui::Id::unique("kalantra.motion.entrance");
    let mut set: Entrance = ui.data(|d| d.get_temp(id)).unwrap_or_default();
    ui.horizontal_wrapped(|ui| {
        ui.label(RichText::new("ENTRANCE").strong().size(10.5).color(pal::GOLD_BRIGHT));
        for (mv, id, name) in Move::ALL {
            let r = ui.selectable_value(&mut set.mv, mv, RichText::new(name).size(10.0));
            super::key(&format!("kalantra.motion.move.{id}"), &r, name);
        }
        ui.separator();
        let easing = Ease::ALL.iter().find(|(e, _, _)| *e == set.ease).map_or("", |(_, _, name)| name);
        let combo = egui::ComboBox::from_id_salt("kalantra.motion.ease").selected_text(easing).width(92.0).show_ui(ui, |ui| {
            for (ease, _, name) in Ease::ALL {
                ui.selectable_value(&mut set.ease, ease, name);
            }
        });
        super::key("kalantra.motion.ease", &combo.response, "Easing");
        ease_curve(ui, set.ease);
        let length = ui.label("Length");
        ui.add(egui::DragValue::new(&mut set.seconds).range(0.1..=MAX_ENTRANCE_SECONDS).speed(0.02).max_decimals(2).suffix(" s")).labelled_by(length.id);
        let clip = app.session.state.selection.first().map(|c| c.0);
        let animate = ui.add_enabled(clip.is_some(), egui::Button::new("Animate In")).on_disabled_hover_text("Select a clip first");
        super::key("kalantra.motion.animateIn", &animate, "Animate In");
        let remove = ui.add_enabled(clip.is_some(), egui::Button::new("Remove")).on_disabled_hover_text("Select a clip first");
        super::key("kalantra.motion.removeEntrance", &remove, "Remove");
        let (animate, remove) = (animate.clicked(), remove.clicked());
        if animate || remove {
            let name = |all: &[(Move, &'static str, &'static str)]| all.iter().find(|(m, _, _)| *m == set.mv).map_or("rise", |(_, id, _)| id);
            let mv = if remove { "none" } else { name(&Move::ALL) };
            let ease = Ease::ALL.iter().find(|(e, _, _)| *e == set.ease).map_or("smooth", |(_, id, _)| id);
            app.ui.status = match app.session.execute("kalantra.motion.entrance", json!({"clip": clip, "move": mv, "ease": ease, "seconds": set.seconds})) {
                Ok(_) if remove => "Removed the entrance".into(),
                Ok(_) => format!("The clip comes on with {easing}"),
                Err(e) => e.to_string(),
            };
        }
    });
    ui.data_mut(|d| d.insert_temp(id, set));
}

/// The part of the selected graphic that keeps its timing when the clip is trimmed or extended.
fn responsive_pins(app: &mut kalantraApp, ui: &mut egui::Ui) {
    let selected = app.session.state.selection.first().copied();
    let graphic = selected.and_then(|c| {
        let q = app.session.active_sequence()?;
        if !kalantra_engine::graphics::is_graphic(&app.session, q, c) {
            return None;
        }
        let (_, it) = q.find_item(c)?;
        let (intro, outro) = it.graphic.as_ref().map_or((0.0, 0.0), |m| (m.intro.seconds(), m.outro.seconds()));
        Some((c, it.duration.seconds().max(0.01), intro, outro))
    });
    let Some((clip, length, intro, outro)) = graphic else {
        ui.label(RichText::new("Select a title or shape to protect its intro and outro when the clip is trimmed.").small().color(Color32::LIGHT_GRAY));
        return;
    };
    let (bar, resp) = ui.allocate_exact_size(Vec2::new(ui.available_width().max(120.0), 34.0), Sense::click_and_drag());
    super::key("kalantra.motion.pins", &resp, "Intro and outro");
    let w = f64::from(bar.width().max(1.0));
    let in_x = bar.left() + (intro / length * w) as f32;
    let out_x = bar.right() - (outro / length * w) as f32;
    // the pin nearest the press moves until the drag ends
    let latch = egui::Id::unique("kalantra.motion.pin");
    if resp.drag_started()
        && let Some(from) = ui.input(|i| i.pointer.press_origin())
    {
        let near_intro = if (from.x - in_x).abs() == (from.x - out_x).abs() { from.x < bar.center().x } else { (from.x - in_x).abs() < (from.x - out_x).abs() };
        ui.data_mut(|d| d.insert_temp(latch, near_intro));
    }
    let mut set = |key: &str, seconds: f64, begin: bool| {
        let r = app.session.execute("graphics.setResponsiveTime", json!({"clip": clip.0, key: seconds.max(0.0), "merge": key, "begin": begin}));
        if let Err(e) = r {
            app.ui.status = e.to_string();
        }
    };
    if resp.dragged()
        && let Some(pos) = resp.interact_pointer_pos()
        && let Some(is_intro) = ui.data(|d| d.get_temp::<bool>(latch))
    {
        let at = (f64::from(pos.x - bar.left()) / w).clamp(0.0, 1.0) * length;
        if is_intro {
            set("introSeconds", at.min(length - outro), resp.drag_started());
        } else {
            set("outroSeconds", (length - at).min(length - intro), resp.drag_started());
        }
    }
    let p = ui.painter_at(bar);
    p.rect_filled(bar, CornerRadius::same(5), Color32::from_rgb(18, 22, 30));
    p.rect_filled(Rect::from_min_max(bar.min, Pos2::new(in_x, bar.bottom())), CornerRadius::same(4), Color32::from_rgba_unmultiplied(64, 132, 235, 65));
    p.rect_filled(Rect::from_min_max(Pos2::new(out_x, bar.top()), bar.max), CornerRadius::same(4), Color32::from_rgba_unmultiplied(212, 168, 83, 65));
    // a pin at the very edge stays visible
    let (px_in, px_out) = (in_x.max(bar.left() + 2.0), out_x.min(bar.right() - 2.0));
    p.line_segment([Pos2::new(px_in, bar.top()), Pos2::new(px_in, bar.bottom())], Stroke::new(3.0, pal::ROYAL_BLUE_BRIGHT));
    p.line_segment([Pos2::new(px_out, bar.top()), Pos2::new(px_out, bar.bottom())], Stroke::new(3.0, pal::GOLD_BRIGHT));
    p.text(bar.center(), egui::Align2::CENTER_CENTER, "Stretches with the clip", egui::FontId::proportional(10.0), Color32::LIGHT_GRAY);
    ui.horizontal(|ui| {
        for (label, key, value, other) in [("Intro", "introSeconds", intro, outro), ("Outro", "outroSeconds", outro, intro)] {
            let name = ui.label(label);
            let mut v = value;
            let r = ui.add(egui::DragValue::new(&mut v).range(0.0..=(length - other).max(0.0)).speed(0.02).max_decimals(2).suffix(" s")).labelled_by(name.id);
            if r.changed() {
                set(key, v, r.drag_started());
            }
        }
        ui.label(RichText::new("keep their timing when the clip is trimmed").small().color(Color32::LIGHT_GRAY));
    });
}

/// One row of the layer list.
struct LayerRow {
    clip: u64,
    track: u64,
    track_name: String,
    name: String,
    enabled: bool,
    locked: bool,
}

pub fn show(app: &mut kalantraApp, ui: &mut egui::Ui, rect: Rect) {
    let ctx = ui.ctx().clone();
    let left_tab_key = egui::Id::unique("kalantra.motion.left_tab");
    let mut left_tab: String = ui.ctx().data_mut(|d| d.get_temp(left_tab_key)).unwrap_or_else(|| "layers".into());

    // ─── Top Studio Toolbar (Zero Overlap) ───
    let hdr_h = 48.0;
    let hdr_r = Rect::from_min_size(rect.min, Vec2::new(rect.width(), hdr_h));
    let body_r = Rect::from_min_max(Pos2::new(rect.left(), hdr_r.bottom()), rect.max);

    ui.painter().rect_filled(hdr_r, CornerRadius::ZERO, pal::CHROME_BLACK);
    ui.painter().line_segment([Pos2::new(hdr_r.left(), hdr_r.bottom()), Pos2::new(hdr_r.right(), hdr_r.bottom())], Stroke::new(1.0, pal::BORDER_ROYAL));

    let mut hdr_ui = ui.new_child(egui::UiBuilder::new().max_rect(hdr_r.shrink2(Vec2::new(10.0, 5.0))));
    hdr_ui.horizontal_wrapped(|ui| {
        ui.label(RichText::new("10 · MOTION & TITLES STUDIO").strong().size(12.0).color(pal::GOLD_BRIGHT));
        ui.separator();
        if gold_button(ui, "+ Title").clicked() {
            let _ = crate::menus::invoke(app, &ctx, "graphics.newText", json!({"text": "KALANTRA TITLE"}));
        }
        if royal_button(ui, "+ Lower Third").clicked() {
            add_template(app, "plate", "Plate Lower Third");
        }
        if ui.small_button("□ Rect").clicked() {
            let _ = crate::menus::invoke(app, &ctx, "graphics.newShape", json!({"shape": "rectangle", "sides": 4, "seconds": 5.0}));
        }
        if ui.small_button("◯ Ellipse").clicked() {
            let _ = crate::menus::invoke(app, &ctx, "graphics.newShape", json!({"shape": "ellipse", "sides": 4, "seconds": 5.0}));
        }
        if ui.small_button("△ Poly").clicked() {
            let _ = crate::menus::invoke(app, &ctx, "graphics.newShape", json!({"shape": "polygon", "sides": 3, "seconds": 5.0}));
        }
        if ui.small_button("⬡ Hex").clicked() {
            let _ = crate::menus::invoke(app, &ctx, "graphics.newShape", json!({"shape": "polygon", "sides": 6, "seconds": 5.0}));
        }
        ui.separator();
        for (lbl, cmd) in [
            ("⇤L", "graphics.alignFrame.left"),
            ("↔H", "graphics.alignFrame.hcenter"),
            ("⇥R", "graphics.alignFrame.right"),
            ("↕V", "graphics.alignFrame.vcenter"),
        ] {
            if ui.small_button(lbl).clicked() {
                let _ = crate::menus::invoke(app, &ctx, cmd, json!({}));
            }
        }
        ui.separator();
        if gold_button(ui, "Export Lottie .json").clicked() {
            let doc = export_lottie_v5(app);
            let txt = serde_json::to_string_pretty(&doc).unwrap_or_default();
            let count = doc["layers"].as_array().map_or(0, Vec::len);
            ui.ctx().copy_text(txt.clone());
            app.ui.status = format!("Exported Lottie v5 JSON ({count} layer(s), {} bytes) to clipboard", txt.len());
        }
        if ui.small_button("Export 3D Title OBJ").on_hover_text("Copy open-format Wavefront OBJ for 3D title geometry").clicked() {
            if let Some(cid) = super::ensure_clip_ready(app)
                && let Ok(r) = app.session.execute("kalantra.vfx.exportSceneBundle", json!({"clip": cid, "app": "scene3d"}))
            {
                let obj = r.get("obj").and_then(Value::as_str).unwrap_or("");
                ui.ctx().copy_text(obj.to_string());
                app.ui.status = format!("Copied Wavefront OBJ ({} bytes) for 3D title", obj.len());
            }
        }
    });

    // ─── Full 3-Pane Motion Studio ───
    let left_w = (body_r.width() * 0.23).clamp(210.0, 290.0);
    let right_w = (body_r.width() * 0.26).clamp(235.0, 320.0);
    let mid_w = (body_r.width() - left_w - right_w).max(260.0);

    let left_r = Rect::from_min_size(body_r.min, Vec2::new(left_w, body_r.height()));
    let mid_r = Rect::from_min_size(Pos2::new(left_r.right(), body_r.top()), Vec2::new(mid_w, body_r.height()));
    let right_r = Rect::from_min_max(Pos2::new(mid_r.right(), body_r.top()), body_r.max);

    // 1. Left Pane: Layers | Templates | Brand Kit | Marketplace
    ui.painter().rect_filled(left_r, CornerRadius::ZERO, pal::PANEL_BLACK);
    let mut l_ui = ui.new_child(egui::UiBuilder::new().max_rect(left_r.shrink(8.0)));
    l_ui.set_clip_rect(left_r);
    l_ui.vertical(|ui| {
        ui.horizontal_wrapped(|ui| {
            for (id, lbl) in [("layers", "Layers"), ("templates", "Templates"), ("brand", "Brand Kit"), ("market", "Market")] {
                let r = ui.selectable_label(left_tab == id, RichText::new(lbl).size(10.5).strong());
                super::key(&format!("kalantra.motion.tab.{id}"), &r, lbl);
                if r.clicked() {
                    left_tab = id.into();
                }
            }
        });
        ui.separator();
        match left_tab.as_str() {
            "templates" => {
                egui::ScrollArea::vertical().id_salt("motion.templates").max_height(ui.available_height() * 0.6).show(ui, |ui| template_list(app, ui));
                ui.separator();
                let av = ui.available_rect_before_wrap();
                crate::panels::graphics_templates::essential_graphics(app, ui, av);
            }
            "brand" => {
                egui::ScrollArea::vertical().id_salt("motion.brand").show(ui, |ui| {
                    studio_card(ui, "Brand Palette", |ui| {
                        ui.horizontal_wrapped(|ui| {
                            for (name, hex, c) in [
                                ("Imperial Gold", "#D4AF37", pal::GOLD_BRIGHT),
                                ("Obsidian", "#101218", Color32::from_rgb(16, 18, 24)),
                                ("Royal Blue", "#3B82F6", pal::ROYAL_BLUE_BRIGHT),
                                ("Ivory", "#F3F1EC", Color32::from_rgb(243, 241, 236)),
                                ("Cinema Red", "#D64848", Color32::from_rgb(214, 72, 72)),
                            ] {
                                let (sr, resp) = ui.allocate_exact_size(Vec2::splat(24.0), Sense::click());
                                ui.painter().rect_filled(sr, CornerRadius::same(4), c);
                                ui.painter().rect_stroke(sr, CornerRadius::same(4), Stroke::new(1.0, Color32::from_rgb(90, 96, 112)), egui::StrokeKind::Inside);
                                if resp.on_hover_text(format!("Copy {name} ({hex})")).clicked() {
                                    ui.ctx().copy_text(hex.into());
                                    app.ui.status = format!("Copied brand color {name} ({hex})");
                                }
                            }
                        });
                        ui.add_space(6.0);
                        if gold_button(ui, "+ Branded Intro").clicked() {
                            let _ = crate::menus::invoke(app, &ctx, "graphics.newText", json!({"text": app.session.project.name}));
                        }
                        if royal_button(ui, "+ Watermark").clicked() {
                            let _ = crate::menus::invoke(app, &ctx, "graphics.newText", json!({"text": format!("© {}", app.session.project.name)}));
                        }
                        if ui.button("End Credit Roll").clicked() {
                            let _ =
                                crate::menus::invoke(app, &ctx, "graphics.newText", json!({"text": "Directed by\nKalantra Studio\n\nEdited with\nKalantra"}));
                        }
                    });
                });
            }
            "market" => {
                egui::ScrollArea::vertical().id_salt("motion.market").show(ui, |ui| {
                    studio_card(ui, "Creator .fcgt Marketplace", |ui| {
                        for (name, text, fx) in [
                            ("Imperial Lower Third", "NAME · PRODUCER", Some("drop_shadow")),
                            ("Kinetic Chapter Title", "CHAPTER ONE", Some("edge_glow")),
                            ("Broadcast Corner Bug", "LIVE · 4K", None),
                            ("Vertical Reels Hook", "WATCH TILL END", Some("drop_shadow")),
                            ("Gold Director Title", "DIRECTED BY", Some("lumetri")),
                        ] {
                            if ui.button(format!("⬇ {name}")).clicked() {
                                let _ = crate::menus::invoke(app, &ctx, "graphics.newText", json!({"text": text}));
                                if let Some(eff) = fx
                                    && let Some(cid) = super::ensure_clip_ready(app)
                                {
                                    let _ = app.session.execute("effects.apply", json!({"clips": [cid], "effect": eff}));
                                }
                                app.ui.status = format!("Installed & applied marketplace template: {name}");
                            }
                        }
                        ui.label(RichText::new("Backend: /api/v1/marketplace/templates").small().color(Color32::GRAY));
                    });
                });
            }
            _ => {
                ui.horizontal_wrapped(|ui| {
                    if ui.small_button("Front").clicked() {
                        let _ = crate::menus::invoke(app, &ctx, "graphics.bringToFront", json!({}));
                    }
                    if ui.small_button("Fwd").clicked() {
                        let _ = crate::menus::invoke(app, &ctx, "graphics.bringForward", json!({}));
                    }
                    if ui.small_button("Back").clicked() {
                        let _ = crate::menus::invoke(app, &ctx, "graphics.sendBackward", json!({}));
                    }
                    if ui.small_button("Bottom").clicked() {
                        let _ = crate::menus::invoke(app, &ctx, "graphics.sendToBack", json!({}));
                    }
                });
                ui.add_space(4.0);
                let rows: Vec<LayerRow> = app
                    .session
                    .active_sequence()
                    .map(|q| {
                        let row = |ti: usize, t: &kalantra_project::Track, it: &kalantra_project::TrackItem| LayerRow {
                            clip: it.id.0,
                            track: t.id.0,
                            track_name: format!("V{}", ti + 1),
                            name: it.name.clone(),
                            enabled: it.enabled,
                            locked: t.locked,
                        };
                        q.video_tracks.iter().enumerate().rev().flat_map(|(ti, t)| t.items.iter().map(move |it| row(ti, t, it))).collect()
                    })
                    .unwrap_or_default();
                egui::ScrollArea::vertical().id_salt("motion.layers").show(ui, |ui| {
                    if rows.is_empty() {
                        ui.label(RichText::new("No layers yet — click + Title or □ Rect above.").small().color(Color32::GRAY));
                    }
                    for row in rows {
                        let is_sel = app.session.state.selection.iter().any(|s| s.0 == row.clip);
                        egui::Frame::new()
                            .fill(if is_sel { Color32::from_rgba_unmultiplied(212, 168, 83, 34) } else { Color32::from_rgb(20, 24, 32) })
                            .stroke(Stroke::new(1.0, if is_sel { pal::GOLD } else { Color32::from_rgb(38, 44, 56) }))
                            .corner_radius(CornerRadius::same(4))
                            .inner_margin(Margin::symmetric(6, 4))
                            .show(ui, |ui| {
                                ui.horizontal(|ui| {
                                    ui.label(RichText::new(&row.track_name).small().color(pal::ROYAL_BLUE_BRIGHT));
                                    let mut change = None;
                                    let show = if row.enabled { "Hide" } else { "Show" };
                                    let r = ui.small_button(show).on_hover_text(format!("{show} {}", row.name));
                                    super::key(&format!("kalantra.motion.layer.{}.show", row.clip), &r, show);
                                    if r.clicked() {
                                        change = Some(("clip.enable", json!({"clips": [row.clip]})));
                                    }
                                    let lock = if row.locked { "Unlock" } else { "Lock" };
                                    let r = ui.small_button(lock).on_hover_text(format!("{lock} track {}", row.track_name));
                                    super::key(&format!("kalantra.motion.layer.{}.lock", row.clip), &r, lock);
                                    if r.clicked() {
                                        change = Some(("timeline.setTrack", json!({"track": row.track, "locked": !row.locked})));
                                    }
                                    if let Some((cmd, p)) = change
                                        && let Err(e) = app.session.execute(cmd, p)
                                    {
                                        app.ui.status = e.to_string();
                                    }
                                    let color = if row.enabled { Color32::WHITE } else { Color32::GRAY };
                                    if ui.selectable_label(is_sel, RichText::new(&row.name).size(11.0).color(color)).clicked()
                                        && let Err(e) = app.session.execute("timeline.select", json!({"clips": [row.clip]}))
                                    {
                                        app.ui.status = e.to_string();
                                    }
                                });
                            });
                        ui.add_space(3.0);
                    }
                });
            }
        }
    });

    // 2. Center Pane: Live Program Monitor + Keyframe Easing & Responsive Pins Strip
    let pins_h = 132.0;
    let mon_r = Rect::from_min_size(mid_r.min, Vec2::new(mid_r.width(), (mid_r.height() - pins_h).max(160.0)));
    let pins_r = Rect::from_min_max(Pos2::new(mid_r.left(), mon_r.bottom()), mid_r.max);
    crate::panels::monitor::show(app, ui, mon_r, crate::panels::monitor::Which::Program);

    ui.painter().rect_filled(pins_r, CornerRadius::ZERO, pal::OBSIDIAN_BG);
    ui.painter().line_segment([Pos2::new(pins_r.left(), pins_r.top()), Pos2::new(pins_r.right(), pins_r.top())], Stroke::new(1.0, pal::BORDER_ROYAL));
    let mut b_ui = ui.new_child(egui::UiBuilder::new().max_rect(pins_r.shrink(8.0)));
    b_ui.vertical(|ui| {
        entrance_controls(app, ui);
        ui.add_space(4.0);
        responsive_pins(app, ui);
    });

    // 3. Right Pane: Real Production Graphics & Typography Inspector
    ui.painter().rect_filled(right_r, CornerRadius::ZERO, pal::PANEL_BLACK);
    let mut r_ui = ui.new_child(egui::UiBuilder::new().max_rect(right_r.shrink(4.0)));
    r_ui.set_clip_rect(right_r);
    crate::panels::graphics::properties(app, &mut r_ui, right_r.shrink(4.0));

    ui.ctx().data_mut(|d| {
        d.insert_temp(left_tab_key, left_tab);
    });
}
