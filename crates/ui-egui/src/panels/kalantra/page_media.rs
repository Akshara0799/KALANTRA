//! Page 03 — Media Ingest, Asset Library & Capture.
//! Clean 3-column dark-obsidian & gold DAM layout with unique widget IDs, strict column clipping
//! (zero overlap / zero double-ID errors), responsive header strip, and working engine commands.
//! Global top and bottom navigation bars are untouched.

use egui::{Color32, CornerRadius, Margin, Pos2, Rect, RichText, Stroke, Vec2};
use kalantra_project::{BinEntry, ItemKind};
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
const RED_BG: Color32 = Color32::from_rgb(165, 48, 48);

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum MediaCategory {
    All,
    Video,
    ImageSeq,
    Stills,
    Audio,
    Models3D,
    HdriExr,
    Documents,
    Generated,
    Captures,
    Proxies,
    Offline,
    Favorites,
    Landscape4K,
}

impl MediaCategory {
    const MAIN: [(MediaCategory, &'static str); 12] = [
        (Self::All, "All Media"),
        (Self::Video, "Video Footage"),
        (Self::ImageSeq, "Image Sequences"),
        (Self::Stills, "Stills & Graphics"),
        (Self::Audio, "Audio Files"),
        (Self::Models3D, "3D Models & Textures"),
        (Self::HdriExr, "HDRI & EXR Passes"),
        (Self::Documents, "Documents"),
        (Self::Generated, "Generated AI"),
        (Self::Captures, "Captures"),
        (Self::Proxies, "Proxies"),
        (Self::Offline, "Offline Assets"),
    ];
}

#[derive(Clone)]
struct AssetRow {
    id: u64,
    name: String,
    container: String,
    width: u32,
    height: u32,
    fps: f64,
    duration_secs: f64,
    has_video: bool,
    has_audio: bool,
    has_proxy: bool,
    offline: bool,
    tags: Vec<String>,
    reel: String,
    scene: String,
    take: String,
}

impl AssetRow {
    fn category_matches(&self, cat: MediaCategory, favs: &[u64]) -> bool {
        let lower = self.name.to_lowercase();
        match cat {
            MediaCategory::All => true,
            MediaCategory::Video => self.has_video && !lower.ends_with(".exr"),
            MediaCategory::ImageSeq => lower.contains("seq") || lower.ends_with(".dpx"),
            MediaCategory::Stills => !self.has_video && !self.has_audio && !lower.ends_with(".pdf") && !lower.ends_with(".txt"),
            MediaCategory::Audio => self.has_audio && !self.has_video,
            MediaCategory::Models3D => lower.ends_with(".fbx") || lower.ends_with(".obj") || lower.ends_with(".gltf") || lower.ends_with(".glb"),
            MediaCategory::HdriExr => lower.ends_with(".exr") || lower.ends_with(".hdr") || lower.ends_with(".hdri"),
            MediaCategory::Documents => lower.ends_with(".pdf") || lower.ends_with(".txt") || lower.ends_with(".xml") || lower.ends_with(".json"),
            MediaCategory::Generated => self.tags.iter().any(|t| t.eq_ignore_ascii_case("gen-ai") || t.eq_ignore_ascii_case("ai")),
            MediaCategory::Captures => lower.contains("capture") || lower.contains("record"),
            MediaCategory::Proxies => self.has_proxy,
            MediaCategory::Offline => self.offline,
            MediaCategory::Favorites => favs.contains(&self.id),
            MediaCategory::Landscape4K => self.width >= 3840 && self.width > self.height,
        }
    }
}

#[derive(Clone)]
struct MediaPageState {
    left_tab: usize,
    category: MediaCategory,
    selected_bin: Option<String>,
    search: String,
    sort_by: String,
    list_view: bool,
    filter_type: String,
    filter_res: String,
    filter_online: String,
    selected_asset: Option<u64>,
    inspector_tab: usize,
    alpha_mode: bool,
    use_proxies: bool,
    locked_ids: Vec<u64>,
    favorites: Vec<u64>,
    ratings: Vec<(u64, u8)>,
    tag_draft: String,
    show_ingest_settings: bool,
    watch_folder_draft: String,
    /// The browser shows the project's library on Kalantra Studio instead of the bin.
    studio_view: bool,
}

impl Default for MediaPageState {
    fn default() -> Self {
        Self {
            left_tab: 0,
            category: MediaCategory::All,
            selected_bin: None,
            search: String::new(),
            sort_by: "Date Added".into(),
            list_view: false,
            filter_type: "Type".into(),
            filter_res: "Resolution".into(),
            filter_online: "Online/Offline".into(),
            selected_asset: None,
            inspector_tab: 0,
            alpha_mode: false,
            use_proxies: false,
            locked_ids: Vec::new(),
            favorites: Vec::new(),
            ratings: Vec::new(),
            tag_draft: String::new(),
            show_ingest_settings: false,
            watch_folder_draft: String::new(),
            studio_view: false,
        }
    }
}

impl MediaPageState {
    fn rating_of(&self, id: u64) -> u8 {
        self.ratings.iter().find(|(i, _)| *i == id).map(|(_, r)| *r).unwrap_or(0)
    }

