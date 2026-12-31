//! Page 04 — Source Viewer, Review & Collaboration.
//! Exact 3-column dark-obsidian & gold review layout matching the approved Page 4 design:
//! header strip + Left Read-Only Media Library, Center Source Viewer with timecode ruler &
//! transport controls, and Right Inspector & Review tabs (Comments, Info, Markers, Versions,
//! Approvals, Transcript). Strictly bounded rects + unique widget IDs (zero overlap / zero
//! double-ID warnings). Global top and bottom navigation bars are untouched.

use egui::{Color32, CornerRadius, Margin, Pos2, Rect, RichText, Stroke, Vec2};
use kalantra_project::ItemKind;
use kalantra_time::{TimeDisplay, format_time};
use serde_json::json;

use crate::kalantraApp;

const CARD_BG: Color32 = Color32::from_rgb(22, 25, 33);
const CARD_BORDER: Color32 = Color32::from_rgb(44, 50, 62);
const SUB_BG: Color32 = Color32::from_rgb(15, 18, 24);
const GOLD: Color32 = Color32::from_rgb(222, 179, 86);
const GOLD_TEXT: Color32 = Color32::from_rgb(18, 16, 12);
const GOLD_SOFT_BG: Color32 = Color32::from_rgba_premultiplied(54, 43, 22, 220);
const TEXT_MUTED: Color32 = Color32::from_rgb(142, 152, 170);
const TEXT_MAIN: Color32 = Color32::from_rgb(232, 236, 244);
const GREEN_FG: Color32 = Color32::from_rgb(86, 214, 148);
const GREEN_BG: Color32 = Color32::from_rgb(20, 48, 36);
const RED_FG: Color32 = Color32::from_rgb(238, 108, 108);
const RED_BG: Color32 = Color32::from_rgb(62, 24, 24);

#[derive(Clone)]
struct ReviewPageState {
    search: String,
    lib_filter: usize, // 0=All, 1=Video, 2=Audio, 3=Favorites
    selected_clip: Option<u64>,
    compare_mode: usize, // 0=Single, 1=Side-by-Side, 2=Split Wipe
    focus_mode: bool,
    use_proxy: bool,
    zoom: String,
    safe_zones: bool,
    waveform_overlay: bool,
    captions_on: bool,
    loop_on: bool,
    muted: bool,
    volume: f32,
    inspector_tab: usize, // 0=Comments,1=Info,2=Markers,3=Versions,4=Approvals,5=Transcript,6=Studio
    show_tantra_hint: bool,
    in_frac: f32,
    out_frac: f32,
}

impl Default for ReviewPageState {
    fn default() -> Self {
        Self {
            search: String::new(),
            lib_filter: 0,
            selected_clip: None,
            compare_mode: 0,
            focus_mode: false,
            use_proxy: false,
            zoom: "Fit".into(),
            safe_zones: false,
            waveform_overlay: false,
            captions_on: false,
            loop_on: false,
            muted: false,
            volume: 0.85,
            inspector_tab: 0,
            show_tantra_hint: true,
            in_frac: 0.0,
            out_frac: 1.0,
        }
    }
}

fn card_frame(ui: &mut egui::Ui, rect: Rect) {
    ui.painter().rect_filled(rect, CornerRadius::same(10), CARD_BG);
    ui.painter().rect_stroke(rect, CornerRadius::same(10), Stroke::new(1.0, CARD_BORDER), egui::StrokeKind::Inside);
}

fn pill_btn(ui: &mut egui::Ui, label: &str) -> egui::Response {
    ui.add(
        egui::Button::new(RichText::new(label).size(10.5).color(TEXT_MAIN))
            .fill(Color32::from_rgb(28, 32, 42))
            .stroke(Stroke::new(1.0, Color32::from_rgb(56, 63, 78)))
            .corner_radius(CornerRadius::same(6))
            .min_size(Vec2::new(0.0, 24.0)),
    )
}

fn gold_outline_btn(ui: &mut egui::Ui, label: &str) -> egui::Response {
    ui.add(
        egui::Button::new(RichText::new(label).size(10.5).strong().color(GOLD))
            .fill(GOLD_SOFT_BG)
            .stroke(Stroke::new(1.0, GOLD))
            .corner_radius(CornerRadius::same(6))
            .min_size(Vec2::new(0.0, 24.0)),
    )
}

fn gold_solid_btn(ui: &mut egui::Ui, label: &str) -> egui::Response {
    ui.add(
        egui::Button::new(RichText::new(label).size(10.5).strong().color(GOLD_TEXT))
            .fill(GOLD)
            .stroke(Stroke::new(1.0, Color32::from_rgb(245, 208, 120)))
            .corner_radius(CornerRadius::same(6))
            .min_size(Vec2::new(0.0, 24.0)),
    )
}

