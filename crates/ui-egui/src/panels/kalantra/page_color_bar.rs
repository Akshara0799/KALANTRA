//! Page 07 — DaVinci-Grade Color, Scopes, Wheels & Node Graph Suite (Matches Image 5 1-to-1):
//! - Top strip with Mode Tabs & Color Space presets (`Rec.709`, `HLG`, `PQ HDR`)
//! - Upper 3-column studio: Left Video Scopes (RGB Parade + Vectorscope + Luma Waveform) |
//!   Center Live Program Monitor | Right Color Node Graph + Basic Correction / Tone / Curves
//! - Middle strip: 4 draggable Color Wheels (`LIFT`, `GAMMA`, `GAIN`, `OFFSET`), each with a
//!   lightness slider, Reset & live R/G/B readouts wired directly to `lumetri`
//! - Bottom: Live Timeline / Project Bin / Audio Meters dock area.

use egui::{Color32, CornerRadius, Pos2, Rect, RichText, Sense, Stroke, Vec2};
use serde_json::json;

use crate::appearance::kalantra_palette as pal;
use crate::kalantraApp;

use super::{gold_button, royal_button, studio_card};

fn ensure_and_set_lumetri(app: &mut kalantraApp, param: &str, value: serde_json::Value, merge: bool) {
    super::set_selected_params(app, "lumetri", &[(param, value)], merge.then_some(param), false);
}

fn read_lumetri_float(app: &kalantraApp, param: &str, default: f64) -> f64 {
    super::selected_float(app, "lumetri", param, default)
}

/// The three tonal wheels of `lumetri`: colour and lightness parameter.
const TONES: [(&str, &str); 3] = [("wheel_shadows", "wheel_shadows_l"), ("wheel_midtones", "wheel_midtones_l"), ("wheel_highlights", "wheel_highlights_l")];

/// A wheel of the strip: one tonal range, or all three together.
#[derive(Clone, Copy)]
struct Wheel {
    title: &'static str,
    tones: &'static [(&'static str, &'static str)],
}

/// Offset moves the three tonal wheels by the same amount: what it shows is what they share.
const WHEELS: [Wheel; 4] = [
    Wheel { title: "LIFT", tones: TONES.split_at(1).0 },
    Wheel { title: "GAMMA", tones: TONES.split_at(1).1.split_at(1).0 },
    Wheel { title: "GAIN", tones: TONES.split_at(2).1 },
    Wheel { title: "OFFSET", tones: &TONES },
];

impl Wheel {
    fn tint(&self, app: &kalantraApp) -> [f64; 2] {
        let n = self.tones.len() as f64;
        self.tones.iter().map(|(t, _)| read_tint(app, t)).fold([0.0, 0.0], |a, v| [a[0] + v[0] / n, a[1] + v[1] / n])
    }

    fn light(&self, app: &kalantraApp) -> f64 {
        self.tones.iter().map(|(_, l)| read_lumetri_float(app, l, 0.0)).sum::<f64>() / self.tones.len() as f64
    }

    fn set_tint(&self, app: &mut kalantraApp, to: [f64; 2], drag: Option<&str>, begin: bool) {
        let from = self.tint(app);
        let params: Vec<_> = self
            .tones
            .iter()
            .map(|(t, _)| {
                let v = read_tint(app, t);
                (*t, json!([(v[0] + to[0] - from[0]).clamp(-1.0, 1.0), (v[1] + to[1] - from[1]).clamp(-1.0, 1.0)]))
            })
            .collect();
        super::set_selected_params(app, "lumetri", &params, drag, begin);
    }

    fn set_light(&self, app: &mut kalantraApp, to: f64, drag: Option<&str>, begin: bool) {
        let from = self.light(app);
        let params: Vec<_> = self.tones.iter().map(|(_, l)| (*l, json!((read_lumetri_float(app, l, 0.0) + to - from).clamp(-100.0, 100.0)))).collect();
        super::set_selected_params(app, "lumetri", &params, drag, begin);
    }
}