    fn set_rating(&mut self, id: u64, r: u8) {
        if let Some((_, cur)) = self.ratings.iter_mut().find(|(i, _)| *i == id) {
            *cur = r;
        } else {
            self.ratings.push((id, r));
        }
    }
}

fn card_frame(ui: &mut egui::Ui, rect: Rect) {
    ui.painter().rect_filled(rect, CornerRadius::same(10), CARD_BG);
    ui.painter().rect_stroke(rect, CornerRadius::same(10), Stroke::new(1.0, CARD_BORDER), egui::StrokeKind::Inside);
}

fn pill_btn(ui: &mut egui::Ui, label: &str) -> egui::Response {
    ui.add(
        egui::Button::new(RichText::new(label).size(11.0).color(TEXT_MAIN))
            .fill(Color32::from_rgb(28, 32, 42))
            .stroke(Stroke::new(1.0, Color32::from_rgb(56, 63, 78)))
            .corner_radius(CornerRadius::same(6))
            .min_size(Vec2::new(0.0, 26.0)),
    )
}

fn gold_solid_btn(ui: &mut egui::Ui, label: &str) -> egui::Response {
    ui.add(
        egui::Button::new(RichText::new(label).size(11.0).strong().color(GOLD_TEXT))
            .fill(GOLD)
            .stroke(Stroke::new(1.0, Color32::from_rgb(245, 208, 120)))
            .corner_radius(CornerRadius::same(6))
            .min_size(Vec2::new(0.0, 26.0)),
    )
}

fn fmt_dur(secs: f64) -> String {
    let s = secs.max(0.0).round() as u64;
    format!("{:02}:{:02}", s / 60, s % 60)
}

fn collect_assets(app: &kalantraApp) -> Vec<AssetRow> {
    let mut rows = Vec::new();
    for (id, item) in &app.session.project.items {
        if let ItemKind::Media(m) = &item.kind {
            let v = m.info.video.as_ref();
            let (w, h, fps) = v.map(|vs| (vs.width, vs.height, vs.frame_rate.as_f64())).unwrap_or((0, 0, 0.0));
            let tags = app.session.project.studio.media_tags.get(&id.0).cloned().unwrap_or_default();
            let meta = app.session.project.studio.media_meta.get(&id.0).cloned().unwrap_or_default();
            rows.push(AssetRow {
                id: id.0,
                name: item.name.clone(),
                container: m.info.container.clone(),
                width: w,
                height: h,
                fps,
                duration_secs: m.info.duration.seconds(),
                has_video: v.is_some(),
                has_audio: m.info.audio().is_some(),
                has_proxy: m.proxy.is_some(),
                offline: m.offline,
                tags,
                reel: meta.reel,
                scene: meta.scene,
                take: meta.take,
            });
        }
    }
    rows
}

fn draw_thumb_visual(painter: &egui::Painter, r: Rect, asset: &AssetRow) {
    painter.rect_filled(r, CornerRadius::same(6), Color32::from_rgb(16, 20, 28));
    if asset.offline {
        painter.text(r.center(), egui::Align2::CENTER_CENTER, "OFFLINE", egui::FontId::proportional(11.0), Color32::from_rgb(230, 95, 95));
    } else if asset.has_audio && !asset.has_video {
        let mid_y = r.center().y;
        let bars = 24usize;
        let step = ((r.width() - 16.0) / bars as f32).max(2.0);
        for i in 0..bars {
            let amp = (0.18 + 0.72 * (((i as f32) * 0.77 + (asset.id as f32) * 0.4).sin().abs())) * (r.height() * 0.38);
            let x = r.left() + 8.0 + i as f32 * step;
            painter.line_segment([Pos2::new(x, mid_y - amp), Pos2::new(x, mid_y + amp)], Stroke::new(2.0, Color32::from_rgb(92, 168, 255)));
        }
    } else if !asset.has_video {
        let cell = 8.0;
        let cols = (r.width() / cell).ceil() as i32;
        let rows = (r.height() / cell).ceil() as i32;
        for ry in 0..rows {
            for rx in 0..cols {
                if (rx + ry) % 2 == 0 {
                    let cr = Rect::from_min_size(Pos2::new(r.left() + rx as f32 * cell, r.top() + ry as f32 * cell), Vec2::splat(cell)).intersect(r);
                    painter.rect_filled(cr, CornerRadius::ZERO, Color32::from_rgb(38, 42, 52));
                }
            }
        }
        painter.text(
            r.center(),
            egui::Align2::CENTER_CENTER,
            asset.container.to_uppercase(),
            egui::FontId::proportional(12.0),
            Color32::from_rgba_unmultiplied(235, 240, 250, 210),
        );
    } else {
        let stripe = Rect::from_min_size(r.min, Vec2::new(r.width(), r.height() * 0.55));
        painter.rect_filled(stripe, CornerRadius::same(6), Color32::from_rgb(34, 46, 66));
        painter.text(r.center(), egui::Align2::CENTER_CENTER, "▶", egui::FontId::proportional(18.0), Color32::from_rgba_unmultiplied(255, 255, 255, 190));
    }

    let (badge_txt, badge_bg, badge_fg) = if asset.offline {
        ("OFFLINE", RED_BG, Color32::WHITE)
    } else if asset.has_proxy {
        ("PROXY", GOLD_SOFT_BG, GOLD)
    } else if asset.tags.iter().any(|t| t.eq_ignore_ascii_case("gen-ai")) {
        ("GEN AI", Color32::from_rgb(32, 46, 64), Color32::from_rgb(120, 200, 255))
    } else {
        ("", Color32::TRANSPARENT, Color32::TRANSPARENT)
    };
    if !badge_txt.is_empty() {
        let br = Rect::from_min_size(Pos2::new(r.left() + 6.0, r.top() + 6.0), Vec2::new(48.0, 15.0));
        painter.rect_filled(br, CornerRadius::same(4), badge_bg);
        painter.text(br.center(), egui::Align2::CENTER_CENTER, badge_txt, egui::FontId::proportional(8.5), badge_fg);
    }

    if asset.duration_secs > 0.0 {
        let dr = Rect::from_min_size(Pos2::new(r.right() - 40.0, r.bottom() - 20.0), Vec2::new(34.0, 15.0));
        painter.rect_filled(dr, CornerRadius::same(4), Color32::from_rgba_unmultiplied(0, 0, 0, 185));
        painter.text(dr.center(), egui::Align2::CENTER_CENTER, fmt_dur(asset.duration_secs), egui::FontId::proportional(8.5), Color32::WHITE);
    }
}

/// Draw a full-width clickable list row with a strictly unique widget ID.
fn sidebar_row(ui: &mut egui::Ui, id_salt: impl std::hash::Hash + std::fmt::Debug, label: &str, count: usize, selected: bool, red_badge: bool) -> bool {
    let w = ui.available_width();
    let (r, _) = ui.allocate_exact_size(Vec2::new(w, 24.0), egui::Sense::hover());
    let resp = ui.interact(r, ui.scope_id().with(id_salt), egui::Sense::click());
    let hovered = resp.hovered();
    if selected {
        ui.painter().rect_filled(r, CornerRadius::same(5), Color32::from_rgb(38, 44, 58));
    } else if hovered {
        ui.painter().rect_filled(r, CornerRadius::same(5), Color32::from_rgb(28, 33, 44));
    }
    let text_col = if selected {
        TEXT_MAIN
    } else if hovered {
        Color32::WHITE
    } else {
        TEXT_MUTED
    };
    ui.painter().text(Pos2::new(r.left() + 8.0, r.center().y), egui::Align2::LEFT_CENTER, label, egui::FontId::proportional(11.0), text_col);
    if red_badge && count > 0 {
        let br = Rect::from_center_size(Pos2::new(r.right() - 16.0, r.center().y), Vec2::new(18.0, 15.0));
        ui.painter().rect_filled(br, CornerRadius::same(7), RED_BG);
        ui.painter().text(br.center(), egui::Align2::CENTER_CENTER, format!("{count}"), egui::FontId::proportional(9.5), Color32::WHITE);
    } else {
        ui.painter().text(
            Pos2::new(r.right() - 8.0, r.center().y),
            egui::Align2::RIGHT_CENTER,
            format!("{count}"),
            egui::FontId::proportional(10.0),
            TEXT_MUTED,
        );
    }
    resp.clicked()
}

pub fn show(app: &mut kalantraApp, ui: &mut egui::Ui, rect: Rect) {
    let state_id = egui::Id::unique("kalantra.page3.media_state");
    let mut st: MediaPageState = ui.ctx().data_mut(|d| d.get_temp_mut_or_default::<MediaPageState>(state_id).clone());

    let assets = collect_assets(app);
    let active_jobs = app.session.jobs.len();

    // Backdrop
    ui.painter().rect_filled(rect, CornerRadius::ZERO, Color32::from_rgb(13, 16, 22));

    let inner = rect.shrink2(Vec2::new(12.0, 8.0));
    let header_h = if st.show_ingest_settings { 92.0 } else { 44.0 };
    let header_rect = Rect::from_min_size(inner.min, Vec2::new(inner.width(), header_h));
    let body_rect = Rect::from_min_max(Pos2::new(inner.left(), header_rect.bottom() + 8.0), inner.max);

    // ─── Header Strip (strictly bounded, zero overlap) ───
    let mut header_ui = ui.new_child(egui::UiBuilder::new().max_rect(header_rect).layout(egui::Layout::top_down(egui::Align::LEFT)));
    header_ui.set_clip_rect(header_rect);
    header_ui.horizontal(|ui| {
        let title_w = (ui.available_width() * 0.34).clamp(210.0, 340.0);
        ui.allocate_ui_with_layout(Vec2::new(title_w, 40.0), egui::Layout::top_down(egui::Align::LEFT), |ui| {
            ui.label(RichText::new("03 · MEDIA INGEST & LIBRARY").strong().size(13.5).color(TEXT_MAIN));
            ui.label(RichText::new("Ingest, asset management, proxies & capture").size(9.5).color(TEXT_MUTED));
        });
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            ui.spacing_mut().item_spacing.x = 5.0;
            egui::Frame::new()
                .fill(GOLD_SOFT_BG)
                .stroke(Stroke::new(1.0, Color32::from_rgb(122, 96, 44)))
                .corner_radius(CornerRadius::same(12))
                .inner_margin(Margin::symmetric(8, 3))
                .show(ui, |ui| {
                    ui.label(RichText::new(format!("Jobs: {active_jobs}")).size(10.5).strong().color(GOLD));
                });
            if pill_btn(ui, "Refresh").clicked() {
                app.ui.status = format!("Refreshed library ({} assets)", assets.len());
            }
            let p_lbl = if st.use_proxies { "Proxies: ON" } else { "Proxies: OFF" };
            let p_btn = egui::Button::new(RichText::new(p_lbl).size(10.5).strong().color(if st.use_proxies { GOLD_TEXT } else { TEXT_MAIN }))
                .fill(if st.use_proxies { GOLD } else { Color32::from_rgb(28, 32, 42) })
                .stroke(Stroke::new(1.0, Color32::from_rgb(56, 63, 78)))
                .corner_radius(CornerRadius::same(12))
                .min_size(Vec2::new(0.0, 26.0));
            if ui.add(p_btn).clicked() {
                st.use_proxies = !st.use_proxies;
                let _ = app.session.execute("media.toggleProxies", json!({"enabled": st.use_proxies}));
                app.ui.status = format!("Proxy playback {}", if st.use_proxies { "enabled" } else { "disabled" });
            }
            if pill_btn(ui, "Settings").clicked() {
                st.show_ingest_settings = !st.show_ingest_settings;
            }
            let rec = app.session.voiceover.recording();
            if pill_btn(ui, if rec { "■ Stop Rec" } else { "● Mic Rec" }).on_hover_text("Record microphone voiceover directly into project").clicked() {
                let _ = crate::panels::voiceover::toggle(app, None);
            }
            if pill_btn(ui, "Camera").clicked() {
                let ctx = ui.ctx().clone();
                let _ = crate::menus::invoke(app, &ctx, "file.import", json!({}));
            }
            if gold_solid_btn(ui, "+ Add Media").clicked() {
                let ctx = ui.ctx().clone();
                let _ = crate::menus::invoke(app, &ctx, "file.import", json!({}));
            }
        });
    });

    if st.show_ingest_settings {
        header_ui.add_space(6.0);
        egui::Frame::new().fill(CARD_BG).stroke(Stroke::new(1.0, CARD_BORDER)).corner_radius(CornerRadius::same(8)).inner_margin(Margin::same(6)).show(
            &mut header_ui,
            |ui| {
                ui.horizontal(|ui| {
                    ui.label(RichText::new("Watch Folder:").size(11.0).color(TEXT_MUTED));
                    ui.add(egui::TextEdit::singleline(&mut st.watch_folder_draft).hint_text("/Volumes/CameraCards…").desired_width(220.0));
                    if pill_btn(ui, "Add Watch Folder").clicked() && !st.watch_folder_draft.trim().is_empty() {
                        let _ = app.session.execute("kalantra.media.addWatchFolder", json!({"folder": st.watch_folder_draft.trim()}));
                        app.ui.status = format!("Saved watch folder {} (it is not watched yet)", st.watch_folder_draft.trim());
                        st.watch_folder_draft.clear();
                    }
                    ui.label(RichText::new(format!("Active: {}", app.session.project.studio.watch_folders.len())).size(10.5).color(GREEN_FG));
                });
            },
        );
    }

    // ─── Strictly Positioned 3 Columns (zero overlap at any size) ───
    let gap = 10.0;
    let left_w = (body_rect.width() * 0.21).clamp(185.0, 235.0);
    let right_w = (body_rect.width() * 0.24).clamp(215.0, 285.0);
    let mid_w = (body_rect.width() - left_w - right_w - gap * 2.0).max(200.0);

    let left_rect = Rect::from_min_size(body_rect.min, Vec2::new(left_w, body_rect.height()));
    let mid_rect = Rect::from_min_size(Pos2::new(left_rect.right() + gap, body_rect.top()), Vec2::new(mid_w, body_rect.height()));
    let right_rect = Rect::from_min_max(Pos2::new(mid_rect.right() + gap, body_rect.top()), body_rect.max);

    // ═════════ LEFT SIDEBAR: Library & Ingest Controls ═════════
    card_frame(ui, left_rect);
    let mut left_ui =
        ui.new_child(egui::UiBuilder::new().id_salt("p3.left.panel").max_rect(left_rect.shrink(10.0)).layout(egui::Layout::top_down(egui::Align::LEFT)));
    left_ui.set_clip_rect(left_rect.shrink(6.0));
    left_ui.label(RichText::new("Library & Ingest Controls").strong().size(12.0).color(TEXT_MAIN));
    left_ui.add_space(4.0);
    left_ui.horizontal(|ui| {
        for (i, lbl) in ["Categories", "Folders"].iter().enumerate() {
            let active = st.left_tab == i;
            if ui.selectable_label(active, RichText::new(*lbl).size(11.0).strong().color(if active { GOLD } else { TEXT_MUTED })).clicked() {
                st.left_tab = i;
            }
        }
    });
    left_ui.separator();

    // The shared library's size, asked for as soon as the page shows (signed in).
    let shared = super::page_media_studio::library_count(app);
    let signed_in = app.studio.connected();
    let footer_h = 24.0;
    let list_h = (left_ui.available_height() - footer_h - 4.0).max(80.0);
    egui::ScrollArea::vertical().id_salt("p3.left.scroll").max_height(list_h).show(&mut left_ui, |ui| {
        ui.vertical(|ui| {
            if st.left_tab == 0 {
                let label = if signed_in { "Kalantra Studio library" } else { "Kalantra Studio library (sign in)" };
                if sidebar_row(ui, "studio.library", label, shared.unwrap_or(0), st.studio_view, false) {
                    st.studio_view = true;
                }
                ui.add_space(4.0);
                for (idx, (cat, lbl)) in MediaCategory::MAIN.iter().enumerate() {
                    let count = assets.iter().filter(|a| a.category_matches(*cat, &st.favorites)).count();
                    let sel = st.category == *cat && st.selected_bin.is_none() && !st.studio_view;
                    if sidebar_row(ui, ("cat", idx), lbl, count, sel, *cat == MediaCategory::Offline) {
                        st.category = *cat;
                        st.selected_bin = None;
                        st.studio_view = false;
                    }
                }
                ui.add_space(8.0);
                ui.label(RichText::new("User Bins").size(10.5).strong().color(TEXT_MUTED));
                let mut bins = Vec::new();
                for entry in &app.session.project.root.children {
                    if let BinEntry::Bin(b) = entry {
                        bins.push((b.name.clone(), b.children.len()));
                    }
                }
                if bins.is_empty() {
                    ui.label(RichText::new("No bins yet").size(10.0).color(TEXT_MUTED));
                }
                for (bidx, (bname, bcount)) in bins.iter().enumerate() {
                    let sel = st.selected_bin.as_deref() == Some(bname.as_str()) && !st.studio_view;
                    if sidebar_row(ui, ("bin", bidx), bname, *bcount, sel, false) {
                        st.selected_bin = Some(bname.clone());
                        st.studio_view = false;
                    }
                }
                ui.add_space(8.0);
                ui.label(RichText::new("Smart Bins").size(10.5).strong().color(TEXT_MUTED));
                for (sidx, (cat, lbl)) in [(MediaCategory::Landscape4K, "4K Landscape"), (MediaCategory::Favorites, "Favorites")].iter().enumerate() {
                    let count = assets.iter().filter(|a| a.category_matches(*cat, &st.favorites)).count();
                    if sidebar_row(ui, ("smart", sidx), lbl, count, st.category == *cat && !st.studio_view, false) {
                        st.category = *cat;
                        st.selected_bin = None;
                        st.studio_view = false;
                    }
                }
            } else {
                crate::panels::media_browser::show(app, ui);
            }
        });
    });
    left_ui.separator();
    left_ui.horizontal(|ui| {
        let wf_count = app.session.project.studio.watch_folders.len();
        ui.label(RichText::new("Watch Folders (saved, not watched yet):").size(10.0).color(TEXT_MUTED));
        ui.label(RichText::new(if wf_count == 0 { "None".into() } else { format!("{wf_count} Active ●") }).size(10.0).strong().color(if wf_count == 0 { TEXT_MUTED } else { GREEN_FG }));
    });

    // ═════════ CENTER: Asset Browser + Ingest Queue ═════════
    let queue_h = 84.0;
    let browser_rect = Rect::from_min_size(mid_rect.min, Vec2::new(mid_rect.width(), (mid_rect.height() - queue_h - 8.0).max(160.0)));
    let queue_rect = Rect::from_min_max(Pos2::new(mid_rect.left(), browser_rect.bottom() + 8.0), mid_rect.max);

    card_frame(ui, browser_rect);
    let mut mid_ui =
        ui.new_child(egui::UiBuilder::new().id_salt("p3.mid.browser").max_rect(browser_rect.shrink(10.0)).layout(egui::Layout::top_down(egui::Align::LEFT)));
    mid_ui.set_clip_rect(browser_rect.shrink(6.0));
    if st.studio_view {
        let files = super::page_media_studio::bin_files(app);
        let selected = st.selected_asset.and_then(|id| files.iter().find(|f| f.id == id));
        super::page_media_studio::show(app, &mut mid_ui, selected);
    } else {
        mid_ui.horizontal(|ui| {
            ui.label(RichText::new("Asset Browser").strong().size(12.0).color(TEXT_MAIN));
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                if ui.selectable_label(!st.list_view, "⊞").on_hover_text("Grid View").clicked() {
                    st.list_view = false;
                }
                if ui.selectable_label(st.list_view, "≡").on_hover_text("List View").clicked() {
                    st.list_view = true;
                }
                egui::ComboBox::from_id_salt("p3.sort").selected_text(format!("Sort: {}", st.sort_by)).width(115.0).show_ui(ui, |ui| {
                    for s in ["Date Added", "Name", "Type", "Duration"] {
                        ui.selectable_value(&mut st.sort_by, s.into(), s);
                    }
                });
            });
        });
        mid_ui.add_space(4.0);
        mid_ui.add(egui::TextEdit::singleline(&mut st.search).hint_text("Search assets, tags, metadata…").desired_width(mid_ui.available_width()));
        mid_ui.add_space(4.0);
        mid_ui.horizontal_wrapped(|ui| {
            ui.spacing_mut().item_spacing.x = 5.0;
            egui::ComboBox::from_id_salt("p3.ftype").selected_text(&st.filter_type).width(74.0).show_ui(ui, |ui| {
                for t in ["Type", "Video", "Audio", "Still"] {
                    ui.selectable_value(&mut st.filter_type, t.into(), t);
                }
            });
            egui::ComboBox::from_id_salt("p3.fres").selected_text(&st.filter_res).width(88.0).show_ui(ui, |ui| {
                for r in ["Resolution", "4K+", "1080p", "Vertical"] {
                    ui.selectable_value(&mut st.filter_res, r.into(), r);
                }
            });
            egui::ComboBox::from_id_salt("p3.fonline").selected_text(&st.filter_online).width(98.0).show_ui(ui, |ui| {
                for o in ["Online/Offline", "Online", "Offline"] {
                    ui.selectable_value(&mut st.filter_online, o.into(), o);
                }
            });
            if pill_btn(ui, "★ Favorites").clicked() {
                st.category = MediaCategory::Favorites;
                st.studio_view = false;
            }
        });
        mid_ui.add_space(6.0);

        let q = st.search.trim().to_lowercase();
        let bin_item_ids: Option<std::collections::HashSet<u64>> = st.selected_bin.as_deref().map(|bname| {
            let mut ids = std::collections::HashSet::new();
            for entry in &app.session.project.root.children {
                if let BinEntry::Bin(b) = entry
                    && b.name == bname
                {
                    for child in &b.children {
                        if let BinEntry::Item(id) = child {
                            ids.insert(id.0);
                        }
                    }
                }
            }
            ids
        });
        let mut visible: Vec<&AssetRow> = assets
            .iter()
            .filter(|a| match &bin_item_ids {
                Some(ids) => ids.contains(&a.id),
                None => a.category_matches(st.category, &st.favorites),
            })
            .filter(|a| q.is_empty() || a.name.to_lowercase().contains(&q) || a.tags.iter().any(|t| t.to_lowercase().contains(&q)))
            .filter(|a| match st.filter_type.as_str() {
                "Video" => a.has_video,
                "Audio" => a.has_audio && !a.has_video,
                "Still" => !a.has_video && !a.has_audio,
                _ => true,
            })
            .filter(|a| match st.filter_res.as_str() {
                "4K+" => a.width.max(a.height) >= 3840,
                "1080p" => a.width.max(a.height) >= 1920 && a.width.max(a.height) < 3840,
                "Vertical" => a.height > a.width && a.width > 0,
                _ => true,
            })
            .filter(|a| match st.filter_online.as_str() {
                "Online" => !a.offline,
                "Offline" => a.offline,
                _ => true,
            })
            .collect();

        match st.sort_by.as_str() {
            "Name" => visible.sort_by(|a, b| a.name.cmp(&b.name)),
            "Type" => visible.sort_by(|a, b| a.container.cmp(&b.container)),
            "Duration" => visible.sort_by(|a, b| b.duration_secs.total_cmp(&a.duration_secs)),
            _ => {}
        }
        if st.selected_asset.is_none()
            && let Some(first) = visible.first()
        {
            st.selected_asset = Some(first.id);
        }

        let grid_h = mid_ui.available_height().max(80.0);
        egui::ScrollArea::vertical().id_salt("p3.grid.scroll").max_height(grid_h).show(&mut mid_ui, |ui| {
            ui.vertical(|ui| {
                if visible.is_empty() {
                    ui.add_space(36.0);
                    ui.vertical_centered(|ui| {
                        ui.label(RichText::new("No media in this view").strong().size(13.0).color(TEXT_MAIN));
                        ui.label(RichText::new("Click '+ Add Media' to import video, audio, images, or 3D assets.").size(11.0).color(TEXT_MUTED));
                        ui.add_space(8.0);
                        if gold_solid_btn(ui, "+ Add Media").clicked() {
                            let ctx = ui.ctx().clone();
                            let _ = crate::menus::invoke(app, &ctx, "file.import", json!({}));
                        }
                    });
                } else if st.list_view {
                    for a in &visible {
                        let sel = st.selected_asset == Some(a.id);
                        let w = ui.available_width();
                        let (r, _) = ui.allocate_exact_size(Vec2::new(w, 28.0), egui::Sense::hover());
                        let resp = ui.interact(r, ui.scope_id().with(("list", a.id)), egui::Sense::click());
                        ui.painter().rect_filled(r, CornerRadius::same(6), if sel { GOLD_SOFT_BG } else { SUB_BG });
                        ui.painter().rect_stroke(r, CornerRadius::same(6), Stroke::new(1.0, if sel { GOLD } else { CARD_BORDER }), egui::StrokeKind::Inside);
                        ui.painter().text(
                            Pos2::new(r.left() + 10.0, r.center().y),
                            egui::Align2::LEFT_CENTER,
                            &a.name,
                            egui::FontId::proportional(11.5),
                            TEXT_MAIN,
                        );
                        let meta = if a.width > 0 { format!("{}×{} · {:.0} fps", a.width, a.height, a.fps) } else { a.container.clone() };
                        ui.painter().text(
                            Pos2::new(r.right() - 10.0, r.center().y),
                            egui::Align2::RIGHT_CENTER,
                            meta,
                            egui::FontId::proportional(10.0),
                            TEXT_MUTED,
                        );
                        if resp.clicked() {
                            st.selected_asset = Some(a.id);
                        }
                        ui.add_space(3.0);
                    }
                } else {
                    let cols = ((ui.available_width() / 160.0).floor() as usize).clamp(2, 4);
                    let card_w = ((ui.available_width() - (cols as f32 - 1.0) * 8.0) / cols as f32).max(100.0);
                    for (cidx, chunk) in visible.chunks(cols).enumerate() {
                        ui.push_id(("row", cidx), |ui| {
                            ui.horizontal(|ui| {
                                ui.spacing_mut().item_spacing.x = 8.0;
                                for a in chunk {
                                    let sel = st.selected_asset == Some(a.id);
                                    let (cr, _) = ui.allocate_exact_size(Vec2::new(card_w, 122.0), egui::Sense::hover());
                                    let resp = ui.interact(cr, ui.scope_id().with(("card", a.id)), egui::Sense::click());
                                    ui.painter().rect_filled(cr, CornerRadius::same(8), SUB_BG);
                                    ui.painter().rect_stroke(
                                        cr,
                                        CornerRadius::same(8),
                                        Stroke::new(if sel { 1.5 } else { 1.0 }, if sel { GOLD } else { CARD_BORDER }),
                                        egui::StrokeKind::Inside,
                                    );
                                    let tr = Rect::from_min_size(Pos2::new(cr.left() + 6.0, cr.top() + 6.0), Vec2::new(cr.width() - 12.0, 72.0));
                                    draw_thumb_visual(ui.painter(), tr, a);
                                    ui.painter().text(
                                        Pos2::new(cr.left() + 8.0, tr.bottom() + 12.0),
                                        egui::Align2::LEFT_CENTER,
                                        &a.name,
                                        egui::FontId::proportional(10.5),
                                        TEXT_MAIN,
                                    );
                                    let meta = if a.width > 0 { format!("{}×{} · {:.0} fps", a.width, a.height, a.fps) } else { a.container.clone() };
                                    ui.painter().text(
                                        Pos2::new(cr.left() + 8.0, tr.bottom() + 27.0),
                                        egui::Align2::LEFT_CENTER,
                                        meta,
                                        egui::FontId::proportional(9.5),
                                        TEXT_MUTED,
                                    );
                                    if resp.clicked() {
                                        st.selected_asset = Some(a.id);
                                    }
                                    if resp.double_clicked() {
                                        let _ = app.session.execute("source.open", json!({"item": a.id}));
                                        app.ui.status = format!("Opened \"{}\" in Source Viewer", a.name);
                                    }
                                }
                            });
                        });
                        ui.add_space(8.0);
                    }
                }
            });
        });

    }
    // Ingest Queue Box
    card_frame(ui, queue_rect);
    let mut q_ui =
        ui.new_child(egui::UiBuilder::new().id_salt("p3.mid.queue").max_rect(queue_rect.shrink(10.0)).layout(egui::Layout::top_down(egui::Align::LEFT)));
    q_ui.set_clip_rect(queue_rect.shrink(6.0));
    q_ui.label(RichText::new(format!("Ingest Queue — {active_jobs} Active Background Jobs")).strong().size(11.5).color(TEXT_MAIN));
    q_ui.add_space(4.0);
    if active_jobs == 0 {
        q_ui.label(RichText::new("Idle — all imports and proxy tasks are up to date.").size(10.5).color(TEXT_MUTED));
    } else {
        for job in app.session.jobs.iter().take(2) {
            q_ui.horizontal(|ui| {
                ui.label(RichText::new(&job.label).size(10.5).color(TEXT_MAIN));
                let done = job.progress.done.load(std::sync::atomic::Ordering::Relaxed);
                let total = job.progress.total.load(std::sync::atomic::Ordering::Relaxed).max(1);
                ui.add(egui::ProgressBar::new((done as f32 / total as f32).clamp(0.0, 1.0)).desired_width(140.0));
            });
        }
    }

    // ═════════ RIGHT INSPECTOR: Asset Details ═════════
    card_frame(ui, right_rect);
    let mut right_ui =
        ui.new_child(egui::UiBuilder::new().id_salt("p3.right.inspector").max_rect(right_rect.shrink(10.0)).layout(egui::Layout::top_down(egui::Align::LEFT)));
    right_ui.set_clip_rect(right_rect.shrink(6.0));
    right_ui.label(RichText::new("Asset Details").strong().size(12.0).color(TEXT_MAIN));
    right_ui.add_space(4.0);

    let selected = st.selected_asset.and_then(|sid| assets.iter().find(|a| a.id == sid)).or_else(|| assets.first());
    let (prev_r, _) = right_ui.allocate_exact_size(Vec2::new(right_ui.available_width(), 120.0), egui::Sense::hover());
    if let Some(a) = selected {
        draw_thumb_visual(right_ui.painter(), prev_r, a);
    } else {
        right_ui.painter().rect_filled(prev_r, CornerRadius::same(6), SUB_BG);
        right_ui.painter().text(prev_r.center(), egui::Align2::CENTER_CENTER, "No Asset Selected", egui::FontId::proportional(11.0), TEXT_MUTED);
    }

    right_ui.add_space(4.0);
    right_ui.horizontal(|ui| {
        if pill_btn(ui, "▶").on_hover_text("Play / Pause").clicked() {
            app.toggle_play(1.0);
        }
        if pill_btn(ui, "RGB").clicked() {
            st.alpha_mode = false;
        }
        if pill_btn(ui, "Alpha").clicked() {
            st.alpha_mode = true;
        }
    });

    right_ui.add_space(6.0);
    right_ui.horizontal(|ui| {
        for (i, lbl) in ["Properties", "Metadata", "Usage", "Versions"].iter().enumerate() {
            let active = st.inspector_tab == i;
            if ui.selectable_label(active, RichText::new(*lbl).size(10.5).strong().color(if active { GOLD } else { TEXT_MUTED })).clicked() {
                st.inspector_tab = i;
            }
        }
    });
    right_ui.separator();

    egui::ScrollArea::vertical().id_salt("p3.right.scroll").show(&mut right_ui, |ui| {
        ui.vertical(|ui| {
            if let Some(a) = selected {
                match st.inspector_tab {
                    0 => {
                        ui.label(RichText::new(&a.name).strong().size(12.0).color(TEXT_MAIN));
                        ui.label(RichText::new(format!("Container: {}", a.container)).size(10.5).color(TEXT_MUTED));
                        if a.width > 0 {
                            ui.label(RichText::new(format!("{}×{} · {:.3} fps", a.width, a.height, a.fps)).size(10.5).color(TEXT_MUTED));
                        }
                        ui.add_space(4.0);
                        ui.horizontal_wrapped(|ui| {
                            for t in &a.tags {
                                egui::Frame::new()
                                    .fill(SUB_BG)
                                    .stroke(Stroke::new(1.0, CARD_BORDER))
                                    .corner_radius(CornerRadius::same(10))
                                    .inner_margin(Margin::symmetric(7, 2))
                                    .show(ui, |ui| {
                                        ui.label(RichText::new(format!("#{t}")).size(9.5).color(TEXT_MAIN));
                                    });
                            }
                        });
                        ui.add_space(4.0);
                        ui.horizontal(|ui| {
                            ui.add(egui::TextEdit::singleline(&mut st.tag_draft).hint_text("+ Tag").desired_width(96.0));
                            if pill_btn(ui, "Add Tag").clicked() && !st.tag_draft.trim().is_empty() {
                                let _ = app.session.execute("kalantra.media.tag", json!({"item": a.id, "tag": st.tag_draft.trim()}));
                                st.tag_draft.clear();
                            }
                        });
                        ui.add_space(4.0);
                        let cur_rating = st.rating_of(a.id);
                        ui.horizontal(|ui| {
                            for star in 1u8..=5 {
                                let col = if star <= cur_rating { GOLD } else { TEXT_MUTED };
                                if ui.push_id(("star", star), |ui| ui.selectable_label(false, RichText::new("★").color(col))).inner.clicked() {
                                    st.set_rating(a.id, star);
                                }
                            }
                        });
                        ui.label(
                            RichText::new(if a.offline {
                                "Offline"
                            } else if a.has_proxy {
                                "Online · Proxy Ready ●"
                            } else {
                                "Online ●"
                            })
                            .size(10.5)
                            .color(if a.offline { Color32::LIGHT_RED } else { GREEN_FG }),
                        );
                    }
                    1 => {
                        ui.label(RichText::new(format!("Reel: {}", a.reel)).size(10.5).color(TEXT_MAIN));
                        ui.label(RichText::new(format!("Scene: {} · Take: {}", a.scene, a.take)).size(10.5).color(TEXT_MAIN));
                        // No checksum line until the file's bytes are hashed (the earlier "Verified"
                        // hashed the clip's name).
                    }
                    2 => {
                        ui.label(RichText::new("Used in active sequences").size(10.5).color(TEXT_MUTED));
                        if pill_btn(ui, "Open in Source Viewer").clicked() {
                            let _ = app.session.execute("source.open", json!({"item": a.id}));
                        }
                    }
                    _ => {
                        let revs = app.session.project.studio.revisions.len();
                        ui.label(RichText::new("v1 — Current master asset").size(10.5).color(TEXT_MAIN));
                        ui.label(RichText::new(format!("Project snapshots tracked: {revs}")).size(10.0).color(TEXT_MUTED));
                        if pill_btn(ui, "Open 14 · Cloud Hub Versions").clicked() {
                            super::switch_page(app, super::KalantraPage::Collab);
                        }
                    }
                }

                ui.add_space(10.0);
                ui.horizontal_wrapped(|ui| {
                    ui.spacing_mut().item_spacing.x = 5.0;
                    if pill_btn(ui, "Reveal").clicked() {
                        let _ = app.session.execute("source.open", json!({"item": a.id}));
                    }
                    if pill_btn(ui, "Relink").clicked() {
                        match app.session.execute("media.linkMedia", json!({})) {
                            Ok(r) => {
                                let missing = r.get("missing").and_then(serde_json::Value::as_array).map_or(0, Vec::len);
                                app.ui.status = if missing == 0 {
                                    "All project media assets are online".into()
                                } else {
                                    format!("Opened Link Media dialog ({missing} offline asset(s))")
                                };
                            }
                            Err(e) => app.ui.status = e.to_string(),
                        }
                    }
                    if pill_btn(ui, "Generate Proxy").clicked() {
                        match app.session.execute("media.createProxies", json!({"items": [a.id], "preset": "h264_quarter"})) {
                            Ok(_) => app.ui.status = format!("Queued H.264 quarter-res proxy for \"{}\"", a.name),
                            Err(e) => app.ui.status = e.to_string(),
                        }
                    }
                    let is_locked = st.locked_ids.contains(&a.id);
                    if pill_btn(ui, if is_locked { "Unlock" } else { "Lock" }).clicked() {
                        if is_locked {
                            st.locked_ids.retain(|x| *x != a.id);
                        } else {
                            st.locked_ids.push(a.id);
                        }
                    }
                });
            } else {
                ui.label(RichText::new("Select an asset to inspect details.").size(11.0).color(TEXT_MUTED));
            }
        });
    });

    ui.ctx().data_mut(|d| d.insert_temp(state_id, st));
}