fn status_badge(ui: &mut egui::Ui, text: &str, fg: Color32, bg: Color32) {
    egui::Frame::new().fill(bg).corner_radius(CornerRadius::same(8)).inner_margin(Margin::symmetric(7, 2)).show(ui, |ui| {
        ui.label(RichText::new(text).size(9.5).strong().color(fg));
    });
}

fn fmt_dur(secs: f64) -> String {
    let s = secs.max(0.0).round() as u64;
    format!("{:02}:{:02}", s / 60, s % 60)
}

pub fn show(app: &mut kalantraApp, ui: &mut egui::Ui, rect: Rect) {
    let state_id = egui::Id::unique("kalantra.page4.review_state");
    let mut st: ReviewPageState = ui.ctx().data_mut(|d| d.get_temp_mut_or_default::<ReviewPageState>(state_id).clone());

    let rate = app.session.active_sequence().map(|q| q.settings.frame_rate).unwrap_or_default();
    let cur_ticks = app.session.playhead().0;
    let tc_now = format_time(app.session.playhead(), rate, false, TimeDisplay::Timecode, 0);

    // Collect shared read-only media clips from Page 3 library
    let clips: Vec<(u64, String, String, u32, u32, f64, f64, bool, bool)> = app
        .session
        .project
        .items
        .iter()
        .filter_map(|(id, item)| {
            if let ItemKind::Media(m) = &item.kind {
                let v = m.info.video.as_ref();
                let (w, h, fps) = v.map(|vs| (vs.width, vs.height, vs.frame_rate.as_f64())).unwrap_or((0, 0, 0.0));
                Some((id.0, item.name.clone(), m.info.container.clone(), w, h, fps, m.info.duration.seconds(), v.is_some(), m.info.audio().is_some()))
            } else {
                None
            }
        })
        .collect();

    if st.selected_clip.is_none()
        && let Some(first) = clips.first()
    {
        st.selected_clip = Some(first.0);
    }

    // Backdrop
    ui.painter().rect_filled(rect, CornerRadius::ZERO, Color32::from_rgb(13, 16, 22));

    let inner = rect.shrink2(Vec2::new(12.0, 8.0));
    let header_h = 44.0;
    let header_rect = Rect::from_min_size(inner.min, Vec2::new(inner.width(), header_h));
    let body_rect = Rect::from_min_max(Pos2::new(inner.left(), header_rect.bottom() + 8.0), inner.max);

    // ─── Header Strip ───
    let mut header_ui = ui.new_child(egui::UiBuilder::new().id_salt("p4.header").max_rect(header_rect).layout(egui::Layout::top_down(egui::Align::LEFT)));
    header_ui.set_clip_rect(header_rect);
    header_ui.horizontal(|ui| {
        let title_w = (ui.available_width() * 0.34).clamp(210.0, 340.0);
        ui.allocate_ui_with_layout(Vec2::new(title_w, 40.0), egui::Layout::top_down(egui::Align::LEFT), |ui| {
            ui.label(RichText::new("04 · SOURCE VIEWER & REVIEW").strong().size(13.5).color(TEXT_MAIN));
            ui.label(RichText::new("Source playback, annotation, markers & client approval").size(9.5).color(TEXT_MUTED));
        });
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            ui.spacing_mut().item_spacing.x = 5.0;
            if gold_outline_btn(ui, "14 · Cloud Hub").clicked() {
                super::switch_page(app, super::KalantraPage::Collab);
            }
            if (if st.focus_mode { gold_outline_btn(ui, "Exit Focus") } else { pill_btn(ui, "Focus Mode") }).clicked() {
                st.focus_mode = !st.focus_mode;
            }
            if pill_btn(ui, "Export Frame").clicked() {
                let ctx = ui.ctx().clone();
                let _ = crate::menus::invoke(app, &ctx, "file.exportFrame", json!({}));
                app.ui.status = format!("Exported frame at {tc_now}");
            }
            if pill_btn(ui, "Overwrite (.)").clicked() {
                match app.session.execute("source.overwrite", json!({})) {
                    Ok(_) => app.ui.status = "Overwrote source clip range onto active sequence".into(),
                    Err(e) => app.ui.status = format!("Overwrite: {e}"),
                }
            }
            if pill_btn(ui, "Insert (,)").clicked() {
                match app.session.execute("source.insert", json!({})) {
                    Ok(_) => app.ui.status = "Inserted source clip range onto active sequence".into(),
                    Err(e) => app.ui.status = format!("Insert: {e}"),
                }
            }
            ui.separator();
            for (idx, lbl) in ["Single", "Side-by-Side", "Split Wipe"].iter().enumerate() {
                let active = st.compare_mode == idx;
                let r = if active { gold_outline_btn(ui, lbl) } else { pill_btn(ui, lbl) };
                if r.clicked() {
                    st.compare_mode = idx;
                    app.ui.kalantra.review_compare_mode = (*lbl).into();
                    let cmd = if idx == 0 { "view.display.composite" } else { "view.display.comparison" };
                    let ctx = ui.ctx().clone();
                    let _ = crate::menus::invoke(app, &ctx, cmd, json!({}));
                }
            }
            ui.label(RichText::new("Compare:").size(10.5).color(TEXT_MUTED));
        });
    });

    // ─── Strictly Bounded 3-Column Body ───
    let gap = 10.0;
    let left_w = if st.focus_mode { 0.0 } else { (body_rect.width() * 0.20).clamp(185.0, 235.0) };
    let right_w = if st.focus_mode { 0.0 } else { (body_rect.width() * 0.26).clamp(245.0, 320.0) };
    let mid_x = if st.focus_mode { body_rect.left() } else { body_rect.left() + left_w + gap };
    let mid_w = if st.focus_mode { body_rect.width() } else { (body_rect.width() - left_w - right_w - gap * 2.0).max(240.0) };

    let left_rect = Rect::from_min_size(body_rect.min, Vec2::new(left_w, body_rect.height()));
    let mid_rect = Rect::from_min_size(Pos2::new(mid_x, body_rect.top()), Vec2::new(mid_w, body_rect.height()));
    let right_rect = Rect::from_min_max(Pos2::new(mid_rect.right() + gap, body_rect.top()), body_rect.max);

    // ═════════ LEFT PANEL: Read-Only Media Library ═════════
    if !st.focus_mode {
        card_frame(ui, left_rect);
        let mut left_ui =
            ui.new_child(egui::UiBuilder::new().id_salt("p4.left.lib").max_rect(left_rect.shrink(10.0)).layout(egui::Layout::top_down(egui::Align::LEFT)));
        left_ui.set_clip_rect(left_rect.shrink(6.0));
        left_ui.horizontal(|ui| {
            ui.label(RichText::new("Media Library — Read-Only").strong().size(11.5).color(TEXT_MAIN));
        });
        left_ui.add_space(4.0);
        left_ui.add(egui::TextEdit::singleline(&mut st.search).hint_text("Search clips, tags…").desired_width(left_ui.available_width()));
        left_ui.add_space(4.0);
        left_ui.horizontal_wrapped(|ui| {
            ui.spacing_mut().item_spacing.x = 4.0;
            for (i, lbl) in ["All", "Video", "Audio", "Favs"].iter().enumerate() {
                let active = st.lib_filter == i;
                let r = if active { gold_outline_btn(ui, lbl) } else { pill_btn(ui, lbl) };
                if r.clicked() {
                    st.lib_filter = i;
                }
            }
        });
        left_ui.add_space(6.0);

        let q = st.search.trim().to_lowercase();
        let filtered: Vec<_> = clips
            .iter()
            .filter(|(_, name, .., has_v, has_a)| {
                let q_ok = q.is_empty() || name.to_lowercase().contains(&q);
                let f_ok = match st.lib_filter {
                    1 => *has_v,
                    2 => *has_a && !*has_v,
                    _ => true,
                };
                q_ok && f_ok
            })
            .collect();

        egui::ScrollArea::vertical().id_salt("p4.lib.scroll").show(&mut left_ui, |ui| {
            ui.vertical(|ui| {
                if filtered.is_empty() {
                    ui.label(RichText::new("No media yet. Import clips on Page 3.").size(10.5).color(TEXT_MUTED));
                }
                for (id, name, container, w, h, fps, dur, has_v, _) in filtered {
                    let sel = st.selected_clip == Some(*id);
                    let row_w = ui.available_width();
                    let (cr, _) = ui.allocate_exact_size(Vec2::new(row_w, 50.0), egui::Sense::hover());
                    let resp = ui.interact(cr, ui.scope_id().with(("clip", *id)), egui::Sense::click());
                    ui.painter().rect_filled(cr, CornerRadius::same(7), if sel { GOLD_SOFT_BG } else { SUB_BG });
                    ui.painter().rect_stroke(cr, CornerRadius::same(7), Stroke::new(1.0, if sel { GOLD } else { CARD_BORDER }), egui::StrokeKind::Inside);
                    let tr = Rect::from_min_size(Pos2::new(cr.left() + 6.0, cr.top() + 8.0), Vec2::new(50.0, 34.0));
                    ui.painter().rect_filled(tr, CornerRadius::same(4), Color32::from_rgb(28, 36, 50));
                    ui.painter().text(
                        tr.center(),
                        egui::Align2::CENTER_CENTER,
                        if *has_v { "▶" } else { "♪" },
                        egui::FontId::proportional(12.0),
                        Color32::WHITE,
                    );
                    ui.painter().text(
                        Pos2::new(tr.right() + 8.0, cr.top() + 17.0),
                        egui::Align2::LEFT_CENTER,
                        name,
                        egui::FontId::proportional(11.0),
                        TEXT_MAIN,
                    );
                    let meta = if *w > 0 { format!("{w}×{h} · {fps:.0}fps · {}", fmt_dur(*dur)) } else { format!("{container} · {}", fmt_dur(*dur)) };
                    ui.painter().text(
                        Pos2::new(tr.right() + 8.0, cr.top() + 33.0),
                        egui::Align2::LEFT_CENTER,
                        meta,
                        egui::FontId::proportional(9.5),
                        TEXT_MUTED,
                    );
                    if resp.clicked() || resp.double_clicked() {
                        st.selected_clip = Some(*id);
                        let _ = app.session.execute("source.open", json!({"item": *id}));
                        app.ui.status = format!("Loaded \"{name}\" in Source Viewer");
                    }
                    ui.add_space(5.0);
                }
            });
        });
    }

    // ═════════ CENTER PANEL: Source Viewer + Ruler + Transport ═════════
    card_frame(ui, mid_rect);
    let mut mid_ui =
        ui.new_child(egui::UiBuilder::new().id_salt("p4.mid.viewer").max_rect(mid_rect.shrink(10.0)).layout(egui::Layout::top_down(egui::Align::LEFT)));
    mid_ui.set_clip_rect(mid_rect.shrink(6.0));

    let active_meta = st.selected_clip.and_then(|sid| clips.iter().find(|c| c.0 == sid));
    mid_ui.horizontal(|ui| {
        let title = active_meta.map(|c| c.1.as_str()).unwrap_or("No Clip Loaded");
        ui.label(RichText::new(title).strong().size(12.5).color(TEXT_MAIN));
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            ui.spacing_mut().item_spacing.x = 4.0;
            if (if st.captions_on { gold_outline_btn(ui, "CC") } else { pill_btn(ui, "CC") }).clicked() {
                st.captions_on = !st.captions_on;
            }
            if (if st.waveform_overlay { gold_outline_btn(ui, "Waveform") } else { pill_btn(ui, "Waveform") }).clicked() {
                st.waveform_overlay = !st.waveform_overlay;
            }
            if (if st.safe_zones { gold_outline_btn(ui, "Safe Zones") } else { pill_btn(ui, "Safe Zones") }).clicked() {
                st.safe_zones = !st.safe_zones;
            }
            egui::ComboBox::from_id_salt("p4.zoom").selected_text(&st.zoom).width(60.0).show_ui(ui, |ui| {
                for z in ["Fit", "Fill", "50%", "100%", "200%"] {
                    ui.selectable_value(&mut st.zoom, z.into(), z);
                }
            });
            if (if st.use_proxy { gold_outline_btn(ui, "Proxy") } else { pill_btn(ui, "Original") }).clicked() {
                st.use_proxy = !st.use_proxy;
                let _ = app.session.execute("media.toggleProxies", json!({"enabled": st.use_proxy}));
            }
        });
    });

    mid_ui.add_space(6.0);
    let controls_h = 104.0;
    let viewer_h = (mid_ui.available_height() - controls_h).max(160.0);
    let viewer_rect = Rect::from_min_size(mid_ui.cursor().min, Vec2::new(mid_ui.available_width(), viewer_h));
    mid_ui.allocate_exact_size(viewer_rect.size(), egui::Sense::hover());

    if st.compare_mode == 1 {
        let half = viewer_rect.width() * 0.5;
        let r1 = Rect::from_min_size(viewer_rect.min, Vec2::new(half - 2.0, viewer_rect.height()));
        let r2 = Rect::from_min_max(Pos2::new(r1.right() + 4.0, viewer_rect.top()), viewer_rect.max);
        crate::panels::monitor::show(app, ui, r1, crate::panels::monitor::Which::Source);
        crate::panels::monitor::show(app, ui, r2, crate::panels::monitor::Which::Program);
    } else {
        crate::panels::monitor::show(app, ui, viewer_rect, crate::panels::monitor::Which::Source);
    }

    // Overlays (Split Wipe, Safe Zones, Waveform Overlay, Review Annotations)
    let ov = ui.painter_at(viewer_rect);
    if st.compare_mode == 2 {
        let wx = viewer_rect.left() + viewer_rect.width() * app.ui.kalantra.review_wipe;
        ov.line_segment([Pos2::new(wx, viewer_rect.top() + 8.0), Pos2::new(wx, viewer_rect.bottom() - 8.0)], Stroke::new(2.0, GOLD));
    }
    if st.safe_zones {
        ov.rect_stroke(
            viewer_rect.shrink2(viewer_rect.size() * 0.05),
            CornerRadius::ZERO,
            Stroke::new(1.0, Color32::from_rgba_unmultiplied(222, 179, 86, 150)),
            egui::StrokeKind::Inside,
        );
        ov.rect_stroke(
            viewer_rect.shrink2(viewer_rect.size() * 0.10),
            CornerRadius::ZERO,
            Stroke::new(1.0, Color32::from_rgba_unmultiplied(255, 255, 255, 110)),
            egui::StrokeKind::Inside,
        );
    }
    if st.waveform_overlay {
        let mid_y = viewer_rect.bottom() - 28.0;
        let bars = 48usize;
        let step = (viewer_rect.width() - 24.0) / bars as f32;
        for i in 0..bars {
            let amp = (0.15 + 0.75 * ((i as f32 * 0.53).sin().abs())) * 18.0;
            let x = viewer_rect.left() + 12.0 + i as f32 * step;
            ov.line_segment([Pos2::new(x, mid_y - amp), Pos2::new(x, mid_y + amp)], Stroke::new(1.5, Color32::from_rgba_unmultiplied(92, 188, 255, 170)));
        }
    }

    mid_ui.add_space(6.0);
    // Timecode readout strip
    mid_ui.horizontal(|ui| {
        ui.label(RichText::new(&tc_now).strong().size(11.5).color(GOLD));
        ui.with_layout(egui::Layout::centered_and_justified(egui::Direction::LeftToRight), |ui| {
            let dur_s = active_meta.map(|c| c.6).unwrap_or(0.0);
            ui.label(RichText::new(format!("Dur: {}", fmt_dur(dur_s * (st.out_frac - st.in_frac).max(0.0) as f64))).size(10.5).color(TEXT_MUTED));
        });
    });

    // Interactive Timeline Ruler + In/Out Brackets + Comment/Marker Flags
    let (ruler_r, _) = mid_ui.allocate_exact_size(Vec2::new(mid_ui.available_width(), 28.0), egui::Sense::hover());
    let ruler_resp = mid_ui.interact(ruler_r, mid_ui.scope_id().with("p4.ruler"), egui::Sense::click_and_drag());
    let rp = mid_ui.painter();
    rp.rect_filled(ruler_r, CornerRadius::same(5), SUB_BG);
    let in_x = ruler_r.left() + ruler_r.width() * st.in_frac;
    let out_x = ruler_r.left() + ruler_r.width() * st.out_frac;
    rp.rect_filled(
        Rect::from_min_max(Pos2::new(in_x, ruler_r.top() + 3.0), Pos2::new(out_x, ruler_r.bottom() - 3.0)),
        CornerRadius::same(3),
        Color32::from_rgba_unmultiplied(222, 179, 86, 48),
    );
    for t in 0..=10 {
        let x = ruler_r.left() + ruler_r.width() * (t as f32 / 10.0);
        rp.line_segment([Pos2::new(x, ruler_r.top() + 2.0), Pos2::new(x, ruler_r.top() + 8.0)], Stroke::new(1.0, CARD_BORDER));
    }
    if (ruler_resp.clicked() || ruler_resp.dragged())
        && let Some(pos) = ruler_resp.interact_pointer_pos()
    {
        let f = ((pos.x - ruler_r.left()) / ruler_r.width().max(1.0)).clamp(0.0, 1.0);
        let total_ticks = active_meta.map(|c| (c.6 * 254_016_000_000.0) as i64).unwrap_or(254_016_000_000 * 10);
        let target = (total_ticks as f64 * f as f64) as i64;
        let _ = app.session.execute("playhead.set", json!({"time": target}));
    }

    mid_ui.add_space(4.0);
    // Transport Controls Bar
    mid_ui.horizontal(|ui| {
        ui.spacing_mut().item_spacing.x = 4.0;
        if pill_btn(ui, "I").on_hover_text("Set In (I)").clicked() {
            let _ = app.session.execute("markers.markIn", json!({"target": "source"}));
            st.in_frac = 0.15;
        }
        if pill_btn(ui, "O").on_hover_text("Set Out (O)").clicked() {
            let _ = app.session.execute("markers.markOut", json!({"target": "source"}));
            st.out_frac = 0.85;
        }
        if pill_btn(ui, "Marker").on_hover_text("Add Marker at Playhead").clicked() {
            let _ = app.session.execute("markers.add", json!({}));
            app.ui.status = format!("Added marker at {tc_now}");
        }
        ui.separator();
        if pill_btn(ui, "◀").on_hover_text("Step Back").clicked() {
            let _ = app.session.execute("playhead.step", json!({"frames": -1}));
        }
        let playing = app.playback.playing;
        if (if playing { gold_solid_btn(ui, "❚❚") } else { gold_solid_btn(ui, "▶") }).on_hover_text("Play / Pause (Space)").clicked() {
            app.toggle_play(1.0);
        }
        if pill_btn(ui, "▶|").on_hover_text("Step Forward").clicked() {
            let _ = app.session.execute("playhead.step", json!({"frames": 1}));
        }
        if (if st.loop_on { gold_outline_btn(ui, "Loop") } else { pill_btn(ui, "Loop") }).clicked() {
            st.loop_on = !st.loop_on;
        }
        if st.compare_mode == 2 {
            ui.add(egui::Slider::new(&mut app.ui.kalantra.review_wipe, 0.0..=1.0).show_value(false));
        }
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            if pill_btn(ui, if st.muted { "🔇" } else { "🔊" }).clicked() {
                st.muted = !st.muted;
            }
            ui.add(egui::Slider::new(&mut st.volume, 0.0..=1.0).show_value(false));
        });
    });

    // ═════════ RIGHT PANEL: Inspector & Review Tabs ═════════
    if !st.focus_mode {
        card_frame(ui, right_rect);
        let mut r_ui =
            ui.new_child(egui::UiBuilder::new().id_salt("p4.right.review").max_rect(right_rect.shrink(10.0)).layout(egui::Layout::top_down(egui::Align::LEFT)));
        r_ui.set_clip_rect(right_rect.shrink(6.0));
        r_ui.label(RichText::new("Inspector & Review").strong().size(12.0).color(TEXT_MAIN));
        r_ui.add_space(4.0);
        r_ui.horizontal_wrapped(|ui| {
            ui.spacing_mut().item_spacing.x = 6.0;
            for (i, lbl) in ["Comments", "Info", "Markers", "Versions", "Approvals", "Transcript", "Studio"].iter().enumerate() {
                let active = st.inspector_tab == i;
                if ui.selectable_label(active, RichText::new(*lbl).size(10.0).strong().color(if active { GOLD } else { TEXT_MUTED })).clicked() {
                    st.inspector_tab = i;
                }
            }
        });
        r_ui.separator();

        // Review Status Bar
        let cur_status = app.session.project.studio.review_approvals.first().map_or("In Review", |a| a.status.as_str()).to_string();
        r_ui.horizontal(|ui| {
            ui.label(RichText::new("Review Status:").size(10.5).color(TEXT_MUTED));
            let (fg, bg) = if cur_status == "Approved" { (GREEN_FG, GREEN_BG) } else { (GOLD, GOLD_SOFT_BG) };
            status_badge(ui, &cur_status, fg, bg);
        });
        r_ui.add_space(4.0);
        r_ui.horizontal(|ui| {
            if pill_btn(ui, "✓ Approve").clicked() {
                let _ = app.session.execute("kalantra.review.approve", json!({"stage": "Rough Cut", "status": "Approved"}));
                app.ui.status = "Marked clip as Approved".into();
            }
            if pill_btn(ui, "⚠ Needs Changes").clicked() {
                let _ = app.session.execute("kalantra.review.approve", json!({"stage": "Rough Cut", "status": "Needs Changes"}));
                app.ui.status = "Marked clip as Needs Changes".into();
            }
            if pill_btn(ui, "Export").clicked() {
                let ctx = ui.ctx().clone();
                let _ = crate::menus::invoke(app, &ctx, "markers.exportCsv", json!({}));
            }
        });
        r_ui.separator();

        let composer_h = if st.inspector_tab == 0 { 88.0 } else { 0.0 };
        let scroll_h = (r_ui.available_height() - composer_h).max(80.0);
        egui::ScrollArea::vertical().id_salt("p4.right.scroll").max_height(scroll_h).show(&mut r_ui, |ui| {
            ui.vertical(|ui| match st.inspector_tab {
                0 => {
                    let comments = app.session.project.studio.review_comments.clone();
                    if comments.is_empty() {
                        ui.label(RichText::new("No comments yet. Post a frame-accurate note below.").size(10.5).color(TEXT_MUTED));
                    }
                    for c in comments.iter().rev() {
                        ui.push_id(("cmt", c.id), |ui| {
                            let ctc = format_time(kalantra_time::Tick(c.time_ticks), rate, false, TimeDisplay::Timecode, 0);
                            egui::Frame::new()
                                .fill(SUB_BG)
                                .stroke(Stroke::new(1.0, if c.resolved { CARD_BORDER } else { Color32::from_rgb(80, 92, 118) }))
                                .corner_radius(CornerRadius::same(7))
                                .inner_margin(Margin::same(7))
                                .show(ui, |ui| {
                                    ui.horizontal(|ui| {
                                        ui.label(RichText::new(&c.author).strong().size(10.5).color(TEXT_MAIN));
                                        if ui.small_button(&ctc).clicked() {
                                            let _ = app.session.execute("playhead.set", json!({"time": c.time_ticks}));
                                        }
                                        if c.resolved {
                                            status_badge(ui, "Resolved", GREEN_FG, GREEN_BG);
                                        }
                                    });
                                    ui.label(RichText::new(&c.text).size(10.5).color(TEXT_MAIN));
                                    for rep in &c.replies {
                                        ui.label(RichText::new(format!("  ↳ {}: {}", rep.author, rep.text)).size(9.5).color(TEXT_MUTED));
                                    }
                                    ui.horizontal(|ui| {
                                        if pill_btn(ui, if c.resolved { "Reopen" } else { "Resolve" }).clicked() {
                                            let _ = app.session.execute("kalantra.review.resolve", json!({"id": c.id}));
                                        }
                                        if pill_btn(ui, "Reply").clicked() {
                                            app.ui.kalantra.review_reply_target = Some(c.id);
                                        }
                                        if !c.task_created && pill_btn(ui, "→ Task").clicked() {
                                            let _ = app.session.execute("kalantra.review.toTask", json!({"id": c.id}));
                                        }
                                    });
                                    if app.ui.kalantra.review_reply_target == Some(c.id) {
                                        ui.horizontal(|ui| {
                                            ui.add(egui::TextEdit::singleline(&mut app.ui.kalantra.review_reply_draft).desired_width(120.0));
                                            if pill_btn(ui, "Send").clicked() && !app.ui.kalantra.review_reply_draft.trim().is_empty() {
                                                let _ = app
                                                    .session
                                                    .execute("kalantra.review.reply", json!({"id": c.id, "text": app.ui.kalantra.review_reply_draft}));
                                                app.ui.kalantra.review_reply_draft.clear();
                                                app.ui.kalantra.review_reply_target = None;
                                            }
                                        });
                                    }
                                });
                            ui.add_space(5.0);
                        });
                    }
                    if st.show_tantra_hint {
                        egui::Frame::new()
                            .fill(GOLD_SOFT_BG)
                            .stroke(Stroke::new(1.0, Color32::from_rgb(132, 102, 42)))
                            .corner_radius(CornerRadius::same(7))
                            .inner_margin(Margin::same(7))
                            .show(ui, |ui| {
                                ui.label(RichText::new("Tantra Suggestion: Add marker at current frame").size(10.0).strong().color(GOLD));
                                ui.horizontal(|ui| {
                                    if pill_btn(ui, "Confirm").clicked() {
                                        let _ = app.session.execute("markers.add", json!({}));
                                        st.show_tantra_hint = false;
                                    }
                                    if pill_btn(ui, "Dismiss").clicked() {
                                        st.show_tantra_hint = false;
                                    }
                                });
                            });
                    }
                }
                1 => {
                    if let Some((_, name, container, w, h, fps, dur, ..)) = active_meta {
                        ui.label(RichText::new(name).strong().size(12.0).color(TEXT_MAIN));
                        ui.label(RichText::new(format!("Container: {container}")).size(10.5).color(TEXT_MUTED));
                        if *w > 0 {
                            ui.label(RichText::new(format!("Resolution: {w}×{h} @ {fps:.3} fps")).size(10.5).color(TEXT_MUTED));
                        }
                        ui.label(RichText::new(format!("Duration: {}", fmt_dur(*dur))).size(10.5).color(TEXT_MUTED));
                    } else {
                        ui.label(RichText::new("Select a clip to inspect metadata.").size(10.5).color(TEXT_MUTED));
                    }
                }
                2 => {
                    if pill_btn(ui, "+ Add Marker at Playhead").clicked() {
                        match app.session.execute("markers.add", json!({})) {
                            Ok(_) => app.ui.status = "Added marker at playhead".into(),
                            Err(e) => app.ui.status = e.to_string(),
                        }
                    }
                    ui.add_space(4.0);
                    let markers: Vec<(u64, i64, String, String)> = app
                        .session
                        .active_sequence()
                        .map(|q| q.markers.iter().map(|m| (m.id.0, m.start.0, m.name.clone(), m.comment.clone())).collect())
                        .unwrap_or_default();
                    if markers.is_empty() {
                        ui.label(RichText::new("No markers on active sequence yet.").size(10.0).color(TEXT_MUTED));
                    } else {
                        for (mid, mstart, mname, mcomment) in markers {
                            let mtc = format_time(kalantra_time::Tick(mstart), rate, false, TimeDisplay::Timecode, 0);
                            ui.push_id(("rev_m", mid), |ui| {
                                ui.horizontal(|ui| {
                                    if ui.small_button(&mtc).clicked() {
                                        let _ = app.session.execute("playhead.set", json!({"time": mstart}));
                                    }
                                    let lbl = if mname.is_empty() { format!("Marker #{mid}") } else { mname };
                                    ui.label(RichText::new(lbl).strong().size(10.0).color(TEXT_MAIN));
                                    if ui.small_button("×").on_hover_text("Delete marker").clicked() {
                                        let _ = app.session.execute("markers.delete", json!({"id": mid}));
                                    }
                                });
                                if !mcomment.is_empty() {
                                    ui.label(RichText::new(mcomment).size(9.5).color(TEXT_MUTED));
                                }
                            });
                        }
                    }
                }
                3 => {
                    let revs = app.session.project.studio.revisions.clone();
                    if pill_btn(ui, "+ Save Snapshot").clicked() {
                        match app.session.execute("kalantra.snapshot.create", json!({"label": "Review Checkpoint", "branch": "main"})) {
                            Ok(_) => app.ui.status = "Saved review snapshot".into(),
                            Err(e) => app.ui.status = e.to_string(),
                        }
                    }
                    ui.add_space(4.0);
                    if revs.is_empty() {
                        ui.label(RichText::new("No snapshots yet — click Save Snapshot above.").size(10.0).color(TEXT_MUTED));
                    } else {
                        for r in revs.iter().rev().take(8) {
                            ui.push_id(("rev_v", r.id), |ui| {
                                ui.horizontal(|ui| {
                                    ui.label(RichText::new(format!("#{} {} [{}]", r.id, r.label, r.branch)).size(10.0).color(TEXT_MAIN));
                                    if ui.small_button("Restore").clicked() {
                                        match app.session.execute("kalantra.snapshot.restore", json!({"id": r.id})) {
                                            Ok(_) => app.ui.status = format!("Restored snapshot #{}", r.id),
                                            Err(e) => app.ui.status = e.to_string(),
                                        }
                                    }
                                });
                            });
                        }
                    }
                    if pill_btn(ui, "Open 14 · Cloud Hub").clicked() {
                        super::switch_page(app, super::KalantraPage::Collab);
                    }
                }
                4 => {
                    for stage in ["Rough Cut", "Fine Cut", "Final Master"] {
                        let s =
                            app.session.project.studio.review_approvals.iter().find(|a| a.stage == stage).map_or("Pending", |a| a.status.as_str()).to_string();
                        ui.push_id(("stage", stage), |ui| {
                            ui.horizontal_wrapped(|ui| {
                                ui.label(RichText::new(stage).strong().size(10.5).color(TEXT_MAIN));
                                status_badge(ui, &s, if s == "Approved" { GREEN_FG } else { RED_FG }, if s == "Approved" { GREEN_BG } else { RED_BG });
                                if ui.small_button("Approve").clicked() {
                                    let _ = app.session.execute("kalantra.review.approve", json!({"stage": stage, "status": "Approved", "reviewer": app.ui.kalantra.review_author}));
                                    app.ui.status = format!("Approved stage: {stage}");
                                }
                                if ui.small_button("Revise").clicked() {
                                    let _ = app.session.execute("kalantra.review.approve", json!({"stage": stage, "status": "Changes Requested", "reviewer": app.ui.kalantra.review_author}));
                                    app.ui.status = format!("Requested revisions on: {stage}");
                                }
                            });
                        });
                    }
                }
                // Review on Kalantra Studio: links, the review copy, reviewers' comments, approvals.
                6 => super::page_review_studio::show(app, ui),
                _ => {
                    ui.label(RichText::new("Sequence Transcript").strong().size(11.0).color(TEXT_MAIN));
                    ui.horizontal_wrapped(|ui| {
                        if gold_outline_btn(ui, "Transcribe Sequence").clicked() {
                            match app.session.execute("sequence.transcribe", json!({"wait": false})) {
                                Ok(_) => app.ui.status = "Started sequence transcription".into(),
                                Err(e) => app.ui.status = format!("Transcribe: {e}"),
                            }
                            app.show_panel(crate::dock::PanelKind::Text);
                        }
                        if pill_btn(ui, "Open Text Panel").clicked() {
                            app.show_panel(crate::dock::PanelKind::Text);
                        }
                    });
                    ui.label(RichText::new("Click transcript lines inside the Text panel to jump the playhead.").size(9.5).color(TEXT_MUTED));
                }
            });
        });

        // Bottom Comment Composer (Comments tab)
        if st.inspector_tab == 0 {
            r_ui.separator();
            r_ui.add(
                egui::TextEdit::multiline(&mut app.ui.kalantra.review_comment_text)
                    .desired_rows(2)
                    .desired_width(r_ui.available_width())
                    .hint_text(format!("Add note at {tc_now}…")),
            );
            r_ui.add_space(4.0);
            r_ui.horizontal(|ui| {
                ui.checkbox(&mut app.ui.kalantra.review_range_mode, "+ Range");
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if gold_solid_btn(ui, "Post Comment").clicked() && !app.ui.kalantra.review_comment_text.trim().is_empty() {
                        let end = app.ui.kalantra.review_range_mode.then_some(cur_ticks + 2 * 254_016_000_000);
                        let _ = app.session.execute(
                            "kalantra.review.comment",
                            json!({
                                "text": app.ui.kalantra.review_comment_text,
                                "author": app.ui.kalantra.review_author,
                                "shape": app.ui.kalantra.review_shape,
                                "x": app.ui.kalantra.review_ann_x,
                                "y": app.ui.kalantra.review_ann_y,
                                "end": end,
                            }),
                        );
                        app.ui.kalantra.review_comment_text.clear();
                    }
                });
            });
        }
    }

    ui.ctx().data_mut(|d| d.insert_temp(state_id, st));
}