fn read_tint(app: &kalantraApp, param: &str) -> [f64; 2] {
    match super::selected_param(app, "lumetri", param) {
        Some(kalantra_project::ParamValue::Vec2(v)) => [v.x, v.y],
        _ => [0.0, 0.0],
    }
}

/// How much a wheel position adds to red, green and blue: red is at 0°, green at 120°, blue at 240°.
fn wheel_channels([x, y]: [f64; 2]) -> [f64; 3] {
    let len = x.hypot(y).min(1.0);
    let a = y.atan2(x);
    let third = std::f64::consts::TAU / 3.0;
    // adding 0 turns a negative zero into 0, so a neutral wheel reads +0.00
    [a, a - third, a + third].map(|t| t.cos() * len + 0.0)
}

fn draw_hue_wheel(ui: &mut egui::Ui, title: &str, rad: f32, offset: [f64; 2]) -> (egui::Response, Pos2) {
    let (wheel_r, r) = ui.allocate_exact_size(Vec2::new(rad * 2.5, rad * 2.5 + 16.0), Sense::click_and_drag());
    let p = ui.painter();
    let center = Pos2::new(wheel_r.center().x, wheel_r.top() + rad + 18.0);
    let segs = 32usize;
    for s in 0..segs {
        let a0 = (s as f32 / segs as f32) * std::f32::consts::TAU;
        let a1 = ((s + 1) as f32 / segs as f32) * std::f32::consts::TAU;
        let hue = s as f32 / segs as f32;
        let r_c = ((hue * 6.0 - 3.0).abs() - 1.0).clamp(0.0, 1.0);
        let g_c = (2.0 - (hue * 6.0 - 2.0).abs()).clamp(0.0, 1.0);
        let b_c = (2.0 - (hue * 6.0 - 4.0).abs()).clamp(0.0, 1.0);
        let col = Color32::from_rgb((r_c * 235.0) as u8, (g_c * 235.0) as u8, (b_c * 235.0) as u8);
        // angles go anticlockwise from red, as the wheel's values do
        p.line_segment([center + Vec2::new(a0.cos(), -a0.sin()) * rad, center + Vec2::new(a1.cos(), -a1.sin()) * rad], Stroke::new(3.6, col));
    }
    p.circle_filled(center, rad - 3.0, Color32::from_rgb(16, 19, 25));
    p.circle_stroke(center, rad - 3.0, Stroke::new(1.0, Color32::from_rgb(44, 50, 64)));
    p.line_segment([Pos2::new(center.x - rad * 0.45, center.y), Pos2::new(center.x + rad * 0.45, center.y)], Stroke::new(0.7, Color32::from_rgb(76, 84, 100)));
    p.line_segment([Pos2::new(center.x, center.y - rad * 0.45), Pos2::new(center.x, center.y + rad * 0.45)], Stroke::new(0.7, Color32::from_rgb(76, 84, 100)));
    let puck = Pos2::new(center.x + (offset[0] as f32).clamp(-1.0, 1.0) * (rad - 6.0), center.y - (offset[1] as f32).clamp(-1.0, 1.0) * (rad - 6.0));
    p.line_segment([center, puck], Stroke::new(1.0, Color32::from_rgba_unmultiplied(224, 169, 72, 120)));
    p.circle_filled(puck, 3.6, pal::GOLD_BRIGHT);
    p.text(
        Pos2::new(wheel_r.center().x, wheel_r.top() + 1.0),
        egui::Align2::CENTER_TOP,
        title,
        egui::FontId::proportional(9.5),
        Color32::from_rgb(206, 214, 228),
    );
    (r, center)
}

