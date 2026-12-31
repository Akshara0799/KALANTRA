//! Page 06 — Pro Effects, Transitions, Keying, GPU FX & Macros Studio Bar:
//! Animated looping preview tiles so users visually preview every effect/transition
//! before applying it to the active clip. Transitions go to the selected clips' cuts, or to the cut
//! at the playhead, with the length and alignment set in the strip.

use std::time::Duration;

use egui::{Color32, CornerRadius, Pos2, Rect, RichText, Sense, Stroke, Vec2};
use serde_json::json;

use crate::appearance::kalantra_palette as pal;
use crate::kalantraApp;

use super::{gold_button, royal_button};

fn apply(app: &mut kalantraApp, effect: &str) {
    let Some(clip) = super::ensure_clip_ready(app) else {
        return;
    };
    match app.session.execute("effects.apply", json!({"clips": [clip], "effect": effect})) {
        Ok(_) => app.ui.status = format!("Applied {effect} to clip #{clip}"),
        Err(e) => app.ui.status = e.to_string(),
    }
}

/// Length (frames) and alignment of the next transition.
#[derive(Clone, Copy)]
struct TransitionSettings {
    frames: i64,
    align: &'static str,
}

impl Default for TransitionSettings {
    fn default() -> Self {
        Self { frames: 24, align: "center" }
    }
}

fn transition_settings_id() -> egui::Id {
    egui::Id::unique("kalantra.effects.transition")
}

fn is_audio_transition(id: &str) -> bool {
    kalantra_project::find_effect(id).is_some_and(|d| d.kind == kalantra_project::EffectKind::AudioTransition)
}

fn apply_transition(app: &mut kalantraApp, ui: &egui::Ui, label: &str, id: &str) {
    let set: TransitionSettings = ui.data(|d| d.get_temp(transition_settings_id())).unwrap_or_default();
    let cmd = if is_audio_transition(id) { "sequence.applyAudioTransition" } else { "sequence.applyVideoTransition" };
    app.ui.status = match app.session.execute(cmd, json!({"effect": id, "frames": set.frames, "align": set.align})) {
        Ok(_) => format!("Added {label}, {} frames", set.frames),
        Err(e) => e.to_string(),
    };
}

fn transition_controls(ui: &mut egui::Ui) {
    let id = transition_settings_id();
    let mut set: TransitionSettings = ui.data(|d| d.get_temp(id)).unwrap_or_default();
    ui.vertical(|ui| {
        ui.horizontal(|ui| {
            let name = ui.label("Length");
            let r = ui.add(egui::DragValue::new(&mut set.frames).range(1..=600).suffix(" frames")).labelled_by(name.id);
            super::key("kalantra.effects.length", &r, "Length");
        });
        ui.label("At the cut");
        ui.horizontal(|ui| {
            for (align, label) in [("start", "Start"), ("center", "Center"), ("end", "End")] {
                let r = ui.selectable_value(&mut set.align, align, label);
                super::key(&format!("kalantra.effects.align.{align}"), &r, label);
            }
        });
    });
    ui.data_mut(|d| d.insert_temp(id, set));
}

#[derive(Clone, Copy, PartialEq)]
enum Tile {
    Effect { gpu: bool },
    Transition,
}

fn gpu_chip(ui: &mut egui::Ui, text: &str) {
    egui::Frame::new()
        .fill(Color32::from_rgb(20, 46, 36))
        .stroke(Stroke::new(1.0, Color32::from_rgb(48, 130, 88)))
        .corner_radius(CornerRadius::same(4))
        .inner_margin(egui::Margin::symmetric(6, 2))
        .show(ui, |ui| {
            ui.label(RichText::new(text).size(10.0).strong().color(Color32::from_rgb(138, 232, 180)));
        });
}

