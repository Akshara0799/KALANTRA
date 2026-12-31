//! Page 08 — Fairlight Audio Post, Parametric EQ Graph & Track Mixer (Matches Image 6 1-to-1):
//! - Top strip with Mode tabs, quick DSP chain (+EQ, +Compressor, +Limiter, +DeNoise, +Reverb), ADR & Stem Split
//! - Upper 3-column studio: Left 20Hz-20kHz Parametric EQ Graph (two shelves, five bells) |
//!   Center Program Monitor | Right Live Track Mixer (Ch1/Ch2/Ch3/Master faders & Mute/Solo)
//! - Bottom: Live Timeline / Project Bin / LUFS Meters dock area.

use egui::{Color32, CornerRadius, Pos2, Rect, RichText, Sense, Stroke, Vec2};
use serde_json::json;

use crate::appearance::kalantra_palette as pal;
use crate::kalantraApp;

use super::{gold_button, royal_button, studio_card};

fn apply_audio_fx(app: &mut kalantraApp, eff: &str) {
    let Some(clip) = super::ensure_clip_ready(app) else {
        return;
    };
    match app.session.execute("effects.apply", json!({"clips": [clip], "effect": eff})) {
        Ok(_) => app.ui.status = format!("Applied {eff} to clip #{clip}"),
        Err(e) => app.ui.status = e.to_string(),
    }
}

const EQ: &str = "parametric_eq";
/// The graph's gain range, dB.
const EQ_RANGE: f64 = 24.0;
const EQ_MIN_HZ: f64 = 20.0;
const EQ_MAX_HZ: f64 = 20_000.0;

/// A band of the parametric EQ: the prefix of its parameters, its name and its colour.
struct Band {
    id: &'static str,
    name: &'static str,
    color: Color32,
}

const BANDS: [Band; 7] = [
    Band { id: "low", name: "Low", color: Color32::from_rgb(240, 130, 110) },
    Band { id: "b1", name: "1", color: Color32::from_rgb(190, 140, 240) },
    Band { id: "b2", name: "2", color: pal::GOLD_BRIGHT },
    Band { id: "mid", name: "3", color: Color32::from_rgb(95, 220, 145) },
    Band { id: "b4", name: "4", color: Color32::from_rgb(70, 175, 240) },
    Band { id: "b5", name: "5", color: Color32::from_rgb(225, 140, 230) },
    Band { id: "high", name: "High", color: Color32::from_rgb(130, 215, 225) },
];

/// Where a frequency stands across the graph (0 to 1, logarithmic), and back.
fn freq_to_u(hz: f64) -> f64 {
    ((hz.clamp(EQ_MIN_HZ, EQ_MAX_HZ) / EQ_MIN_HZ).ln() / (EQ_MAX_HZ / EQ_MIN_HZ).ln()).clamp(0.0, 1.0)
}
fn u_to_freq(u: f64) -> f64 {
    EQ_MIN_HZ * (EQ_MAX_HZ / EQ_MIN_HZ).powf(u.clamp(0.0, 1.0))
}

/// The EQ on the selected clip and the media time its values are read at; a flat EQ if it has none.
fn selected_eq(app: &kalantraApp) -> Option<(kalantra_project::EffectInstance, kalantra_time::Tick)> {
    let found = super::effect_target(app, EQ).and_then(|c| app.session.active_sequence()?.find_item(c)).and_then(|(_, it)| {
        let last = (it.end() - kalantra_time::Tick(1)).max(it.start);
        let at = it.effect_time_at(app.session.playhead().clamp(it.start, last));
        Some((it.effects.iter().find(|e| e.effect == EQ)?.clone(), at))
    });
    found.or_else(|| Some((kalantra_project::find_effect(EQ)?.instance(), kalantra_time::Tick::ZERO)))
}

/// Move a band. A band that was switched off comes on, so the change is heard.
fn set_band(app: &mut kalantraApp, band: &Band, freq: f64, gain: f64, begin: bool) {
    let (on, f, g) = (format!("{}_on", band.id), format!("{}_freq", band.id), format!("{}_gain", band.id));
    super::set_selected_params(app, EQ, &[(&on, json!(true)), (&f, json!(freq.round())), (&g, json!((gain * 10.0).round() / 10.0))], Some(band.id), begin);
}