pub fn show_full(app: &mut kalantraApp, ui: &mut egui::Ui, rect: Rect) {
    let top_h = 66.0;
    let wheels_h = 216.0;
    let avail_after_top = (rect.height() - top_h - wheels_h).max(200.0);
    let upper_h = (avail_after_top * 0.62).clamp(185.0, 390.0);

    let top_rect = Rect::from_min_size(rect.min, Vec2::new(rect.width(), top_h));
    let upper_rect = Rect::from_min_size(Pos2::new(rect.left(), top_rect.bottom()), Vec2::new(rect.width(), upper_h));
    let wheels_rect = Rect::from_min_size(Pos2::new(rect.left(), upper_rect.bottom()), Vec2::new(rect.width(), wheels_h));
    let bot_rect = Rect::from_min_max(Pos2::new(rect.left(), wheels_rect.bottom()), rect.max);

    // 1. Two-row Top Navigation & Mode Strip (zero right-edge clipping at 980px+)
    ui.painter().rect_filled(top_rect, CornerRadius::ZERO, pal::CHROME_BLACK);
    ui.painter()
        .line_segment([Pos2::new(top_rect.left(), top_rect.bottom()), Pos2::new(top_rect.right(), top_rect.bottom())], Stroke::new(1.0, pal::BORDER_ROYAL));
    let mut top_ui = ui.new_child(egui::UiBuilder::new().max_rect(top_rect.shrink2(Vec2::new(10.0, 4.0))));
    top_ui.vertical(|ui| {
        ui.horizontal_wrapped(|ui| {
            ui.label(RichText::new("07 · COLOR & SCOPES").strong().size(12.5).color(pal::GOLD_BRIGHT));
            ui.label(RichText::new("⚡ GPU WHEELS").size(9.5).strong().color(Color32::from_rgb(138, 232, 180)));
            ui.separator();
            for (id, label) in
                [("wheels", "3-Way Wheels & Primary"), ("curves", "Tone Curves & Parade"), ("hsl", "HSL Secondary"), ("looks", "Film Looks & LUTs")]
            {
                let active = app.ui.kalantra.color_wheels_tab == id;
                let btn = egui::Button::new(RichText::new(label).size(11.0).strong().color(if active { pal::OBSIDIAN_BG } else { Color32::WHITE }))
                    .fill(if active { pal::GOLD } else { Color32::from_rgb(26, 30, 40) })
                    .corner_radius(CornerRadius::same(4));
                if ui.add(btn).clicked() {
                    app.ui.kalantra.color_wheels_tab = id.into();
                }
            }
        });
        ui.add_space(2.0);
        ui.horizontal_wrapped(|ui| {
            for (lbl, col, val) in [
                ("Boost Sat +30", "saturation", 130.0),
                ("Warm +20", "temperature", 20.0),
                ("Cool -20", "temperature", -20.0),
                ("Vignette", "vignette_amount", -1.4),
            ] {
                if ui.small_button(lbl).clicked() {
                    ensure_and_set_lumetri(app, col, json!(val), false);
                    app.ui.status = format!("Applied {lbl}");
                }
            }
            let reset = ui.small_button("Reset Grade");
            super::key("kalantra.color.resetGrade", &reset, "Reset Grade");
            if reset.clicked() {
                let zero = |k| (k, json!(0.0));
                let mut all: Vec<_> =
                    ["exposure", "contrast", "temperature", "tint", "highlights", "shadows", "whites", "blacks", "faded_film", "vignette_amount"]
                        .map(zero)
                        .into();
                all.push(("saturation", json!(100.0)));
                all.push(("look", json!(0)));
                for (tint, light) in TONES {
                    all.push((tint, json!([0.0, 0.0])));
                    all.push((light, json!(0.0)));
                }
                super::set_selected_params(app, "lumetri", &all, None, false);
                app.ui.status = "Reset the grade".into();
            }
            ui.separator();
            for (lbl, id) in [("Rec.709", "Rec. 709"), ("HLG", "Rec. 2100 HLG"), ("PQ HDR", "Rec. 2100 PQ"), ("DV P8.1 Base", "Rec. 2100 PQ")] {
                if ui.small_button(lbl).on_hover_text("MultiMaster color space / trim target").clicked() {
                    match app.session.execute("sequence.colorSettings", json!({"workingSpace": id})) {
                        Ok(_) => app.ui.status = format!("MultiMaster trim target set to {lbl} ({id})"),
                        Err(e) => app.ui.status = e.to_string(),
                    }
                }
            }
            ui.separator();
            if ui.small_button("A/B Wipe").clicked() {
                let cur = app.ui.program.display_mode() == Some(crate::state::DisplayMode::Comparison);
                let cmd = if cur { "view.display.composite" } else { "view.display.comparison" };
                let ctx = ui.ctx().clone();
                let _ = crate::menus::invoke(app, &ctx, cmd, json!({}));
            }
            if royal_button(ui, "Lumetri Scopes").clicked() {
                app.show_panel(crate::dock::PanelKind::LumetriScopes);
            }
        });
    });

    // 2. Upper 3-Column Area: Video Scopes | Program Monitor | Color Node Graph + Sliders
    let scopes_w = (upper_rect.width() * 0.27).clamp(240.0, 380.0);
    let insp_w = (upper_rect.width() * 0.28).clamp(260.0, 400.0);
    let scopes_r = Rect::from_min_size(upper_rect.min, Vec2::new(scopes_w, upper_rect.height()));
    let prg_r =
        Rect::from_min_size(Pos2::new(scopes_r.right(), upper_rect.top()), Vec2::new((upper_rect.width() - scopes_w - insp_w).max(200.0), upper_rect.height()));
    let insp_r = Rect::from_min_max(Pos2::new(prg_r.right(), upper_rect.top()), upper_rect.max);

    // 2a. Left: Real Live Video Scopes (Parade / Vectorscope / Waveform via scope_worker)
    let mut sc_ui = ui.new_child(egui::UiBuilder::new().max_rect(scopes_r.shrink(4.0)));
    studio_card(&mut sc_ui, "Video Scopes · Live Engine Scopes", |ui| {
        let av = ui.available_size();
        let inner = Rect::from_min_size(ui.cursor().min, Vec2::new(av.x.max(120.0), av.y.max(130.0)));
        ui.allocate_rect(inner, Sense::hover());
        crate::panels::scopes::show(app, ui, inner);
    });

    // 2b. Center: Live Program Monitor
    crate::panels::monitor::show(app, ui, prg_r, crate::panels::monitor::Which::Program);

    // 2c. Right: Color Node Graph + Grading Sliders
    let mut in_ui = ui.new_child(egui::UiBuilder::new().max_rect(insp_r.shrink(4.0)));
    egui::ScrollArea::vertical().id_salt("kalantra.color.insp").show(&mut in_ui, |ui| {
        studio_card(ui, "Node Graph", |ui| {
            ui.horizontal_wrapped(|ui| {
                for (lbl, tab) in [("01 Primaries", "wheels"), ("02 Curves", "curves"), ("03 HSL Qual", "hsl"), ("04 Looks", "looks")] {
                    let active = app.ui.kalantra.color_wheels_tab == tab;
                    if (if active { gold_button(ui, lbl) } else { royal_button(ui, lbl) }).clicked() {
                        app.ui.kalantra.color_wheels_tab = tab.into();
                    }
                }
            });
        });
        ui.add_space(4.0);
        studio_card(ui, "Basic Correction & Tone", |ui| {
            // each slider shows the selected clip's own value
            for (label, param, range, suffix, scale, base) in [
                ("Temp:", "temperature", 2500.0..=9500.0, " K", 40.0, 5600.0),
                ("Exposure:", "exposure", -4.0..=4.0, " EV", 1.0, 0.0),
                ("Contrast:", "contrast", -100.0..=100.0, "", 1.0, 0.0),
                ("Highlights:", "highlights", -100.0..=100.0, "", 1.0, 0.0),
                ("Shadows:", "shadows", -100.0..=100.0, "", 1.0, 0.0),
            ] {
                ui.horizontal(|ui| {
                    let name = ui.label(label);
                    let mut v = read_lumetri_float(app, param, 0.0) * scale + base;
                    let resp = ui.add(egui::Slider::new(&mut v, range).suffix(suffix)).labelled_by(name.id);
                    if resp.changed() {
                        super::set_selected_params(app, "lumetri", &[(param, json!((v - base) / scale))], Some(param), resp.drag_started());
                    }
                });
            }
        });
    });

    // 3. Middle Strip: 4 Large Draggable Wheels / Curves / HSL / Film Looks
    ui.painter().rect_filled(wheels_rect, CornerRadius::ZERO, pal::PANEL_BLACK);
    ui.painter().line_segment(
        [Pos2::new(wheels_rect.left(), wheels_rect.top()), Pos2::new(wheels_rect.right(), wheels_rect.top())],
        Stroke::new(1.0, pal::BORDER_ROYAL),
    );
    ui.painter().line_segment(
        [Pos2::new(wheels_rect.left(), wheels_rect.bottom()), Pos2::new(wheels_rect.right(), wheels_rect.bottom())],
        Stroke::new(1.0, pal::BORDER_ROYAL),
    );
    let mut w_ui = ui.new_child(egui::UiBuilder::new().max_rect(wheels_rect.shrink2(Vec2::new(12.0, 6.0))));
    show_wheels_panel(app, &mut w_ui);

    // 4. Bottom Dock Area (Project Bin + Timeline + Audio Meters)
    app.dock_area(ui, bot_rect);
}