fn paint_effect_preview(p: &egui::Painter, rect: Rect, id: &str, phase: f32) {
    let t = (phase.sin() * 0.5 + 0.5).clamp(0.0, 1.0);
    let cp = p.with_clip_rect(rect);
    let bg_a = Color32::from_rgb(28, 52, 92);
    let bg_b = Color32::from_rgb(168, 108, 42);
    let c = rect.center();

    // Base frame A
    cp.rect_filled(rect, CornerRadius::same(4), bg_a);
    cp.circle_filled(
        Pos2::new(rect.left() + rect.width() * 0.30, rect.top() + rect.height() * 0.38),
        11.0,
        Color32::from_rgba_unmultiplied(110, 178, 255, 135),
    );
    cp.rect_filled(Rect::from_min_max(Pos2::new(rect.left(), rect.bottom() - 15.0), rect.max), CornerRadius::ZERO, Color32::from_rgb(18, 28, 46));

    match id {
        "cross_dissolve" | "film_dissolve" => {
            let a = (t * 255.0) as u8;
            cp.rect_filled(rect, CornerRadius::same(4), Color32::from_rgba_unmultiplied(bg_b.r(), bg_b.g(), bg_b.b(), a));
            cp.circle_filled(Pos2::new(rect.right() - rect.width() * 0.3, c.y), 12.0, Color32::from_rgba_unmultiplied(255, 224, 150, a));
        }
        "dip_to_black" => {
            let fade = if t < 0.5 { t * 2.0 } else { (1.0 - t) * 2.0 };
            cp.rect_filled(rect, CornerRadius::same(4), Color32::from_rgba_unmultiplied(0, 0, 0, (fade * 255.0) as u8));
        }
        "dip_to_white" => {
            let fade = if t < 0.5 { t * 2.0 } else { (1.0 - t) * 2.0 };
            cp.rect_filled(rect, CornerRadius::same(4), Color32::from_rgba_unmultiplied(255, 255, 255, (fade * 255.0) as u8));
        }
        "push" => {
            let off = t * rect.width();
            cp.rect_filled(Rect::from_min_size(Pos2::new(rect.left() + rect.width() - off, rect.top()), rect.size()), CornerRadius::ZERO, bg_b);
            cp.line_segment([Pos2::new(rect.right() - off, rect.top()), Pos2::new(rect.right() - off, rect.bottom())], Stroke::new(1.5, pal::GOLD_BRIGHT));
        }
        "wipe" | "page_peel" => {
            let w = t * rect.width();
            cp.rect_filled(Rect::from_min_size(rect.min, Vec2::new(w, rect.height())), CornerRadius::ZERO, bg_b);
            cp.line_segment([Pos2::new(rect.left() + w, rect.top()), Pos2::new(rect.left() + w, rect.bottom())], Stroke::new(2.0, Color32::WHITE));
        }
        "iris_round" => {
            let r = t * rect.width() * 0.65;
            cp.circle_filled(c, r, bg_b);
            cp.circle_stroke(c, r, Stroke::new(1.2, pal::GOLD_BRIGHT));
        }
        "iris_diamond" => {
            let r = t * rect.width() * 0.65;
            let pts = vec![Pos2::new(c.x, c.y - r), Pos2::new(c.x + r, c.y), Pos2::new(c.x, c.y + r), Pos2::new(c.x - r, c.y)];
            cp.add(egui::Shape::convex_polygon(pts, bg_b, Stroke::new(1.0, pal::GOLD_BRIGHT)));
        }
        "clock_wipe" => {
            let sweep = t * std::f32::consts::TAU;
            let mut pts = vec![c];
            let steps = 16;
            for i in 0..=steps {
                let ang = -std::f32::consts::FRAC_PI_2 + sweep * (i as f32 / steps as f32);
                pts.push(Pos2::new(c.x + ang.cos() * rect.width(), c.y + ang.sin() * rect.width()));
            }
            cp.add(egui::Shape::convex_polygon(pts, Color32::from_rgba_unmultiplied(bg_b.r(), bg_b.g(), bg_b.b(), 210), Stroke::NONE));
        }
        "constant_power" => {
            let mut pts = Vec::new();
            let mut pts2 = Vec::new();
            for i in 0..=20 {
                let f = i as f32 / 20.0;
                let x = rect.left() + f * rect.width();
                let y1 = rect.bottom() - 8.0 - (f * std::f32::consts::FRAC_PI_2).cos() * (rect.height() - 18.0);
                let y2 = rect.bottom() - 8.0 - (f * std::f32::consts::FRAC_PI_2).sin() * (rect.height() - 18.0);
                pts.push(Pos2::new(x, y1));
                pts2.push(Pos2::new(x, y2));
            }
            cp.add(egui::Shape::line(pts, Stroke::new(2.0, pal::ROYAL_BLUE_BRIGHT)));
            cp.add(egui::Shape::line(pts2, Stroke::new(2.0, pal::GOLD_BRIGHT)));
            let px = rect.left() + t * rect.width();
            cp.line_segment([Pos2::new(px, rect.top() + 4.0), Pos2::new(px, rect.bottom() - 4.0)], Stroke::new(1.0, Color32::WHITE));
        }
        "gaussian_blur" | "directional_blur" | "camera_blur" | "bokeh_blur" | "sharpen" | "unsharp_mask" => {
            for r in [22.0_f32, 16.0, 10.0, 5.0] {
                let rad = r * (0.4 + 0.7 * t);
                let alpha = (35.0 + (22.0 - r) * 3.0) as u8;
                cp.circle_filled(c, rad, Color32::from_rgba_unmultiplied(180, 215, 255, alpha));
            }
        }
        "edge_glow" | "lens_flare" | "volumetric_rays" => {
            let sx = rect.left() + rect.width() * (0.2 + 0.6 * t);
            let sy = c.y;
            cp.circle_filled(Pos2::new(sx, sy), 18.0, Color32::from_rgba_unmultiplied(255, 210, 110, 95));
            cp.circle_filled(Pos2::new(sx, sy), 6.0, Color32::WHITE);
            cp.line_segment([Pos2::new(rect.left(), sy), Pos2::new(rect.right(), sy)], Stroke::new(1.5, Color32::from_rgba_unmultiplied(255, 232, 165, 170)));
        }
        "rgb_split" => {
            let d = 2.0 + t * 8.0;
            cp.circle_filled(c - Vec2::new(d, 0.0), 10.0, Color32::from_rgba_unmultiplied(255, 60, 80, 170));
            cp.circle_filled(c, 10.0, Color32::from_rgba_unmultiplied(60, 255, 130, 150));
            cp.circle_filled(c + Vec2::new(d, 0.0), 10.0, Color32::from_rgba_unmultiplied(60, 150, 255, 170));
        }
        "noise" => {
            for k in 0..24 {
                let seed = ((k as f32 * 37.3 + phase * 19.1).sin() * 43758.5).fract().abs();
                let seed2 = ((k as f32 * 91.7 + phase * 13.7).cos() * 21345.2).fract().abs();
                let x = rect.left() + seed * rect.width();
                let y = rect.top() + seed2 * rect.height();
                cp.rect_filled(
                    Rect::from_center_size(Pos2::new(x, y), Vec2::splat(2.5)),
                    CornerRadius::ZERO,
                    Color32::from_rgba_unmultiplied(255, 255, 255, 145),
                );
            }
        }
        "black_white" | "posterize" | "invert" | "color_pass" => {
            let split = rect.left() + t * rect.width();
            let overlay = match id {
                "invert" => Color32::from_rgba_unmultiplied(235, 140, 75, 190),
                "posterize" => Color32::from_rgba_unmultiplied(212, 175, 55, 165),
                "color_pass" => Color32::from_rgba_unmultiplied(90, 96, 110, 175),
                _ => Color32::from_rgba_unmultiplied(128, 128, 128, 175),
            };
            cp.rect_filled(Rect::from_min_max(Pos2::new(split, rect.top()), rect.max), CornerRadius::ZERO, overlay);
            cp.line_segment([Pos2::new(split, rect.top()), Pos2::new(split, rect.bottom())], Stroke::new(1.5, pal::GOLD_BRIGHT));
        }
        "mirror" => {
            cp.circle_filled(Pos2::new(c.x - 12.0 * t, c.y), 9.0, pal::GOLD_BRIGHT);
            cp.circle_filled(Pos2::new(c.x + 12.0 * t, c.y), 9.0, pal::GOLD_BRIGHT);
            cp.line_segment([Pos2::new(c.x, rect.top()), Pos2::new(c.x, rect.bottom())], Stroke::new(1.0, Color32::WHITE));
        }
        "twirl" | "wave_warp" | "basic_3d" | "lens_distortion" | "transform" | "offset" => {
            let mut pts = Vec::new();
            for i in 0..=18 {
                let f = i as f32 / 18.0;
                let x = rect.left() + f * rect.width();
                let y = c.y + (f * 9.0 + phase * 3.0).sin() * 9.0;
                pts.push(Pos2::new(x, y));
            }
            cp.add(egui::Shape::line(pts, Stroke::new(2.2, pal::GOLD_BRIGHT)));
        }
        "vignette" => {
            cp.rect_stroke(
                rect.shrink(3.0),
                CornerRadius::same(4),
                Stroke::new(8.0 * (0.4 + 0.6 * t), Color32::from_rgba_unmultiplied(0, 0, 0, 195)),
                egui::StrokeKind::Inside,
            );
        }
        "ultra_key" | "luma_key" => {
            cp.rect_filled(rect, CornerRadius::same(4), Color32::from_rgb(24, 148, 72));
            cp.rect_filled(
                Rect::from_min_size(Pos2::new(rect.left() + t * rect.width() * 0.6, rect.top()), rect.size()),
                CornerRadius::ZERO,
                Color32::from_rgb(38, 46, 62),
            );
            cp.circle_filled(c, 10.0, pal::GOLD_BRIGHT);
        }
        _ => {
            // Color Grading / Lumetri / Levels / CDL animated sweep
            let cols = [Color32::from_rgb(220, 72, 72), Color32::from_rgb(92, 224, 130), Color32::from_rgb(80, 152, 255)];
            for (i, col) in cols.iter().enumerate() {
                let x = rect.left() + rect.width() * (0.28 + i as f32 * 0.22);
                let r = 8.0 + ((phase + i as f32 * 1.4).sin() * 0.5 + 0.5) * 4.0;
                cp.circle_stroke(Pos2::new(x, c.y), r, Stroke::new(1.8, *col));
            }
        }
    }

    // Subtle border
    p.rect_stroke(rect, CornerRadius::same(4), Stroke::new(1.0, Color32::from_rgb(54, 66, 86)), egui::StrokeKind::Inside);
}