/// A band's frequency and gain as numbers.
fn band_values(app: &mut kalantraApp, ui: &mut egui::Ui, band: &Band, mut freq: f64, mut gain: f64) {
    ui.spacing_mut().item_spacing.x = 3.0;
    let name = ui.label(RichText::new(band.name).size(10.0).strong().color(band.color));
    let speed = freq * 0.01;
    let f = ui.add(egui::DragValue::new(&mut freq).range(EQ_MIN_HZ..=EQ_MAX_HZ).speed(speed).max_decimals(0).suffix(" Hz")).labelled_by(name.id);
    let g = ui.add(egui::DragValue::new(&mut gain).range(-EQ_RANGE..=EQ_RANGE).speed(0.1).max_decimals(1).suffix(" dB")).labelled_by(name.id);
    super::key(&format!("kalantra.audio.eq.{}.freq", band.id), &f, "Frequency");
    super::key(&format!("kalantra.audio.eq.{}.gain", band.id), &g, "Gain");
    if f.changed() || g.changed() {
        set_band(app, band, freq, gain, f.drag_started() || g.drag_started());
    }
    ui.add_space(6.0);
}

fn show_eq(app: &mut kalantraApp, ui: &mut egui::Ui) {
    studio_card(ui, "Parametric EQ Graph · 20Hz - 20kHz Interactive", |ui| {
        let Some((eq, at)) = selected_eq(app) else { return };
        let value = |band: &Band, param: &str| eq.f64_at(&format!("{}_{param}", band.id), at);
        let gh = (ui.available_height() - 124.0).max(96.0);
        let (gr, gresp) = ui.allocate_exact_size(Vec2::new(ui.available_width(), gh), Sense::click_and_drag());
        super::key("kalantra.audio.eq", &gresp, "Parametric EQ");
        let plot = Rect::from_min_max(gr.min + Vec2::new(8.0, 6.0), gr.max - Vec2::new(8.0, 16.0));
        let x_of = |hz: f64| plot.left() + freq_to_u(hz) as f32 * plot.width();
        let y_of = |db: f64| plot.center().y - (db.clamp(-EQ_RANGE, EQ_RANGE) / EQ_RANGE) as f32 * plot.height() * 0.5;
        let nodes: Vec<Pos2> = BANDS.iter().map(|b| Pos2::new(x_of(value(b, "freq")), y_of(value(b, "gain")))).collect();

        // The band under the pointer when the button goes down stays the one that moves, also when
        // the drag passes another band.
        let latch = egui::Id::unique("kalantra.audio.eq_band");
        let nearest = |to: Pos2| nodes.iter().enumerate().min_by(|a, b| a.1.distance(to).total_cmp(&b.1.distance(to))).map(|(i, _)| i);
        let begin = gresp.drag_started() || gresp.clicked();
        if begin && let Some(i) = ui.input(|i| i.pointer.press_origin()).or(gresp.interact_pointer_pos()).and_then(nearest) {
            ui.data_mut(|d| d.insert_temp(latch, i));
        }
        if (gresp.dragged() || gresp.clicked())
            && let Some(pos) = gresp.interact_pointer_pos()
            && let Some(band) = ui.data(|d| d.get_temp::<usize>(latch)).and_then(|i| BANDS.get(i))
        {
            let gain = f64::from((plot.center().y - pos.y) / (plot.height() * 0.5)).clamp(-1.0, 1.0) * EQ_RANGE;
            set_band(app, band, u_to_freq(f64::from((pos.x - plot.left()) / plot.width())), gain, begin);
        }

        let p = ui.painter();
        p.rect_filled(gr, CornerRadius::same(4), pal::OBSIDIAN_BG);
        p.rect_stroke(gr, CornerRadius::same(4), Stroke::new(1.0, pal::BORDER_ROYAL), egui::StrokeKind::Inside);
        let small = egui::FontId::proportional(9.0);
        for (hz, label) in [(50.0, "50"), (100.0, "100"), (200.0, "200"), (500.0, "500"), (1000.0, "1k"), (2000.0, "2k"), (5000.0, "5k"), (10_000.0, "10k")] {
            let x = x_of(hz);
            p.line_segment([Pos2::new(x, plot.top()), Pos2::new(x, plot.bottom())], Stroke::new(0.5, Color32::from_rgb(30, 35, 46)));
            p.text(Pos2::new(x, gr.bottom() - 2.0), egui::Align2::CENTER_BOTTOM, label, small.clone(), Color32::from_rgb(140, 150, 170));
        }
        for db in [-12.0, 0.0, 12.0] {
            let y = y_of(db);
            p.line_segment(
                [Pos2::new(plot.left(), y), Pos2::new(plot.right(), y)],
                Stroke::new(if db == 0.0 { 0.8 } else { 0.5 }, Color32::from_rgb(52, 60, 74)),
            );
            p.text(
                Pos2::new(plot.left() + 2.0, y),
                egui::Align2::LEFT_BOTTOM,
                if db == 0.0 { "0".to_owned() } else { format!("{db:+.0}") },
                small.clone(),
                Color32::from_rgb(140, 150, 170),
            );
        }
        // what the EQ does to the sound: the response of the same filters playback and export run
        if let Some(dsp) = kalantra_render::audio_fx::configured(&eq, at, 48_000) {
            let steps = 160;
            let curve: Vec<Pos2> = (0..=steps)
                .filter_map(|i| {
                    let hz = u_to_freq(f64::from(i) / f64::from(steps));
                    Some(Pos2::new(x_of(hz), y_of(dsp.response_db(hz)?)))
                })
                .collect();
            p.add(egui::Shape::line(curve, Stroke::new(1.8, pal::GOLD_BRIGHT)));
        }
        for (band, node) in BANDS.iter().zip(&nodes) {
            let on = value(band, "on") >= 0.5;
            p.circle_filled(*node, 7.5, if on { band.color } else { Color32::from_rgb(70, 78, 92) });
            p.text(*node, egui::Align2::CENTER_CENTER, &band.name[..1], small.clone(), Color32::BLACK);
        }

        let per_row = ((ui.available_width() / 155.0) as usize).clamp(1, BANDS.len());
        for row in BANDS.chunks(per_row) {
            ui.horizontal(|ui| {
                for band in row {
                    band_values(app, ui, band, value(band, "freq"), value(band, "gain"));
                }
            });
        }
        ui.horizontal(|ui| {
            let reset = ui.small_button("Reset EQ");
            super::key("kalantra.audio.eq.reset", &reset, "Reset EQ");
            if reset.clicked()
                && let Some(flat) = kalantra_project::find_effect(EQ).map(kalantra_project::EffectDef::instance)
            {
                let zero = kalantra_time::Tick::ZERO;
                let ids: Vec<_> = BANDS.iter().flat_map(|b| ["freq", "gain"].map(|k| format!("{}_{k}", b.id))).collect();
                let params: Vec<_> = ids.iter().map(|id| (id.as_str(), json!(flat.f64_at(id, zero)))).collect();
                super::set_selected_params(app, EQ, &params, None, false);
            }
        });
    });
}