fn show_wheels_panel(app: &mut kalantraApp, ui: &mut egui::Ui) {
    match app.ui.kalantra.color_wheels_tab.as_str() {
        "looks" => {
            ui.horizontal_wrapped(|ui| {
                for (idx, lbl) in [
                    (0u32, "Reset Neutral"),
                    (1, "Teal & Orange"),
                    (2, "Warm Film"),
                    (3, "Cool Blue"),
                    (4, "Bleach Bypass"),
                    (5, "Faded Matte"),
                    (6, "Monochrome Noir"),
                    (7, "Golden Hour"),
                    (8, "Night Neon"),
                ] {
                    if gold_button(ui, lbl).clicked() {
                        ensure_and_set_lumetri(app, "look", json!(idx), false);
                        app.ui.status = format!("Applied Film Look: {lbl}");
                    }
                }
            });
            ui.add_space(6.0);
            ui.horizontal(|ui| {
                ui.add(egui::TextEdit::singleline(&mut app.ui.kalantra.color_look_name).hint_text("Save custom look…").desired_width(140.0));
                if royal_button(ui, "Save Look").clicked() && !app.ui.kalantra.color_look_name.trim().is_empty() {
                    let mut look = json!({"name": app.ui.kalantra.color_look_name});
                    for (param, default) in [("exposure", 0.0), ("contrast", 0.0), ("temperature", 0.0), ("tint", 0.0), ("saturation", 100.0)] {
                        look[param] = json!(read_lumetri_float(app, param, default));
                    }
                    match app.session.execute("kalantra.color.saveLook", look) {
                        Ok(_) => app.ui.kalantra.color_look_name.clear(),
                        Err(e) => app.ui.status = e.to_string(),
                    }
                }
                for look in app.session.project.studio.color_looks.clone().iter().rev().take(5) {
                    if ui.button(format!("★ {}", look.name)).clicked() {
                        let _ = app.session.execute("kalantra.color.applyLook", json!({"id": look.id}));
                    }
                }
            });
        }
        "hsl" => {
            let mut h_hue = read_lumetri_float(app, "hsl_hue", 22.0);
            let mut h_range = read_lumetri_float(app, "hsl_hue_range", 28.0);
            let mut h_sat = read_lumetri_float(app, "hsl_sat", 110.0);
            ui.horizontal_wrapped(|ui| {
                ui.label(RichText::new("HSL Secondary Qualifier:").strong().color(pal::ROYAL_BLUE_BRIGHT));
                for (lbl, hue, range, sat) in [("Skin Tones", 22.0, 28.0, 110.0), ("Sky Blue", 205.0, 35.0, 130.0), ("Foliage", 125.0, 40.0, 125.0)] {
                    if royal_button(ui, lbl).clicked() {
                        ensure_and_set_lumetri(app, "hsl_on", json!(true), false);
                        ensure_and_set_lumetri(app, "hsl_hue", json!(hue), true);
                        ensure_and_set_lumetri(app, "hsl_hue_range", json!(range), true);
                        ensure_and_set_lumetri(app, "hsl_sat", json!(sat), true);
                        app.ui.status = format!("HSL Qualifier active: {lbl}");
                    }
                }
                if ui.small_button("Mask ON").clicked() {
                    ensure_and_set_lumetri(app, "hsl_on", json!(true), false);
                    ensure_and_set_lumetri(app, "hsl_show_mask", json!(3u32), false);
                }
                if ui.small_button("Mask OFF").clicked() {
                    ensure_and_set_lumetri(app, "hsl_show_mask", json!(0u32), false);
                }
            });
            ui.add_space(4.0);
            ui.horizontal_wrapped(|ui| {
                if ui.add(egui::Slider::new(&mut h_hue, 0.0..=360.0).text("Key Hue°")).changed() {
                    ensure_and_set_lumetri(app, "hsl_on", json!(true), false);
                    ensure_and_set_lumetri(app, "hsl_hue", json!(h_hue), true);
                }
                if ui.add(egui::Slider::new(&mut h_range, 1.0..=180.0).text("Range°")).changed() {
                    ensure_and_set_lumetri(app, "hsl_hue_range", json!(h_range), true);
                }
                if ui.add(egui::Slider::new(&mut h_sat, 0.0..=200.0).text("Qual Sat%")).changed() {
                    ensure_and_set_lumetri(app, "hsl_sat", json!(h_sat), true);
                }
            });
        }
        "curves" => {
            let mut blacks = read_lumetri_float(app, "blacks", 0.0);
            let mut shadows = read_lumetri_float(app, "shadows", 0.0);
            let mut contrast = read_lumetri_float(app, "contrast", 0.0);
            let mut highlights = read_lumetri_float(app, "highlights", 0.0);
            let mut whites = read_lumetri_float(app, "whites", 0.0);
            ui.horizontal(|ui| {
                let (cr, _) = ui.allocate_exact_size(Vec2::new(150.0, 96.0), Sense::hover());
                let p = ui.painter();
                p.rect_filled(cr, CornerRadius::same(4), Color32::from_rgb(14, 17, 23));
                p.rect_stroke(cr, CornerRadius::same(4), Stroke::new(1.0, pal::BORDER_ROYAL), egui::StrokeKind::Inside);
                // Diagonal identity line
                p.line_segment(
                    [Pos2::new(cr.left() + 6.0, cr.bottom() - 6.0), Pos2::new(cr.right() - 6.0, cr.top() + 6.0)],
                    Stroke::new(0.8, Color32::from_rgb(56, 62, 76)),
                );
                let mut pts = Vec::with_capacity(25);
                for i in 0..=24 {
                    let x = i as f32 / 24.0;
                    let c = (contrast as f32 / 100.0) * 0.25;
                    let b_lift = (blacks as f32 / 100.0) * 0.18 * (1.0 - x).powi(2);
                    let w_lift = (whites as f32 / 100.0) * 0.18 * x.powi(2);
                    let s_bend = (shadows as f32 / 100.0) * 0.15 * (1.0 - x) * x * 2.0 * (1.0 - x);
                    let h_bend = (highlights as f32 / 100.0) * 0.15 * (1.0 - x) * x * 2.0 * x;
                    let y = (x + c * (x - 0.5) * 4.0 * x * (1.0 - x) + b_lift + w_lift + s_bend + h_bend).clamp(0.0, 1.0);
                    pts.push(Pos2::new(cr.left() + 6.0 + x * (cr.width() - 12.0), cr.bottom() - 6.0 - y * (cr.height() - 12.0)));
                }
                p.add(egui::Shape::line(pts, Stroke::new(2.0, pal::GOLD_BRIGHT)));
                ui.vertical(|ui| {
                    ui.horizontal_wrapped(|ui| {
                        if royal_button(ui, "Filmic S-Curve").clicked() {
                            ensure_and_set_lumetri(app, "contrast", json!(28.0), false);
                            ensure_and_set_lumetri(app, "shadows", json!(-14.0), false);
                            ensure_and_set_lumetri(app, "highlights", json!(14.0), false);
                        }
                        if ui.button("Faded Film Lift").clicked() {
                            ensure_and_set_lumetri(app, "faded_film", json!(26.0), false);
                            ensure_and_set_lumetri(app, "blacks", json!(18.0), false);
                        }
                        if ui.button("High-Key Crisp").clicked() {
                            ensure_and_set_lumetri(app, "exposure", json!(0.5), false);
                            ensure_and_set_lumetri(app, "whites", json!(22.0), false);
                            ensure_and_set_lumetri(app, "sharpen", json!(20.0), false);
                        }
                        if ui.small_button("Reset Curve").clicked() {
                            for k in ["blacks", "shadows", "contrast", "highlights", "whites", "faded_film"] {
                                ensure_and_set_lumetri(app, k, json!(0.0), false);
                            }
                        }
                    });
                    ui.horizontal_wrapped(|ui| {
                        if ui.add(egui::Slider::new(&mut blacks, -100.0..=100.0).text("Blacks")).changed() {
                            ensure_and_set_lumetri(app, "blacks", json!(blacks), true);
                        }
                        if ui.add(egui::Slider::new(&mut shadows, -100.0..=100.0).text("Shadows")).changed() {
                            ensure_and_set_lumetri(app, "shadows", json!(shadows), true);
                        }
                        if ui.add(egui::Slider::new(&mut contrast, -100.0..=100.0).text("Contrast")).changed() {
                            ensure_and_set_lumetri(app, "contrast", json!(contrast), true);
                        }
                        if ui.add(egui::Slider::new(&mut highlights, -100.0..=100.0).text("Highlights")).changed() {
                            ensure_and_set_lumetri(app, "highlights", json!(highlights), true);
                        }
                        if ui.add(egui::Slider::new(&mut whites, -100.0..=100.0).text("Whites")).changed() {
                            ensure_and_set_lumetri(app, "whites", json!(whites), true);
                        }
                    });
                });
            });
        }
        _ => {
            egui::ScrollArea::horizontal().id_salt("kalantra.color.wheels").show(ui, |ui| {
                ui.horizontal(|ui| {
                    let rad = ((ui.available_width() / 4.0 - 96.0) * 0.44).clamp(44.0, 62.0);
                    for wheel in WHEELS {
                        let title = wheel.title;
                        let tint = wheel.tint(app);
                        let (r, center) = draw_hue_wheel(ui, title, rad, tint);
                        super::key(&format!("kalantra.color.wheel.{title}"), &r, title);
                        if (r.clicked() || r.dragged())
                            && let Some(pos) = r.interact_pointer_pos()
                        {
                            // the puck follows the pointer to the rim of the wheel and no further
                            let v = Vec2::new(pos.x - center.x, center.y - pos.y) / (rad - 6.0);
                            let v = v / v.length().max(1.0);
                            wheel.set_tint(app, [f64::from(v.x), f64::from(v.y)], Some(title), r.drag_started() || r.clicked());
                        }
                        ui.vertical(|ui| {
                            ui.add_space(14.0);
                            for ((name, v), col) in ["R", "G", "B"].into_iter().zip(wheel_channels(tint)).zip([
                                Color32::from_rgb(230, 100, 100),
                                Color32::from_rgb(100, 215, 130),
                                Color32::from_rgb(100, 170, 240),
                            ]) {
                                ui.label(RichText::new(format!("{name} {v:+.2}")).size(9.5).color(col));
                            }
                            let mut light = wheel.light(app);
                            let resp = ui.add(egui::DragValue::new(&mut light).range(-100.0..=100.0).speed(0.5).max_decimals(1).prefix("Light "));
                            super::key(&format!("kalantra.color.wheel.{title}.light"), &resp, "Light");
                            if resp.changed() {
                                wheel.set_light(app, light, Some(&format!("{title} light")), resp.drag_started());
                            }
                            let reset = ui.small_button("Reset").on_hover_text(format!("Reset {title}"));
                            super::key(&format!("kalantra.color.wheel.{title}.reset"), &reset, "Reset");
                            if reset.clicked() {
                                let zero: Vec<_> = wheel.tones.iter().flat_map(|(t, l)| [(*t, json!([0.0, 0.0])), (*l, json!(0.0))]).collect();
                                super::set_selected_params(app, "lumetri", &zero, None, false);
                            }
                        });
                        ui.add_space(8.0);
                    }
                });
            });
        }
    }
}