fn preview_tile(app: &mut kalantraApp, ui: &mut egui::Ui, label: &str, id: &str, tile: Tile, phase: f32) {
    let selected_id = egui::Id::unique("kalantra.effects.selected");
    let sel: String = ui.ctx().data_mut(|d| d.get_temp(selected_id)).unwrap_or_default();
    let is_sel = sel == id;

    let size = Vec2::new(118.0, 82.0);
    let (rect, resp) = ui.allocate_exact_size(size, Sense::click());
    let hovered = resp.hovered();

    let p = ui.painter();
    p.rect_filled(
        rect,
        CornerRadius::same(6),
        if is_sel {
            Color32::from_rgb(32, 38, 54)
        } else if hovered {
            Color32::from_rgb(26, 31, 44)
        } else {
            pal::PANEL_BLACK
        },
    );
    p.rect_stroke(
        rect,
        CornerRadius::same(6),
        Stroke::new(
            if is_sel { 1.4 } else { 1.0 },
            if is_sel {
                pal::GOLD
            } else if hovered {
                pal::ROYAL_BLUE_BRIGHT
            } else {
                Color32::from_rgb(42, 50, 66)
            },
        ),
        egui::StrokeKind::Inside,
    );

    let thumb = Rect::from_min_size(rect.min + Vec2::new(5.0, 5.0), Vec2::new(rect.width() - 10.0, 48.0));
    paint_effect_preview(p, thumb, id, phase);

    if tile == (Tile::Effect { gpu: true }) {
        let badge = Rect::from_min_size(Pos2::new(thumb.right() - 26.0, thumb.top() + 3.0), Vec2::new(23.0, 12.0));
        p.rect_filled(badge, CornerRadius::same(3), Color32::from_rgba_unmultiplied(16, 48, 34, 220));
        p.text(badge.center(), egui::Align2::CENTER_CENTER, "GPU", egui::FontId::proportional(7.5), Color32::from_rgb(138, 232, 180));
    }

    let tp = p.with_clip_rect(Rect::from_min_max(Pos2::new(rect.left() + 5.0, thumb.bottom() + 2.0), Pos2::new(rect.right() - 5.0, rect.bottom() - 2.0)));
    tp.text(
        Pos2::new(rect.center().x, thumb.bottom() + 13.0),
        egui::Align2::CENTER_CENTER,
        label,
        egui::FontId::proportional(10.0),
        if is_sel { pal::GOLD_BRIGHT } else { Color32::WHITE },
    );

    super::key(&format!("kalantra.effects.tile.{id}"), &resp, label);
    resp.widget_info(|| egui::WidgetInfo::selected(egui::WidgetType::Button, true, is_sel, label));
    let hint = match tile {
        Tile::Effect { .. } => format!("{label}: click to apply to the selected clip"),
        Tile::Transition => format!("{label}: click to add at the selected clips' cuts, or at the cut under the playhead"),
    };
    if resp.on_hover_text(hint).clicked() {
        ui.ctx().data_mut(|d| d.insert_temp(selected_id, id.to_string()));
        match tile {
            Tile::Effect { .. } => apply(app, id),
            Tile::Transition => apply_transition(app, ui, label, id),
        }
    }
}

