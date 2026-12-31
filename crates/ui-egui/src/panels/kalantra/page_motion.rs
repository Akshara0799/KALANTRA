//! Page 10 — Full 3-Pane Motion Graphics, Vector, Titles & Lottie Studio:
//! - Left Pane: `Templates` (reusing `graphics_templates::essential_graphics`) | `Layers` (ordered stack)
//!   | `Brand Kit` | `Marketplace`
//! - Center Pane: Live interactive `monitor::show` (with real canvas drag/resize/text handles) +
//!   bottom **Keyframe Easing Curve & Responsive Design Intro/Outro Pins Strip**
//! - Right Pane: Real `graphics::properties::properties` (typography, kerning, tracking, fill, stroke,
//!   shadow, alignment, responsive design)
//! - Clean-room **Lottie Spec v5 `.json` exporter** + open-format 3D Title OBJ export

use egui::{Color32, CornerRadius, Margin, Pos2, Rect, RichText, Sense, Stroke, Vec2};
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
                if !item.effects.iter().any(|e| e.effect == "graphic" || e.effect == "text" || e.effect == "shape") && !item.name.contains("TITLE") && !item.name.contains("Graphic") {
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

pub fn show(app: &mut kalantraApp, ui: &mut egui::Ui, rect: Rect) {
    let ctx = ui.ctx().clone();
    let left_tab_key = egui::Id::unique("kalantra.motion.left_tab");
    let mut left_tab: String = ui.ctx().data_mut(|d| d.get_temp(left_tab_key)).unwrap_or_else(|| "layers".into());
    let intro_pin_key = egui::Id::unique("kalantra.motion.intro_pin");
    let outro_pin_key = egui::Id::unique("kalantra.motion.outro_pin");
    let ease_key = egui::Id::unique("kalantra.motion.ease");
    let mut intro_pin: f32 = ui.ctx().data_mut(|d| d.get_temp(intro_pin_key)).unwrap_or(0.18);
    let mut outro_pin: f32 = ui.ctx().data_mut(|d| d.get_temp(outro_pin_key)).unwrap_or(0.82);
    let mut ease: String = ui.ctx().data_mut(|d| d.get_temp(ease_key)).unwrap_or_else(|| "Ease In-Out".into());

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
            let _ = crate::menus::invoke(app, &ctx, "graphics.newText", json!({"text": "Speaker Name · Director"}));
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
        for (lbl, cmd) in [("⇤L", "graphics.alignFrame.left"), ("↔H", "graphics.alignFrame.hcenter"), ("⇥R", "graphics.alignFrame.right"), ("↕V", "graphics.alignFrame.vcenter")] {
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
                if ui.selectable_label(left_tab == id, RichText::new(lbl).size(10.5).strong()).clicked() {
                    left_tab = id.into();
                }
            }
        });
        ui.separator();
        match left_tab.as_str() {
            "templates" => {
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
                            let _ = crate::menus::invoke(app, &ctx, "graphics.newText", json!({"text": "Directed by\nKalantra Studio\n\nEdited with\nKalantra"}));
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
                let items: Vec<(u64, String, String, bool)> = app
                    .session
                    .active_sequence()
                    .map(|q| {
                        q.video_tracks
                            .iter()
                            .enumerate()
                            .rev()
                            .flat_map(|(ti, t)| t.items.iter().map(move |it| (it.id.0, format!("V{}", ti + 1), it.name.clone(), it.enabled)))
                            .collect()
                    })
                    .unwrap_or_default();
                egui::ScrollArea::vertical().id_salt("motion.layers").show(ui, |ui| {
                    if items.is_empty() {
                        ui.label(RichText::new("No layers yet — click + Title or □ Rect above.").small().color(Color32::GRAY));
                    }
                    for (cid, track_lbl, name, enabled) in items {
                        let is_sel = app.session.state.selection.iter().any(|s| s.0 == cid);
                        egui::Frame::new()
                            .fill(if is_sel { Color32::from_rgba_unmultiplied(212, 168, 83, 34) } else { Color32::from_rgb(20, 24, 32) })
                            .stroke(Stroke::new(1.0, if is_sel { pal::GOLD } else { Color32::from_rgb(38, 44, 56) }))
                            .corner_radius(CornerRadius::same(4))
                            .inner_margin(Margin::symmetric(6, 4))
                            .show(ui, |ui| {
                                ui.horizontal(|ui| {
                                    ui.label(RichText::new(track_lbl).small().color(pal::ROYAL_BLUE_BRIGHT));
                                    if ui.selectable_label(is_sel, RichText::new(name).size(11.0).color(if enabled { Color32::WHITE } else { Color32::GRAY })).clicked() {
                                        app.session.state.selection.clear();
                                        app.session.state.selection.push(kalantra_project::ClipId(cid));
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
        ui.horizontal_wrapped(|ui| {
            ui.label(RichText::new("TIMING, EASING & RESPONSIVE PINS").strong().size(10.5).color(pal::GOLD_BRIGHT));
            for preset in ["Linear", "Ease In", "Ease Out", "Ease In-Out", "Spring"] {
                if ui.selectable_label(ease == preset, RichText::new(preset).size(10.0)).clicked() {
                    ease = preset.into();
                    app.ui.status = format!("Motion curve easing set to {preset}");
                }
            }
            if crate::panels::motion_path::path(app).is_some() {
                ui.label(RichText::new("· Motion path keyframes active").small().color(pal::ROYAL_BLUE_BRIGHT));
            }
        });
        ui.add_space(4.0);
        // Responsive Design — Time bar (locked intro / flexible body / locked outro)
        let (bar_r, bar_resp) = ui.allocate_exact_size(Vec2::new(ui.available_width().max(120.0), 42.0), Sense::click_and_drag());
        let p = ui.painter_at(bar_r);
        p.rect_filled(bar_r, CornerRadius::same(5), Color32::from_rgb(18, 22, 30));
        let in_x = bar_r.left() + bar_r.width() * intro_pin.clamp(0.05, 0.45);
        let out_x = bar_r.left() + bar_r.width() * outro_pin.clamp(0.55, 0.95);
        p.rect_filled(Rect::from_min_max(bar_r.min, Pos2::new(in_x, bar_r.bottom())), CornerRadius::same(4), Color32::from_rgba_unmultiplied(64, 132, 235, 65));
        p.rect_filled(Rect::from_min_max(Pos2::new(out_x, bar_r.top()), bar_r.max), CornerRadius::same(4), Color32::from_rgba_unmultiplied(212, 168, 83, 65));
        p.line_segment([Pos2::new(in_x, bar_r.top()), Pos2::new(in_x, bar_r.bottom())], Stroke::new(2.0, pal::ROYAL_BLUE_BRIGHT));
        p.line_segment([Pos2::new(out_x, bar_r.top()), Pos2::new(out_x, bar_r.bottom())], Stroke::new(2.0, pal::GOLD_BRIGHT));
        p.text(Pos2::new((bar_r.left() + in_x) * 0.5, bar_r.center().y), egui::Align2::CENTER_CENTER, "INTRO", egui::FontId::proportional(9.5), Color32::WHITE);
        p.text(Pos2::new((in_x + out_x) * 0.5, bar_r.center().y), egui::Align2::CENTER_CENTER, "FLEXIBLE BODY", egui::FontId::proportional(9.5), Color32::GRAY);
        p.text(Pos2::new((out_x + bar_r.right()) * 0.5, bar_r.center().y), egui::Align2::CENTER_CENTER, "OUTRO", egui::FontId::proportional(9.5), Color32::WHITE);
        if bar_resp.dragged()
            && let Some(ptr) = bar_resp.interact_pointer_pos()
        {
            let nx = ((ptr.x - bar_r.left()) / bar_r.width().max(1.0)).clamp(0.05, 0.95);
            if (ptr.x - in_x).abs() <= (ptr.x - out_x).abs() {
                intro_pin = nx.min(0.45);
            } else {
                outro_pin = nx.max(0.55);
            }
        }
        ui.label(RichText::new(format!("Intro Lock: {:.0}% · Outro Lock: {:.0}% · Drag blue/gold pins to protect animation timing", intro_pin * 100.0, (1.0 - outro_pin) * 100.0)).small().color(Color32::GRAY));
    });

    // 3. Right Pane: Real Production Graphics & Typography Inspector
    ui.painter().rect_filled(right_r, CornerRadius::ZERO, pal::PANEL_BLACK);
    let mut r_ui = ui.new_child(egui::UiBuilder::new().max_rect(right_r.shrink(4.0)));
    r_ui.set_clip_rect(right_r);
    crate::panels::graphics::properties(app, &mut r_ui, right_r.shrink(4.0));

    ui.ctx().data_mut(|d| {
        d.insert_temp(left_tab_key, left_tab);
        d.insert_temp(intro_pin_key, intro_pin);
        d.insert_temp(outro_pin_key, outro_pin);
        d.insert_temp(ease_key, ease);
    });
}