pub fn show_full(app: &mut kalantraApp, ui: &mut egui::Ui, rect: Rect) {
    let top_h = 88.0;
    let upper_h = ((rect.height() - top_h) * 0.50).clamp(240.0, 380.0);

    let top_rect = Rect::from_min_size(rect.min, Vec2::new(rect.width(), top_h));
    let upper_rect = Rect::from_min_size(Pos2::new(rect.left(), top_rect.bottom()), Vec2::new(rect.width(), upper_h));
    let bot_rect = Rect::from_min_max(Pos2::new(rect.left(), upper_rect.bottom()), rect.max);

    // 1. Top Bar: Mode Tabs + Quick DSP Pills
    ui.painter().rect_filled(top_rect, CornerRadius::ZERO, pal::CHROME_BLACK);
    ui.painter()
        .line_segment([Pos2::new(top_rect.left(), top_rect.bottom()), Pos2::new(top_rect.right(), top_rect.bottom())], Stroke::new(1.0, pal::BORDER_ROYAL));
    let mut top_ui = ui.new_child(egui::UiBuilder::new().max_rect(top_rect.shrink2(Vec2::new(10.0, 4.0))));
    top_ui.vertical(|ui| {
        ui.horizontal_wrapped(|ui| {
            ui.label(RichText::new("08 · AUDIO POST & FAIRLIGHT").strong().size(12.0).color(pal::GOLD_BRIGHT));
            ui.separator();
            for (id, label) in [("eq", "Parametric EQ Graph"), ("dynamics", "Dynamics & Stems"), ("meters", "Loudness & ADR")] {
                let active = app.ui.kalantra.audio_graph_tab == id;
                let btn = egui::Button::new(RichText::new(label).size(11.0).strong().color(if active { pal::OBSIDIAN_BG } else { Color32::WHITE }))
                    .fill(if active { pal::GOLD } else { Color32::from_rgb(26, 30, 40) })
                    .corner_radius(CornerRadius::same(4));
                if ui.add(btn).clicked() {
                    app.ui.kalantra.audio_graph_tab = id.into();
                }
            }
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                if gold_button(ui, "Track Mixer").clicked() {
                    app.show_panel(crate::dock::PanelKind::AudioTrackMixer);
                }
                if ui.button("Essential Sound").clicked() {
                    app.show_panel(crate::dock::PanelKind::EssentialSound);
                }
                if ui.button("Meters").clicked() {
                    app.show_panel(crate::dock::PanelKind::AudioMeters);
                }
            });
        });
        ui.add_space(3.0);
        ui.horizontal_wrapped(|ui| {
            if royal_button(ui, "+ Parametric EQ").clicked() {
                apply_audio_fx(app, "parametric_eq");
            }
            if ui.button("+ Compressor / Dynamics").clicked() {
                apply_audio_fx(app, "dynamics");
            }
            if ui.button("+ Hard Limiter (-1 dBTP)").clicked() {
                apply_audio_fx(app, "hard_limiter");
            }
            if ui.button("+ Adaptive DeNoise").clicked() {
                apply_audio_fx(app, "adaptive_noise_reduction");
            }
            if ui.button("+ Studio Reverb").clicked() {
                apply_audio_fx(app, "studio_reverb");
            }
            if ui.button("+ Voice Isolation").on_hover_text("Apply dialogue isolation & de-reverb cleanup").clicked() {
                apply_audio_fx(app, "dereverb");
                apply_audio_fx(app, "deesser");
                app.ui.status = "Applied Voice Isolation chain (DeReverb + DeEsser)".into();
            }
            if ui.button("Auto-Duck (-12dB)").on_hover_text("Open Essential Sound for music ducking keyframes").clicked() {
                app.show_panel(crate::dock::PanelKind::EssentialSound);
                app.ui.status = "Essential Sound ready for Music Auto-Ducking".into();
            }
            ui.separator();
            if ui.button("Clip Gain (G)").clicked() {
                let _ = super::ensure_clip_ready(app);
                let ctx = ui.ctx().clone();
                let _ = crate::menus::invoke(app, &ctx, "clip.audioGain", json!({}));
            }
            let rec = app.session.voiceover.recording();
            if royal_button(ui, if rec { "■ Stop ADR / Voice" } else { "● Record ADR / Voice" }).clicked() {
                let _ = crate::panels::voiceover::toggle(app, None);
            }
            if gold_button(ui, "Measure LUFS / True Peak").clicked() {
                match app.session.execute("kalantra.qc.run", json!({})) {
                    Ok(r) => {
                        let lufs = r.get("integratedLufs").and_then(serde_json::Value::as_f64).unwrap_or(-24.0);
                        let peak = r.get("truePeakDb").and_then(serde_json::Value::as_f64).unwrap_or(-6.0);
                        app.ui.status = format!("Audio Mix: {lufs:.1} LUFS · True Peak {peak:.1} dBTP");
                    }
                    Err(e) => app.ui.status = e.to_string(),
                }
            }
        });
    });

    // 2. Upper 3-Column Row: Parametric EQ Graph | Program Monitor | Audio Track Mixer
    let left_w = (upper_rect.width() * 0.36).clamp(270.0, 480.0);
    let right_w = (upper_rect.width() * 0.33).clamp(260.0, 440.0);
    let eq_r = Rect::from_min_size(upper_rect.min, Vec2::new(left_w, upper_rect.height()));
    let prg_r =
        Rect::from_min_size(Pos2::new(eq_r.right(), upper_rect.top()), Vec2::new((upper_rect.width() - left_w - right_w).max(200.0), upper_rect.height()));
    let mix_r = Rect::from_min_max(Pos2::new(prg_r.right(), upper_rect.top()), upper_rect.max);

    fn ensure_and_set_audio_param(app: &mut kalantraApp, eff: &str, param: &str, val: f64, merge: bool) {
        super::set_selected_params(app, eff, &[(param, json!(val))], merge.then_some(param), false);
    }

    fn read_audio_param(app: &kalantraApp, eff: &str, param: &str, default: f64) -> f64 {
        super::selected_float(app, eff, param, default)
    }

    fn show_dynamics_tab(app: &mut kalantraApp, ui: &mut egui::Ui) {
        studio_card(ui, "Dynamics, Limiter & DeNoise Rack", |ui| {
            let mut thresh = read_audio_param(app, "dynamics", "threshold", -18.0);
            let mut ratio = read_audio_param(app, "dynamics", "ratio", 3.0);
            let mut max_ceil = read_audio_param(app, "hard_limiter", "max", -1.0);
            let mut reverb_wet = read_audio_param(app, "studio_reverb", "wet", 20.0);
            if ui.add(egui::Slider::new(&mut thresh, -60.0..=0.0).text("Comp Threshold (dB)")).changed() {
                ensure_and_set_audio_param(app, "dynamics", "threshold", thresh, true);
            }
            if ui.add(egui::Slider::new(&mut ratio, 1.0..=20.0).text("Comp Ratio (:1)")).changed() {
                ensure_and_set_audio_param(app, "dynamics", "ratio", ratio, true);
            }
            if ui.add(egui::Slider::new(&mut max_ceil, -24.0..=0.0).text("Limiter Max (dB)")).changed() {
                ensure_and_set_audio_param(app, "hard_limiter", "max", max_ceil, true);
            }
            if ui.add(egui::Slider::new(&mut reverb_wet, 0.0..=100.0).text("Studio Reverb Wet (%)")).changed() {
                ensure_and_set_audio_param(app, "studio_reverb", "wet", reverb_wet, true);
            }
            ui.horizontal_wrapped(|ui| {
                if royal_button(ui, "Broadcast Speech Chain").clicked() {
                    ensure_and_set_audio_param(app, "dynamics", "threshold", -18.0, false);
                    ensure_and_set_audio_param(app, "dynamics", "ratio", 4.0, true);
                    ensure_and_set_audio_param(app, "hard_limiter", "max", -1.0, false);
                    app.ui.status = "Applied Broadcast Dynamics & -1 dBTP Limiter".into();
                }
            });
        });
        super::page_ecosystem::show_immersive_audio(app, ui);
    }

    fn show_meters_tab(app: &mut kalantraApp, ui: &mut egui::Ui) {
        studio_card(ui, "Loudness QC & ADR Recording", |ui| {
            if let Some(qc) = app.session.project.studio.qc_reports.last() {
                ui.label(
                    RichText::new(format!("Level (first half second, approximate): {:.1} LUFS · Peak: {:.1} dBTP", qc.integrated_lufs, qc.true_peak_db))
                        .strong()
                        .color(pal::GOLD_BRIGHT),
                );
                ui.label(
                    RichText::new(format!("{} · {} issue(s)", if qc.passed { "Passed" } else { "Needs attention" }, qc.issues.len()))
                        .size(10.5)
                        .color(Color32::LIGHT_GRAY),
                );
            } else {
                ui.label(RichText::new("No loudness QC report yet — click Measure LUFS below.").size(10.5).color(Color32::GRAY));
            }
            ui.add_space(6.0);
            ui.horizontal_wrapped(|ui| {
                if gold_button(ui, "Run LUFS & Peak Audit").clicked() {
                    let _ = app.session.execute("kalantra.qc.run", json!({}));
                }
                let rec = app.session.voiceover.recording();
                if royal_button(ui, if rec { "■ Stop ADR Capture" } else { "● Record ADR" }).clicked() {
                    let _ = crate::panels::voiceover::toggle(app, None);
                }
            });
        });
    }

    // 2a. Left: Scrollable tab-switched Audio Suite (zero clipping of Immersive 3D Panning)
    let mut eq_ui = ui.new_child(egui::UiBuilder::new().max_rect(eq_r.shrink(4.0)));
    eq_ui.set_clip_rect(eq_r.shrink(2.0));
    egui::ScrollArea::vertical().id_salt("kalantra.audio.left").show(&mut eq_ui, |ui| match app.ui.kalantra.audio_graph_tab.as_str() {
        "dynamics" => show_dynamics_tab(app, ui),
        "meters" => show_meters_tab(app, ui),
        _ => show_eq(app, ui),
    });

    // 2b. Center: Program Monitor
    crate::panels::monitor::show(app, ui, prg_r, crate::panels::monitor::Which::Program);

    // 2c. Right: Interactive Audio Track Mixer (Fader Sliders, Pan, M/S)
    let mut mx_ui = ui.new_child(egui::UiBuilder::new().max_rect(mix_r.shrink(4.0)));
    studio_card(&mut mx_ui, "Audio Track Mixer (Live Channels)", |ui| {
        let track_count = app.session.active_sequence().map_or(0, |q| q.audio_tracks.len());
        ui.columns(4, |cols| {
            for (ci, name) in ["Ch 1: Dialog", "Ch 2: Music", "Ch 3: SFX", "Master Bus"].into_iter().enumerate() {
                cols[ci].vertical_centered(|ui| {
                    ui.label(RichText::new(name).strong().size(10.0).color(pal::GOLD_BRIGHT));
                    let is_master = ci == 3;
                    let strip_id = if is_master { "Mix".to_string() } else { format!("A{}", ci + 1) };
                    let has_track = is_master || ci < track_count;
                    let (muted, soloed, mut db, mut pan) = if is_master {
                        let d = app.session.active_sequence().map_or(0.0, |q| q.master_volume_db);
                        (false, false, d, 0.0)
                    } else {
                        let t = app.session.active_sequence().and_then(|q| q.audio_tracks.get(ci));
                        (t.is_some_and(|x| x.muted), t.is_some_and(|x| x.solo), t.map_or(0.0, |x| x.volume_db), t.map_or(0.0, |x| x.pan))
                    };
                    ui.horizontal(|ui| {
                        if !is_master && ui.small_button(if muted { "M●" } else { "M" }).clicked() && has_track {
                            let _ = app.session.execute("mixer.setStrip", json!({"strip": strip_id, "muted": !muted}));
                        }
                        if !is_master && ui.small_button(if soloed { "S●" } else { "S" }).clicked() && has_track {
                            let _ = app.session.execute("mixer.setStrip", json!({"strip": strip_id, "solo": !soloed}));
                        }
                    });
                    if !is_master && ui.add(egui::DragValue::new(&mut pan).range(-100.0..=100.0).speed(1.0).prefix("Pan ")).changed() && has_track {
                        let _ = app.session.execute("mixer.setStrip", json!({"strip": strip_id, "pan": pan}));
                    }
                    let fader_h = (ui.available_height() - 28.0).clamp(44.0, 110.0);
                    ui.spacing_mut().slider_width = fader_h;
                    let sl = ui.add_enabled(has_track, egui::Slider::new(&mut db, -48.0..=6.0).vertical().show_value(false));
                    if (sl.drag_stopped() || (sl.changed() && !sl.dragged())) && has_track {
                        let _ = app.session.execute("mixer.setStrip", json!({"strip": strip_id, "volumeDb": db}));
                    }
                    ui.label(RichText::new(format!("{db:.1} dB")).size(9.5).color(if muted { Color32::GRAY } else { Color32::LIGHT_GRAY }));
                });
            }
        });
    });

    // 3. Bottom Dock (Project Bin + Timeline + Loudness Meters)
    app.dock_area(ui, bot_rect);
}