pub fn show(app: &mut kalantraApp, ui: &mut egui::Ui) {
    let ctx = ui.ctx().clone();
    let search_id = egui::Id::unique("kalantra.effects.search");
    let mut query: String = ui.ctx().data_mut(|d| d.get_temp(search_id)).unwrap_or_default();

    let tab = app.ui.kalantra.effects_cat_tab.clone();
    let is_visual_tab = !matches!(tab.as_str(), "shapes" | "macros");
    if is_visual_tab {
        ui.ctx().request_repaint_after(Duration::from_millis(66));
    }
    let phase = ui.input(|i| i.time) as f32 * 2.2;

    ui.horizontal_wrapped(|ui| {
        ui.label(RichText::new("06 · EFFECTS & TRANSITIONS").strong().size(12.0).color(pal::GOLD_BRIGHT));
        gpu_chip(ui, "LIVE LOOP PREVIEWS");
        ui.separator();
        for (id, label) in [
            ("transitions", "Transitions"),
            ("blur_glow", "Blur & Glow"),
            ("color_key", "Color & Key"),
            ("stylize", "Stylize & Glitch"),
            ("distort", "Distort & 3D"),
            ("shapes", "Shapes"),
            ("macros", "Macros"),
        ] {
            let active = tab == id;
            let btn = egui::Button::new(RichText::new(label).size(11.0).strong().color(if active { pal::OBSIDIAN_BG } else { Color32::WHITE }))
                .fill(if active { pal::GOLD } else { Color32::from_rgb(26, 30, 40) })
                .corner_radius(CornerRadius::same(4));
            let r = ui.add(btn);
            super::key(&format!("kalantra.effects.tab.{id}"), &r, label);
            if r.clicked() {
                app.ui.kalantra.effects_cat_tab = id.into();
            }
        }
        ui.separator();
        let search_resp = ui.add(egui::TextEdit::singleline(&mut query).hint_text("Filter FX…").desired_width(120.0));
        if search_resp.changed() {
            ui.ctx().data_mut(|d| d.insert_temp(search_id, query.clone()));
        }
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            if ui.button("Effect Controls").clicked() {
                app.show_panel(crate::dock::PanelKind::EffectControls);
            }
            if ui.button("Full 85+ Catalog").clicked() {
                app.show_panel(crate::dock::PanelKind::Effects);
            }
        });
    });

    ui.add_space(6.0);
    let q = query.trim().to_ascii_lowercase();
    let matches_q = |lbl: &str, id: &str| q.is_empty() || lbl.to_ascii_lowercase().contains(&q) || id.to_ascii_lowercase().contains(&q);

    egui::ScrollArea::horizontal().id_salt("kalantra.effects.strip").show(ui, |ui| {
        ui.horizontal(|ui| {
            ui.spacing_mut().item_spacing.x = 8.0;
            match tab.as_str() {
                "blur_glow" => {
                    for (lbl, eff, is_gpu) in [
                        ("Gaussian Blur", "gaussian_blur", true),
                        ("Directional Blur", "directional_blur", true),
                        ("Camera Blur", "camera_blur", true),
                        ("Bokeh Blur", "bokeh_blur", true),
                        ("Edge Glow", "edge_glow", false),
                        ("Lens Flare", "lens_flare", false),
                        ("Volumetric Rays", "volumetric_rays", false),
                        ("Unsharp Mask", "unsharp_mask", true),
                        ("Sharpen", "sharpen", true),
                    ] {
                        if matches_q(lbl, eff) {
                            preview_tile(app, ui, lbl, eff, Tile::Effect { gpu: is_gpu }, phase);
                        }
                    }
                }
                "color_key" => {
                    for (lbl, eff, is_gpu) in [
                        ("Color Wheels", "lumetri", true),
                        ("ASC CDL", "asc_cdl", true),
                        ("Three-Way", "three_way_color", true),
                        ("Levels", "levels", true),
                        ("Tint", "tint", true),
                        ("Vignette", "vignette", true),
                        ("Video Limiter", "video_limiter", true),
                        ("Ultra Key", "ultra_key", false),
                        ("Luma Key", "luma_key", false),
                        ("Leave Color", "leave_color", true),
                        ("Channel Mix", "channel_mix", true),
                    ] {
                        if matches_q(lbl, eff) {
                            preview_tile(app, ui, lbl, eff, Tile::Effect { gpu: is_gpu }, phase);
                        }
                    }
                }
                "stylize" => {
                    for (lbl, eff, is_gpu) in [
                        ("RGB Split", "rgb_split", false),
                        ("Film Grain", "noise", false),
                        ("Color Pass", "color_pass", true),
                        ("Black & White", "black_white", true),
                        ("Posterize", "posterize", true),
                        ("Invert", "invert", true),
                        ("Drop Shadow", "drop_shadow", false),
                        ("Median Smooth", "median", false),
                    ] {
                        if matches_q(lbl, eff) {
                            preview_tile(app, ui, lbl, eff, Tile::Effect { gpu: is_gpu }, phase);
                        }
                    }
                }
                "distort" => {
                    for (lbl, eff, is_gpu) in [
                        ("Mirror Reflect", "mirror", true),
                        ("Offset", "offset", true),
                        ("Twirl Vortex", "twirl", false),
                        ("Wave Warp", "wave_warp", false),
                        ("Lens Distort", "lens_distortion", false),
                        ("Basic 3D Tilt", "basic_3d", false),
                        ("Transform", "transform", true),
                        ("Crop Frame", "crop", true),
                        ("Edge Feather", "edge_feather", true),
                        ("Flip H", "horizontal_flip", true),
                        ("Flip V", "vertical_flip", true),
                    ] {
                        if matches_q(lbl, eff) {
                            preview_tile(app, ui, lbl, eff, Tile::Effect { gpu: is_gpu }, phase);
                        }
                    }
                }
                "shapes" => {
                    for (lbl, shape, sides) in [
                        ("□ Rectangle", "rectangle", 4),
                        ("◯ Circle / Ellipse", "ellipse", 4),
                        ("△ Triangle", "polygon", 3),
                        ("⬠ Pentagon / Star", "polygon", 5),
                        ("⬡ Hexagon", "polygon", 6),
                        ("⬢ Octagon", "polygon", 8),
                    ] {
                        if matches_q(lbl, shape) && gold_button(ui, lbl).clicked() {
                            let _ = crate::menus::invoke(app, &ctx, "graphics.newShape", json!({"shape": shape, "sides": sides, "seconds": 5.0}));
                        }
                    }
                    if royal_button(ui, "T Title Overlay").clicked() {
                        let _ = crate::menus::invoke(app, &ctx, "graphics.newText", json!({"text": "KALANTRA"}));
                    }
                }
                "macros" => {
                    ui.add(egui::TextEdit::singleline(&mut app.ui.kalantra.effect_macro_name).hint_text("Macro name…").desired_width(160.0));
                    if gold_button(ui, "Save Current Stack as Macro").clicked() && !app.ui.kalantra.effect_macro_name.trim().is_empty() {
                        match app.session.execute("kalantra.effects.saveMacro", json!({"name": app.ui.kalantra.effect_macro_name})) {
                            Ok(_) => {
                                app.ui.status = format!("Saved effect macro '{}'", app.ui.kalantra.effect_macro_name);
                                app.ui.kalantra.effect_macro_name.clear();
                            }
                            Err(e) => app.ui.status = e.to_string(),
                        }
                    }
                    for mac in app.session.project.studio.effect_macros.clone() {
                        if matches_q(&mac.name, &mac.name) && royal_button(ui, &mac.name).clicked() {
                            for eff in &mac.effect_ids {
                                apply(app, eff);
                            }
                        }
                    }
                }
                _ => {
                    transition_controls(ui);
                    for (lbl, tr) in [
                        ("Cross Dissolve", "cross_dissolve"),
                        ("Dip to Black", "dip_to_black"),
                        ("Dip to White", "dip_to_white"),
                        ("Film Dissolve", "film_dissolve"),
                        ("Push Slide", "push"),
                        ("Wipe", "wipe"),
                        ("Iris Circle", "iris_round"),
                        ("Iris Diamond", "iris_diamond"),
                        ("Page Peel", "page_peel"),
                        ("Clock Wipe", "clock_wipe"),
                        ("Audio Power", "constant_power"),
                    ] {
                        if matches_q(lbl, tr) {
                            preview_tile(app, ui, lbl, tr, Tile::Transition, phase);
                        }
                    }
                }
            }
        });
    });
}
